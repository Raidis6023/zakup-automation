begin;

-- Track actual visible posts. A page may omit older replies or be scrolled away.
create table if not exists panda_messenger.post_views (
  topic uuid not null, uid uuid not null, post bigint references panda_messenger.topic_posts(id) on delete cascade,
  primary key(topic,uid,post),
  foreign key(topic,uid) references panda_messenger.topic_members(topic,uid) on delete cascade
);
alter table panda_messenger.post_views enable row level security;
revoke all on panda_messenger.post_views from public,anon,authenticated;

-- Metadata is private. Never disclose an original message ID or source chat to recipients.
create table if not exists panda_messenger.message_info (
  mid bigint primary key references public.workspace_chat_messages(id) on delete cascade,
  targets uuid[] not null default '{}', forwarded text
);
alter table panda_messenger.message_info enable row level security;
revoke all on panda_messenger.message_info from public,anon,authenticated;
alter table panda_messenger.queue add column if not exists targets uuid[];

create or replace function panda_messenger.targets(cid uuid, body text, chosen jsonb)
returns uuid[] language sql stable set search_path='' as $$
  with names as (
    select m.user_id uid, btrim(concat_ws(' ',p.first_name,p.last_name)) label
    from public.workspace_chat_members m join public.app_profiles p on p.id=m.user_id
    where m.chat_id=cid
  )
  select array(select n.uid from names n where n.label<>'' and (
    exists(select from jsonb_array_elements(coalesce(chosen,'[]'::jsonb)) e
      where e->>'id'=n.uid::text and e->>'name'=n.label
       and (e->>'offset')::integer>=0
       and substr(body,1+(e->>'offset')::integer,length(n.label)+1)='@'||n.label)
    or (chosen is null and position(lower('@'||n.label) in lower(body))>0 and
      not exists(select from names other where other.uid<>n.uid and lower(other.label)=lower(n.label)))
  ))
$$;
revoke all on function panda_messenger.targets(uuid,text,jsonb) from public,anon,authenticated;
create or replace function panda_messenger.mentioned(mid_arg bigint,who uuid,cid uuid,body text)
returns boolean language sql stable set search_path='' as $$
 select coalesce((select who=any(i.targets) from panda_messenger.message_info i where i.mid=mid_arg),
   case when strpos(body,'@')>0 then who=any(panda_messenger.targets(cid,body,null)) else false end)
$$;
revoke all on function panda_messenger.mentioned(bigint,uuid,uuid,text) from public,anon,authenticated;

create or replace function panda_messenger.scheduled_targets() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into panda_messenger.message_info(mid,targets)
 select new.id,q.targets from panda_messenger.queue q
 where q.request=new.request_id and q.uid=new.sender_id and q.chat=new.chat_id and q.targets is not null;
 return new;
end $$;
revoke all on function panda_messenger.scheduled_targets() from public,anon,authenticated;
drop trigger if exists scheduled_addresses on public.workspace_chat_messages;
create trigger scheduled_addresses after insert on public.workspace_chat_messages
 for each row execute function panda_messenger.scheduled_targets();


create or replace function public.workspace_chats_list()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  return jsonb_build_object('user_id', actor, 'chats', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'title', coalesce(c.title, members.peer_name, 'Сотрудник'),
      'is_group', c.direct_key is null, 'member_count', members.total,
      'avatar_path', case when c.direct_key is not null then members.peer_avatar else c.group_photo end,
      'preview', left(coalesce(nullif(latest.body, ''), latest.file_name), 150),
      'preview_sticker', latest.sticker,
      'preview_sender', case when c.direct_key is null and latest.id is not null then
        coalesce(nullif(btrim(concat_ws(' ', sender.first_name, sender.last_name)), ''), 'Сотрудник')
      end,
      'topic_unread', exists(select from panda_messenger.topic_members tm where tm.chat=c.id and tm.uid=actor
        and (tm.invitation or exists(select from panda_messenger.topic_posts tp
          where tp.topic=tm.topic and tp.id>tm.seen and tp.author<>actor and not exists(select from panda_messenger.post_views v where v.topic=tm.topic and v.uid=actor and v.post=tp.id)))),
      'receipt',case when latest.sender_id=actor then
       (select case when bool_and(m.last_read>=latest.id) then 'read' when bool_and(m.delivered>=latest.id) then 'delivered' else 'sent' end
        from public.workspace_chat_members m where m.chat_id=c.id and m.user_id<>actor and m.joined_after<latest.id) end,
      'last_at', latest.created_at, 'unread', unread.total, 'muted', my.muted
    ) order by coalesce(latest.created_at, c.created_at) desc, c.id)
    from public.workspace_chat_members my
    join public.workspace_chats c on c.id = my.chat_id
    cross join lateral (
      select count(*) as total,
        max(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '')) filter (where m.user_id <> actor) as peer_name,
        max(p.avatar_path) filter (where m.user_id <> actor) as peer_avatar
      from public.workspace_chat_members m join public.app_profiles p on p.id = m.user_id
      where m.chat_id = c.id
    ) members
    left join lateral (
      select id, body, file_name, created_at, sticker, sender_id from panda_messenger.visible_messages
      where chat_id = c.id order by id desc limit 1
    ) latest on true
    left join public.app_profiles sender on sender.id = latest.sender_id and c.direct_key is null
    cross join lateral (
      select count(*) as total from panda_messenger.visible_messages
      where chat_id = c.id and id > my.last_read and sender_id is distinct from actor
    ) unread
    where my.user_id = actor and (not my.removed_locally or latest.id is not null)
  ), '[]'::jsonb));
end;
$$;

create or replace function public.workspace_discussions(p_op text,p_args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.workspace_chat_actor();
  cid uuid:=(p_args->>'chat')::uuid;
  tid uuid:=(p_args->>'topic')::uuid;
  src bigint:=(p_args->>'source')::bigint;
  val text:=btrim(p_args->>'value');
  obj text:=nullif(p_args->>'path','');
  t panda_messenger.topics;
  others uuid[];
  new_members uuid[];
  before_ids uuid[];
  opts text[];
  pid bigint:=(p_args->>'post')::bigint;
  sel int:=(p_args->>'choice')::int;
  token uuid:=gen_random_uuid();
  payload jsonb;
  newest bigint;
  link text;
begin
  if p_op in ('list','linked') then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'id',d.id,'chat',d.chat,'title',d.title,'creator',d.creator,'source',d.source,
      'result',d.result,'published',d.published,'path',d.object_path,'object',d.object_name,
      'members',array(select uid from panda_messenger.topic_members where topic=d.id order by uid=d.creator desc,uid),
      'count',r.n,'unread',greatest(r.fresh,m.invitation::int),'updated',d.updated
    ) order by d.updated desc) from panda_messenger.topic_members m
    join panda_messenger.topics d on d.id=m.topic
    cross join lateral (select count(*) n,count(*) filter(where id>m.seen and author<>actor and not exists(select from panda_messenger.post_views v where v.uid=actor and v.topic=d.id and v.post=topic_posts.id)) fresh
      from panda_messenger.topic_posts where topic=d.id) r
    where m.uid=actor and ((p_op='list' and d.chat=cid) or (p_op='linked' and d.object_path=obj))), '[]');
  end if;
  -- Same lock order as group actions, including explicit publication to the group.
  if p_op in ('create','members','publish') then
    perform 1 from public.workspace_chats where id=cid for update;
  end if;
  if not exists(select from public.workspace_chat_members m join public.workspace_chats c on c.id=m.chat_id
      where m.user_id=actor and m.chat_id=cid and c.direct_key is null)
    then raise exception 'Группа недоступна' using errcode='42501'; end if;
  if p_op='create' then
    if not exists(select from panda_messenger.visible_messages where chat_id=cid and id=src and removed_at is null)
      then raise exception 'Сообщение недоступно'; end if;
    if obj is not null and (obj !~ '^/(sku-list|orders|ved-orders|ved|tasks|registry|commercial-offers|zakup)([/?]|$)'
       or obj ~ '[[:cntrl:]]' or strpos(obj,chr(92))>0 or obj like '%..%' or length(btrim(coalesce(p_args->>'object','')))=0)
      then raise exception 'Проверьте ссылку на объект'; end if;
    insert into panda_messenger.topics(chat,source,creator,title,object_path,object_name)
      values(cid,src,actor,btrim(p_args->>'title'),obj,case when obj is not null then p_args->>'object' end)
      returning id into tid;
    insert into panda_messenger.topic_members(topic,chat,uid,invitation) values(tid,cid,actor,false);
  else
    select d.* into t from panda_messenger.topics d join panda_messenger.topic_members m on m.topic=d.id
      where d.id=tid and d.chat=cid and m.uid=actor for update of d;
    if not found then raise exception 'Обсуждение недоступно' using errcode='42501'; end if;
    if p_op in ('members','resolve','reopen','publish') and t.creator<>actor
      then raise exception 'Доступно только создателю обсуждения' using errcode='42501'; end if;
  end if;
  link:='/messenger?chat='||cid||'&topic='||tid;
  before_ids:=array(select uid from panda_messenger.topic_members where topic=tid);
  if p_op in ('create','members') then
    others:=array(select distinct x::uuid from jsonb_array_elements_text(p_args->'members') x where x::uuid<>actor);
    if (p_op='create' and cardinality(others)=0) or exists(select from unnest(others) u where not exists(
      select from public.workspace_chat_members m join public.app_user_access a on m.user_id=a.user_id
      where m.chat_id=cid and m.user_id=u and not a.is_blocked and a.system_role is not null))
      then raise exception 'Выберите участников из этой группы'; end if;
    new_members:=array(select u from unnest(others) u where u<>all(before_ids));
    delete from panda_messenger.topic_members where topic=tid and uid<>actor and uid<>all(others);
    insert into panda_messenger.topic_members(topic,chat,uid) select tid,cid,u from unnest(new_members) u;
  elsif p_op='view' then
  -- Older clients acknowledge only the requested page. New clients send explicit
  -- intersections with the visible viewport, including previously paged posts.
  if p_args ? 'visible' or coalesce((p_args->>'read')::boolean,false) then
    insert into panda_messenger.post_views(topic,uid,post)
      select tid,actor,x.id from panda_messenger.topic_posts x
      where x.topic=tid and x.author<>actor and x.id in (
        select p.id from panda_messenger.topic_posts p where p.topic=tid and
          case when p_args ? 'visible' then p.id in (select value::bigint from jsonb_array_elements_text(p_args->'visible'))
          else pid is null or p.id<pid end order by p.id desc limit 100
      ) on conflict do nothing;
    update panda_messenger.topic_members set invitation=false where topic=tid and uid=actor and invitation;
  end if;
  select jsonb_build_object(
      'quote',(select jsonb_build_object('author',q.sender_id,'created',q.created_at,
        'body',left(coalesce(nullif(q.body,''),q.file_name,'Стикер'),240))
        from panda_messenger.visible_messages q where q.id=t.source and q.removed_at is null),
      'first_unread',(select min(x.id) from panda_messenger.topic_posts x join panda_messenger.topic_members mem on mem.topic=x.topic and mem.uid=actor
      where x.topic=tid and x.id>mem.seen and x.author<>actor and not exists(select from panda_messenger.post_views v where v.topic=tid and v.uid=actor and v.post=x.id)),
    'posts',coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'body',p.body,'author',p.author,'created',p.created,'options',p.options,
        'choice',(select choice from panda_messenger.topic_votes where post=p.id and uid=actor),
        'votes',(select jsonb_object_agg(v.choice,v.n) from (select choice,count(*) n
          from panda_messenger.topic_votes where post=p.id group by choice) v)
      ) order by p.id) from (select * from panda_messenger.topic_posts where topic=tid
        and (pid is null or id<pid) order by id desc limit 100) p),'[]')
    ) into payload;
    return payload;
  elsif p_op='resolve' and t.result is null and length(val) between 1 and 3000 then
    update panda_messenger.topics set result=val where id=tid;
  elsif p_op='reopen' and t.result is not null then
    update panda_messenger.topics set result=null,published=false where id=tid;
  elsif p_op='publish' and t.result is not null and not t.published and length(val) between 1 and 3000 then
    perform panda_messenger.run('send',jsonb_build_object('chat',cid,'request',token,'value','Итог обсуждения'||chr(10)||val));
    update panda_messenger.topics set published=true where id=tid;
  elsif p_op in ('reply','poll') and t.result is null then
    if p_op='poll' then
      opts:=array(select btrim(x) from jsonb_array_elements_text(p_args->'options') x);
      if cardinality(opts) not between 2 and 10 or exists(select from unnest(opts) x
         where x is null or length(x) not between 1 and 120) or cardinality(opts)<>(select count(distinct lower(x)) from unnest(opts) x)
        then raise exception 'Укажите от 2 до 10 разных вариантов'; end if;
    end if;
    insert into panda_messenger.topic_posts(topic,author,body,options) values(tid,actor,val,opts);
  elsif p_op='vote' and t.result is null and exists(select from panda_messenger.topic_posts
       where topic=tid and id=pid and sel between 1 and cardinality(options)) then
    insert into panda_messenger.topic_votes(post,uid,choice) values(pid,actor,sel)
      on conflict(post,uid) do update set choice=excluded.choice;
  else raise exception 'Действие недоступно'; end if;

  update panda_messenger.topics set updated=clock_timestamp() where id=tid;
  if p_op in ('create','members','reply','poll','resolve','reopen') then
    insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key)
      select m.uid,'chat_thread','messenger',
        case when p_op in ('create','members') then 'Вас пригласили в обсуждение'
             when p_op='resolve' then 'Подведён итог обсуждения'
             when p_op='reopen' then 'Обсуждение возобновлено' else 'Новый ответ в обсуждении' end,
        'Открыть обсуждение',link,'topic:'||token
      from panda_messenger.topic_members m join public.workspace_chat_members g on g.user_id=m.uid and g.chat_id=m.chat
      where m.topic=tid and m.uid<>actor and not g.muted and coalesce(g.silence_until,now())<=now()
        and (case when p_op in ('create','members') then m.uid=any(new_members) else not g.mentions_only end)
      on conflict(recipient_id,dedupe_key) do nothing;
  end if;
  perform public.workspace_chat_signal(before_ids||new_members);
  return jsonb_build_object('id',tid);
end $$;
revoke all on function public.workspace_discussions(text,jsonb) from public,anon;
grant execute on function public.workspace_discussions(text,jsonb) to authenticated;

create or replace function panda_messenger.run(op text, args jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=public.workspace_chat_actor(); cid uuid:=(args->>'chat')::uuid; mid_arg bigint:=(args->>'id')::bigint;
 val text:=btrim(coalesce(args->>'value','')); target uuid:=(args->>'user')::uuid;
 ch public.workspace_chats%rowtype; me public.workspace_chat_members%rowtype; msg public.workspace_chat_messages%rowtype;
 result jsonb; data jsonb; rid bigint; rights boolean:=false; profile_name text; kind_arg text:=args->>'kind';
 term text:=left(btrim(coalesce(args->>'q','')),200); request_arg uuid:=(args->>'request')::uuid;
  src public.workspace_chat_messages%rowtype;
  who text;
begin
 select btrim(concat_ws(' ',first_name,last_name)) into profile_name from public.app_profiles where id=actor;
 if op='unread' then
   if exists(select from panda_messenger.queue where chat is not null and due<=now())
      or exists(select from panda_messenger.flags where remind_at<=now()) then perform panda_messenger.dispatch_due(); end if;
   data:=public.workspace_messenger_unread();
   select coalesce(jsonb_agg(it||jsonb_build_object('muted',cm.muted or coalesce(cm.silence_until>now(),false)
      or (cm.mentions_only and hits.last_hit is null) or coalesce(pr.state='busy',false),
      'notify_id',case when cm.mentions_only then hits.last_hit else latest.id end,
    'preview',left(coalesce(nullif(latest.body,''),latest.file_name,'Вложение'),100))),'[]') into result
   from jsonb_array_elements(data->'chats') it join public.workspace_chat_members cm on cm.chat_id=(it->>'id')::uuid and cm.user_id=actor
   join panda_messenger.visible_messages latest on latest.id=(it->>'latest')::bigint and latest.chat_id=cm.chat_id
   left join lateral (select max(u.id) last_hit from panda_messenger.visible_messages u
      where cm.mentions_only and u.chat_id=cm.chat_id and u.id>cm.last_read and u.sender_id<>actor
      and u.removed_at is null and panda_messenger.mentioned(u.id,actor,u.chat_id,u.body)) hits on true
    left join panda_messenger.presence pr on pr.uid=actor;
   return data||jsonb_build_object('chats',result);
 end if;
 if op='index' then
   data:=public.workspace_chats_everyday();
   select coalesce(jsonb_agg(it||jsonb_build_object('kind',c.kind,'folder',m.folder,'archived',m.archived,
    'manual',m.flag_unread,'order_ref',c.order_ref,'owner',c.owner_id=actor,'moderator',m.moderator,
    'mentions_only',m.mentions_only,'silence_until',m.silence_until,'peer',peer.user_id,
    'online',pr.seen>now()-interval '45 seconds' and pr.state<>'offline','state',pr.state,'note',pr.note,
    'last_seen',case when pr.state<>'offline' then pr.seen end,
    'mention',exists(select 1 from panda_messenger.visible_messages x where x.chat_id=c.id and x.id>m.last_read and x.sender_id<>actor
      and x.removed_at is null and panda_messenger.mentioned(x.id,actor,x.chat_id,x.body)),
    'pin',(select jsonb_build_object('id',x.id,'text',left(coalesce(nullif(x.body,''),x.file_name,'Стикер'),100))
       from panda_messenger.visible_messages x where x.chat_id=c.id and x.pinned and x.removed_at is null order by x.id desc limit 1)
   ) order by n),'[]') into result from jsonb_array_elements(data->'chats') with ordinality as items(it,n)
    join public.workspace_chats c on c.id=(it->>'id')::uuid join public.workspace_chat_members m on m.chat_id=c.id and m.user_id=actor
    left join public.workspace_chat_members peer on peer.chat_id=c.id and c.direct_key is not null and peer.user_id<>actor
    left join panda_messenger.presence pr on pr.uid=peer.user_id;
   return data||jsonb_build_object('chats',result,'profile',(select to_jsonb(p) from panda_messenger.presence p where p.uid=actor));
 end if;
 if op in ('note','schedule') then
   if op='schedule' and (cid is null or (args->>'due') is null or (args->>'due')::timestamptz<=now()
     or not exists(select from public.workspace_chat_members m where m.chat_id=cid and m.user_id=actor))
     then raise exception 'Проверьте чат и время'; end if;
   insert into panda_messenger.queue(request,uid,chat,body,due,tag,targets) values(request_arg,actor,case when op='schedule' then cid end,
    val,(args->>'due')::timestamptz,left(args->>'tag',50),panda_messenger.targets(cid,val,args->'mentions')) on conflict do nothing;
   return '{}'::jsonb;
 elsif op='reschedule' then
    if (args->>'due') is null or (args->>'due')::timestamptz<=clock_timestamp() or
      not exists(select from public.workspace_chat_members m where m.chat_id=cid and m.user_id=actor)
      then raise exception 'Проверьте дату и доступ к чату'; end if;
    update panda_messenger.queue set due=(args->>'due')::timestamptz where uid=actor and chat=cid and request=request_arg;
    if not found then raise exception 'Сообщение уже отправлено или отменено'; end if;
    return '{}'::jsonb;
  elsif op='unqueue' then
   delete from panda_messenger.queue where request=request_arg and uid=actor;
    if not found then raise exception 'Сообщение уже отправлено или отменено';end if;
    return '{}'::jsonb;
 elsif op='queue' then
   return coalesce((select jsonb_agg(to_jsonb(q) order by created desc) from panda_messenger.queue q where uid=actor),'[]');
 end if;
 if op='state' then
   insert into panda_messenger.presence(uid,state,note,seen) values(actor,val,args->>'note',now())
   on conflict(uid) do update set state=excluded.state,note=excluded.note,seen=now();return '{}'::jsonb;
 end if;
 if cid is not null then
   select * into me from public.workspace_chat_members where chat_id=cid and user_id=actor;
   if not found then raise exception 'Чат недоступен' using errcode='42501'; end if;
   select * into ch from public.workspace_chats where id=cid;
   rights:=coalesce(ch.owner_id=actor,false) or me.moderator;
 end if;
 if op='hide' then
   if cid is null or not exists (select from public.workspace_chat_messages where id=mid_arg and chat_id=cid)
     then raise exception 'Сообщение недоступно' using errcode='42501'; end if;
   insert into panda_messenger.hidden_messages(uid,mid) values(actor,mid_arg) on conflict do nothing;
   update panda_messenger.flags set saved=false, remind_at=null where uid=actor and mid=mid_arg;
   update public.workspace_chat_members set flag_unread=false, resume_message=null
     where user_id=actor and chat_id=cid and resume_message=mid_arg;
   perform public.workspace_chat_signal(array[actor]);
   return '{}'::jsonb;
 end if;
 if op='pulse' then
   insert into panda_messenger.presence(uid,seen,typing,pulse,recording) values(actor,now(),cid,now(),coalesce((args->>'recording')::boolean,false))
   on conflict(uid) do update set seen=now(),typing=cid,pulse=now(),recording=excluded.recording;
   return '{}'::jsonb;
 end if;
 if op='search' then
  select coalesce(jsonb_agg(to_jsonb(hit) order by hit.id desc),'[]') into result from (
    select m.id,m.chat_id,m.sender_id,m.body,m.created_at,m.file_name,m.file_path,m.sticker,m.pinned,m.decision,m.resolved,f.tag,
     btrim(concat_ws(' ',p.first_name,p.last_name)) as sender_name,coalesce(m.root_id,m.id) as root
    from public.workspace_chat_members cm join panda_messenger.visible_messages m on m.chat_id=cm.chat_id
    left join public.app_profiles p on p.id=m.sender_id left join panda_messenger.flags f on f.uid=actor and f.mid=m.id
    where cm.user_id=actor and (cid is null or m.chat_id=cid) and m.removed_at is null
     and (target is null or m.sender_id=target) and (mid_arg is null or m.id<mid_arg)
     and (args->>'from' is null or m.created_at >= (args->>'from')::timestamptz)
     and (args->>'to' is null or m.created_at < (args->>'to')::timestamptz)
     and (term='' or to_tsvector('simple',m.body||' '||coalesce(m.file_name,'')) @@ plainto_tsquery('simple',term)
       or strpos(lower(m.body||' '||coalesce(m.file_name,'')||' '||coalesce(f.tag,'')),lower(term))>0)
     and case kind_arg when 'saved' then f.saved when 'pins' then m.pinned when 'links' then m.body ~* 'https?://|^/(tasks|orders|sku-list)'
       when 'voice' then m.file_name ~* '^voice-.*\.(webm|ogg|m4a)$' when 'files' then m.file_path is not null
       when 'media' then m.file_name ~* '\.(jpg|jpeg|png|gif|webp|mp4|mov|avif)$'
       when 'mentions' then panda_messenger.mentioned(m.id,actor,m.chat_id,m.body)
       when 'threads' then m.root_id is null and exists(select from panda_messenger.visible_messages reply where reply.root_id=m.id)
          and (f.following is true or (f.following is null and (m.sender_id=actor or exists(select from panda_messenger.visible_messages sub where sub.root_id=m.id and sub.sender_id=actor))))
       else true end order by m.id desc limit 60
   ) hit;
   return result;
 end if;
 if cid is null then raise exception 'Чат недоступен' using errcode='42501';end if;


 if op='page' then
  data:=public.workspace_chat_everyday_page(cid,(args->>'before')::bigint,coalesce((args->>'files')::boolean,false),
     coalesce((args->>'open')::boolean,false),(args->>'target')::bigint,(args->>'after')::bigint);
  select coalesce(jsonb_agg(it||jsonb_build_object('root',coalesce(m.root_id,m.id),'edited',m.edited_at,
     'removed',m.removed_at,'pinned',m.pinned,'saved',coalesce(f.saved,false),'listened',f.listened,'album',m.album,'request_id',case when m.sender_id=actor then m.request_id end,'forwarded',(select i.forwarded from panda_messenger.message_info i where i.mid=m.id),
     'replies',r.total,'unread_replies',r.fresh,'decision',m.decision,'resolved',m.resolved) order by n),'[]')
  into result from jsonb_array_elements(data->'messages') with ordinality a(it,n)
    join panda_messenger.visible_messages m on m.chat_id=cid and m.id=(it->>'id')::bigint
    left join panda_messenger.flags f on f.uid=actor and f.mid=m.id
    cross join lateral (select count(*) as total,count(*) filter(where z.id>coalesce(f.cursor_id,0) and z.sender_id<>actor) as fresh
      from panda_messenger.visible_messages z where z.chat_id=cid and z.root_id=m.id and z.removed_at is null) r;
  return data||jsonb_build_object('messages',result);
 elsif op='people' then
   select coalesce(jsonb_agg(jsonb_build_object('id',cm.user_id,'name',btrim(concat_ws(' ',p.first_name,p.last_name)),
    'admin',cm.moderator,'owner',cm.user_id=ch.owner_id,'delivered',cm.delivered,'read',cm.last_read,'joined',cm.joined_after,
    'at',rc.at_time,'reactions',(select jsonb_agg(rx.emoji order by rx.emoji) from public.workspace_chat_reactions rx
      join panda_messenger.visible_messages rm on rm.id=rx.message_id and rm.chat_id=cid where rx.message_id=mid_arg and rx.user_id=cm.user_id),
    'typing',pr.typing=cid and pr.pulse>now()-interval '6 seconds' and pr.state<>'offline',
    'recording',pr.recording,'online',pr.seen>now()-interval '45 seconds' and pr.state<>'offline','state',pr.state,
    'note',pr.note,'last_seen',case when pr.state<>'offline' then pr.seen end)),'[]')
   into result from public.workspace_chat_members cm join public.app_profiles p on p.id=cm.user_id
   left join panda_messenger.presence pr on pr.uid=p.id
   left join panda_messenger.receipts rc on rc.mid=mid_arg and rc.uid=p.id
     and exists(select from panda_messenger.visible_messages x where x.id=mid_arg and x.chat_id=cid)
   where cm.chat_id=cid;
   return result;
 elsif op='received' then
   update public.workspace_chat_members set delivered=mid_arg where chat_id=cid and user_id=actor and delivered<mid_arg
     and exists(select from panda_messenger.visible_messages where chat_id=cid and id=mid_arg);
   return '{}'::jsonb;
 elsif op='folder' then
   update public.workspace_chat_members set folder=nullif(val,'') where chat_id=cid and user_id=actor;
 elsif op='archive' then
   update public.workspace_chat_members set archived=not archived where chat_id=cid and user_id=actor;
 elsif op='unseen' then
   update public.workspace_chat_members set flag_unread=true where chat_id=cid and user_id=actor;
 elsif op='read' then
   update public.workspace_chat_members set flag_unread=false,last_read=greatest(last_read,coalesce((select max(id) from panda_messenger.visible_messages where chat_id=cid),0))
     where chat_id=cid and user_id=actor;
 elsif op='alerts' then
   update public.workspace_chat_members set muted=val='off',mentions_only=val='mentions',
    silence_until=case val when 'hour' then now()+interval '1 hour' when 'day' then now()+interval '1 day' end
    where chat_id=cid and user_id=actor;
 elsif op='kind' and ch.owner_id=actor and ch.direct_key is null then
   update public.workspace_chats set kind=val,order_ref=case when val='order' then nullif(btrim(args->>'order'),'') end where id=cid;
 elsif op='role' and ch.owner_id=actor and ch.direct_key is null and target<>actor then
   update public.workspace_chat_members set moderator=not moderator where user_id=target and chat_id=cid;
 elsif op='leave' and ch.direct_key is null and ch.owner_id is distinct from actor then
   delete from public.workspace_chat_members where chat_id=cid and user_id=actor;
   perform public.workspace_chat_signal(array[actor]);
 elsif op='forward' then
    -- Source is always a currently visible ordinary message. Discussion posts are excluded.
    select * into src from panda_messenger.visible_messages x where x.id=mid_arg and x.chat_id=(args->>'source')::uuid
      and x.removed_at is null and exists(select from public.workspace_chat_members member
        where member.user_id=actor and member.chat_id=x.chat_id and member.joined_after<x.id);
    if not found then raise exception 'Исходное сообщение недоступно'; end if;
    select coalesce(i.forwarded,nullif(btrim(concat_ws(' ',p.first_name,p.last_name)),''),'Сотрудник')
      into who from public.app_profiles p left join panda_messenger.message_info i on i.mid=src.id where p.id=src.sender_id;
    data:=public.workspace_chat_send_everyday(cid,request_arg,src.body,src.file_name,src.sticker,null);
    insert into panda_messenger.message_info(mid,forwarded) values((data->>'id')::bigint,coalesce(who,'Сотрудник'))
      on conflict do nothing;
    return data;
  elsif op='send' then
   data:=public.workspace_chat_send_everyday(cid,request_arg,val,args->>'filename',args->>'sticker',(args->>'reply')::bigint);
   insert into panda_messenger.message_info(mid,targets) values((data->>'id')::bigint,panda_messenger.targets(cid,val,args->'mentions'))
      on conflict do nothing;
    if args->>'album' is not null then
     update public.workspace_chat_messages set album=(args->>'album')::uuid where id=(data->>'id')::bigint and sender_id=actor and album is null;
   end if;
   return data||jsonb_build_object('album',args->>'album');
 else
  select * into msg from panda_messenger.visible_messages where id=mid_arg and chat_id=cid;
  if not found then raise exception 'Сообщение недоступно' using errcode='42501'; end if;
  rid:=coalesce(msg.root_id,msg.id);
  if op='thread' then
    select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'sender_id',m.sender_id,'sender_name',btrim(concat_ws(' ',p.first_name,p.last_name)),
      'body',m.body,'created_at',m.created_at,'sticker',m.sticker,'file_name',m.file_name,'decision',m.decision,
      'fresh',m.id>coalesce(f.cursor_id,0) and m.id<>rid and m.sender_id<>actor) order by m.id),'[]')
    into result from panda_messenger.visible_messages m left join public.app_profiles p on p.id=m.sender_id
     left join panda_messenger.flags f on f.uid=actor and f.mid=rid where m.chat_id=cid and (m.id=rid or m.root_id=rid);
    insert into panda_messenger.flags(uid,mid,cursor_id) values(actor,rid,(result->-1->>'id')::bigint)
      on conflict(uid,mid) do update set cursor_id=greatest(panda_messenger.flags.cursor_id,excluded.cursor_id);
    return jsonb_build_object('messages',result,'root',rid,'closed',(select resolved from panda_messenger.visible_messages where id=rid),
      'manage',rights or (select sender_id=actor from panda_messenger.visible_messages where id=rid),
      'following',coalesce((select following from panda_messenger.flags where uid=actor and mid=rid),
        exists(select from panda_messenger.visible_messages where (id=rid or root_id=rid) and sender_id=actor)));
  elsif op='follow' then
   insert into panda_messenger.flags(uid,mid,following) values(actor,rid,val='on')
   on conflict(uid,mid) do update set following=excluded.following;
  elsif op in ('resolve','decision') and (rights or exists(select from panda_messenger.visible_messages where id=rid and sender_id=actor)) then
   if op='resolve' then update public.workspace_chat_messages set resolved=not resolved where id=rid;
   else update public.workspace_chat_messages set decision=not decision where id=msg.id;end if;
  elsif op='remind' and (args->>'due')::timestamptz>now() then
   insert into panda_messenger.flags(uid,mid,remind_at) values(actor,mid_arg,(args->>'due')::timestamptz)
    on conflict(uid,mid) do update set remind_at=excluded.remind_at;
  elsif op='save' then
   insert into panda_messenger.flags(uid,mid,saved,tag) values(actor,mid_arg,val='on',args->>'tag')
    on conflict(uid,mid) do update set saved=excluded.saved,tag=excluded.tag;
  elsif op='listen' then
   insert into panda_messenger.flags(uid,mid,listened) values(actor,mid_arg,true) on conflict(uid,mid) do update set listened=true;
  elsif op='pin' and (rights or ch.direct_key is not null or ch.owner_id is null) and msg.removed_at is null then
   update public.workspace_chat_messages set pinned=not pinned where id=mid_arg;
  elsif op='versions' and msg.sender_id=actor and msg.removed_at is null then
   return coalesce((select jsonb_agg(to_jsonb(v) order by changed desc) from panda_messenger.versions v where v.mid=mid_arg),'[]');
  elsif op='edit' and msg.sender_id=actor and msg.removed_at is null and msg.sticker is null and length(val) between 1 and 4000 then
   insert into panda_messenger.versions(mid,body) values(mid_arg,msg.body);
    insert into panda_messenger.message_info as info(mid,targets) values(mid_arg,panda_messenger.targets(cid,val,args->'mentions'))
      on conflict(mid) do update set targets=array(select distinct id from (
        select unnest(excluded.targets) id union all
        select p.id from public.app_profiles p where p.id=any(info.targets) and
          strpos(val,'@'||btrim(concat_ws(' ',p.first_name,p.last_name)))>0) u);
   update public.workspace_chat_messages set body=val,edited_at=now() where id=mid_arg and removed_at is null;
  elsif op='delete' and msg.sender_id=actor then
   update public.workspace_chat_messages set body='Сообщение удалено',file_as_document=false,file_path=null,file_name=null,
     sticker=null,removed_at=now(),pinned=false,decision=false,reply_to=null where id=mid_arg;
   delete from panda_messenger.message_info where mid=mid_arg;
    delete from panda_messenger.versions where mid=mid_arg;
   delete from public.workspace_chat_reactions where message_id=mid_arg;
  else raise exception 'Действие недоступно' using errcode='42501';end if;
 end if;
 if op in ('save','remind','follow','folder','archive','unseen','alerts','read','listen') then perform public.workspace_chat_signal(array[actor]);
 else perform public.workspace_chat_signal(array(select user_id from public.workspace_chat_members where chat_id=cid));end if;
 return '{}'::jsonb;
end $$;

notify pgrst, 'reload schema';
commit;
