begin;
create schema panda_messenger;
revoke all on schema panda_messenger from public,anon;
grant usage on schema panda_messenger to authenticated;

alter table public.workspace_chats add column kind text not null default 'group'
 check(kind in ('group','department','channel','project','order')), add column order_ref text check(length(order_ref)<=80);
alter table public.workspace_chat_members
 add column folder text check(length(folder)<=40),add column archived boolean not null default false,
 add column flag_unread boolean not null default false, add column silence_until timestamptz,
 add column mentions_only boolean not null default false, add column moderator boolean not null default false,
 add column delivered bigint not null default 0, add column viewed_at timestamptz;
alter table public.workspace_chat_messages
 add column root_id bigint, add column edited_at timestamptz, add column removed_at timestamptz,
 add column pinned boolean not null default false,add column resolved boolean not null default false,
 add column decision boolean not null default false,add column album uuid;
with recursive roots as (
 select id,id as root,chat_id from public.workspace_chat_messages where reply_to is null
 union all select child.id,r.root,r.chat_id from roots r join public.workspace_chat_messages child
 on child.chat_id=r.chat_id and child.reply_to=r.id
)
update public.workspace_chat_messages m set root_id=r.root from roots r where r.id=m.id and r.root<>m.id;
create index messenger_root_idx on public.workspace_chat_messages(chat_id,root_id,id) where root_id is not null;
create index messenger_files_idx on public.workspace_chat_messages(chat_id,id desc) where file_path is not null;
create index messenger_words_idx on public.workspace_chat_messages using gin(to_tsvector('simple',body||' '||coalesce(file_name,'')));
create table panda_messenger.presence(
 uid uuid primary key references public.app_profiles on delete cascade, seen timestamptz, state text not null default 'online'
 check(state in ('online','away','busy','vacation','remote','offline')), note text check(length(note)<=100),
 typing uuid, pulse timestamptz, recording boolean not null default false);
create table panda_messenger.flags(
 uid uuid references public.app_profiles on delete cascade, mid bigint references public.workspace_chat_messages on delete cascade,
 saved boolean not null default false, tag text check(length(tag)<=50), remind_at timestamptz, following boolean,
 cursor_id bigint not null default 0, listened boolean default false, primary key(uid,mid));
create index messenger_reminder_idx on panda_messenger.flags(remind_at) where remind_at is not null;
create table panda_messenger.queue(
 request uuid primary key, uid uuid not null references public.app_profiles on delete cascade,
 chat uuid references public.workspace_chats on delete cascade, body text not null check(length(btrim(body)) between 1 and 4000),
 due timestamptz, tag text check(length(tag)<=50), created timestamptz not null default now());
create index messenger_queue_due_idx on panda_messenger.queue(due) where chat is not null;
create table panda_messenger.versions(
 mid bigint references public.workspace_chat_messages on delete cascade, changed timestamptz not null default clock_timestamp(), body text not null);
create index messenger_version_idx on panda_messenger.versions(mid);
create table panda_messenger.receipts(
 mid bigint references public.workspace_chat_messages on delete cascade, uid uuid references public.app_profiles on delete cascade,
 at_time timestamptz not null default now(),primary key(mid,uid));
alter table panda_messenger.flags enable row level security;
alter table panda_messenger.presence enable row level security;
alter table panda_messenger.queue enable row level security;
alter table panda_messenger.versions enable row level security;
alter table panda_messenger.receipts enable row level security;
revoke all on all tables in schema panda_messenger from public,anon,authenticated;

create function panda_messenger.guard_message() returns trigger language plpgsql security definer set search_path='' as $$
declare parent public.workspace_chat_messages%rowtype;
begin
 if tg_op='INSERT' and not exists(select 1 from public.workspace_chat_members member join public.workspace_chats c on c.id=member.chat_id
 where c.id=new.chat_id and member.user_id=new.sender_id and (c.kind<>'channel' or member.moderator or c.owner_id=new.sender_id))
 then raise exception 'Публикация недоступна' using errcode='42501'; end if;
 if new.reply_to is not null then
  select * into parent from public.workspace_chat_messages where id=new.reply_to and chat_id=new.chat_id;
  if not found or parent.removed_at is not null or parent.id>=new.id then raise exception 'Ответ недоступен';end if;
  new.root_id:=coalesce(parent.root_id,parent.id);
  if exists(select 1 from public.workspace_chat_messages where id=new.root_id and resolved) then raise exception 'Обсуждение закрыто';end if;
 end if;
 return new;
end $$;
create trigger panda_guard_message before insert or update of reply_to on public.workspace_chat_messages for each row execute function panda_messenger.guard_message();
create function panda_messenger.on_read() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.last_read>old.last_read then
  new.flag_unread:=false;new.viewed_at:=now();new.delivered:=greatest(new.delivered,new.last_read);
  insert into panda_messenger.receipts(mid,uid)
   select id,new.user_id from public.workspace_chat_messages where chat_id=new.chat_id and id>greatest(old.last_read,new.joined_after)
     and id<=new.last_read and sender_id<>new.user_id on conflict do nothing;
 end if;
 return new;
end $$;
create trigger panda_on_read before update of last_read on public.workspace_chat_members for each row execute function panda_messenger.on_read();

-- No impersonation. A scheduled request can only send its stored text to its original chat.
create function panda_messenger.dispatch_due() returns void language plpgsql security definer set search_path='' as $$
declare job panda_messenger.queue%rowtype;
begin
 for job in select * from panda_messenger.queue where chat is not null and due<=now() order by due limit 30 for update skip locked loop
  if exists(select 1 from public.workspace_chat_members m join public.workspace_chats c on c.id=m.chat_id
    join public.app_user_access a on a.user_id=m.user_id where m.user_id=job.uid and m.chat_id=job.chat and not a.is_blocked
     and a.system_role is not null and (c.kind<>'channel' or c.owner_id=job.uid or m.moderator)) then
   insert into public.workspace_chat_messages(chat_id,sender_id,request_id,body) values(job.chat,job.uid,job.request,job.body)
    on conflict(request_id) do nothing;
   delete from panda_messenger.queue where request=job.request;
  else update panda_messenger.queue set due=null where request=job.request; end if;
 end loop;
 insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key)
 select f.uid,'chat_reminder','messenger','Напоминание о сообщении','Перейти к сообщению',
   '/messenger?chat='||m.chat_id||'&message='||m.id,'msg:'||m.id||':'||extract(epoch from f.remind_at)
 from panda_messenger.flags f join public.workspace_chat_messages m on m.id=f.mid
 join public.workspace_chat_members cm on cm.chat_id=m.chat_id and cm.user_id=f.uid
 where f.remind_at<=now() and m.removed_at is null on conflict(recipient_id,dedupe_key) do nothing;
 update panda_messenger.flags set remind_at=null where remind_at<=now();
end $$;
do $$begin
 if exists(select from pg_extension where extname='pg_cron') then
  begin perform cron.schedule('panda-messenger-due','* * * * *','select panda_messenger.dispatch_due()');
  exception when insufficient_privilege or undefined_function then null;end;
 end if;
end$$;

create function panda_messenger.run(op text, args jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=public.workspace_chat_actor(); cid uuid:=(args->>'chat')::uuid; mid_arg bigint:=(args->>'id')::bigint;
 val text:=btrim(coalesce(args->>'value','')); target uuid:=(args->>'user')::uuid;
 ch public.workspace_chats%rowtype; me public.workspace_chat_members%rowtype; msg public.workspace_chat_messages%rowtype;
 result jsonb; data jsonb; rid bigint; rights boolean:=false; profile_name text; kind_arg text:=args->>'kind';
 term text:=left(btrim(coalesce(args->>'q','')),200); request_arg uuid:=(args->>'request')::uuid;
begin
 select btrim(concat_ws(' ',first_name,last_name)) into profile_name from public.app_profiles where id=actor;
 if op='unread' then
   if exists(select from panda_messenger.queue where chat is not null and due<=now())
      or exists(select from panda_messenger.flags where remind_at<=now()) then perform panda_messenger.dispatch_due(); end if;
   data:=public.workspace_messenger_unread();
   select coalesce(jsonb_agg(it||jsonb_build_object('muted',cm.muted or coalesce(cm.silence_until>now(),false)
      or (cm.mentions_only and strpos(lower(latest.body),lower('@'||profile_name))=0) or coalesce(pr.state='busy',false),
      'preview',left(coalesce(nullif(latest.body,''),latest.file_name,'Вложение'),100))),'[]') into result
   from jsonb_array_elements(data->'chats') it join public.workspace_chat_members cm on cm.chat_id=(it->>'id')::uuid and cm.user_id=actor
   join public.workspace_chat_messages latest on latest.id=(it->>'latest')::bigint and latest.chat_id=cm.chat_id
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
    'mention',exists(select 1 from public.workspace_chat_messages x where x.chat_id=c.id and x.id>m.last_read and x.sender_id<>actor
      and strpos(lower(x.body),lower('@'||profile_name))>0),
    'pin',(select jsonb_build_object('id',x.id,'text',left(coalesce(nullif(x.body,''),x.file_name,'Стикер'),100))
       from public.workspace_chat_messages x where x.chat_id=c.id and x.pinned and x.removed_at is null order by x.id desc limit 1)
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
   insert into panda_messenger.queue(request,uid,chat,body,due,tag) values(request_arg,actor,case when op='schedule' then cid end,
    val,(args->>'due')::timestamptz,left(args->>'tag',50)) on conflict do nothing;
   return '{}'::jsonb;
 elsif op='unqueue' then
   delete from panda_messenger.queue where request=request_arg and uid=actor;return '{}'::jsonb;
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
 if op='pulse' then
   insert into panda_messenger.presence(uid,seen,typing,pulse,recording) values(actor,now(),cid,now(),coalesce((args->>'recording')::boolean,false))
   on conflict(uid) do update set seen=now(),typing=cid,pulse=now(),recording=excluded.recording;
   return '{}'::jsonb;
 end if;
 if op='search' then
  select coalesce(jsonb_agg(to_jsonb(hit) order by hit.id desc),'[]') into result from (
    select m.id,m.chat_id,m.sender_id,m.body,m.created_at,m.file_name,m.file_path,m.sticker,m.pinned,m.decision,m.resolved,f.tag,
     btrim(concat_ws(' ',p.first_name,p.last_name)) as sender_name,coalesce(m.root_id,m.id) as root
    from public.workspace_chat_members cm join public.workspace_chat_messages m on m.chat_id=cm.chat_id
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
       when 'mentions' then strpos(lower(m.body),lower('@'||profile_name))>0
       when 'threads' then m.root_id is null and exists(select from public.workspace_chat_messages reply where reply.root_id=m.id)
          and (f.following is true or (f.following is null and (m.sender_id=actor or exists(select from public.workspace_chat_messages sub where sub.root_id=m.id and sub.sender_id=actor))))
       else true end order by m.id desc limit 60
   ) hit;
   return result;
 end if;
 if cid is null then raise exception 'Чат недоступен' using errcode='42501';end if;


 if op='page' then
  data:=public.workspace_chat_everyday_page(cid,(args->>'before')::bigint,coalesce((args->>'files')::boolean,false),
     coalesce((args->>'open')::boolean,false),(args->>'target')::bigint,(args->>'after')::bigint);
  select coalesce(jsonb_agg(it||jsonb_build_object('root',coalesce(m.root_id,m.id),'edited',m.edited_at,
     'removed',m.removed_at,'pinned',m.pinned,'saved',coalesce(f.saved,false),'listened',f.listened,'album',m.album,
     'replies',r.total,'unread_replies',r.fresh,'decision',m.decision,'resolved',m.resolved) order by n),'[]')
  into result from jsonb_array_elements(data->'messages') with ordinality a(it,n)
    join public.workspace_chat_messages m on m.chat_id=cid and m.id=(it->>'id')::bigint
    left join panda_messenger.flags f on f.uid=actor and f.mid=m.id
    cross join lateral (select count(*) as total,count(*) filter(where z.id>coalesce(f.cursor_id,0) and z.sender_id<>actor) as fresh
      from public.workspace_chat_messages z where z.chat_id=cid and z.root_id=m.id and z.removed_at is null) r;
  return data||jsonb_build_object('messages',result);
 elsif op='people' then
   select coalesce(jsonb_agg(jsonb_build_object('id',cm.user_id,'name',btrim(concat_ws(' ',p.first_name,p.last_name)),
    'admin',cm.moderator,'owner',cm.user_id=ch.owner_id,'delivered',cm.delivered,'read',cm.last_read,'joined',cm.joined_after,
    'at',rc.at_time,'reactions',(select jsonb_agg(rx.emoji order by rx.emoji) from public.workspace_chat_reactions rx
      join public.workspace_chat_messages rm on rm.id=rx.message_id and rm.chat_id=cid where rx.message_id=mid_arg and rx.user_id=cm.user_id),
    'typing',pr.typing=cid and pr.pulse>now()-interval '6 seconds' and pr.state<>'offline',
    'recording',pr.recording,'online',pr.seen>now()-interval '45 seconds' and pr.state<>'offline','state',pr.state,
    'note',pr.note,'last_seen',case when pr.state<>'offline' then pr.seen end)),'[]')
   into result from public.workspace_chat_members cm join public.app_profiles p on p.id=cm.user_id
   left join panda_messenger.presence pr on pr.uid=p.id
   left join panda_messenger.receipts rc on rc.mid=mid_arg and rc.uid=p.id
     and exists(select from public.workspace_chat_messages x where x.id=mid_arg and x.chat_id=cid)
   where cm.chat_id=cid;
   return result;
 elsif op='received' then
   update public.workspace_chat_members set delivered=mid_arg where chat_id=cid and user_id=actor and delivered<mid_arg
     and exists(select from public.workspace_chat_messages where chat_id=cid and id=mid_arg);
   return '{}'::jsonb;
 elsif op='folder' then
   update public.workspace_chat_members set folder=nullif(val,'') where chat_id=cid and user_id=actor;
 elsif op='archive' then
   update public.workspace_chat_members set archived=not archived where chat_id=cid and user_id=actor;
 elsif op='unseen' then
   update public.workspace_chat_members set flag_unread=true where chat_id=cid and user_id=actor;
 elsif op='read' then
   update public.workspace_chat_members set flag_unread=false,last_read=greatest(last_read,coalesce((select max(id) from public.workspace_chat_messages where chat_id=cid),0))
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
 elsif op='send' then
   data:=public.workspace_chat_send_everyday(cid,request_arg,val,args->>'filename',args->>'sticker',(args->>'reply')::bigint);
   if args->>'album' is not null then
     update public.workspace_chat_messages set album=(args->>'album')::uuid where id=(data->>'id')::bigint and sender_id=actor and album is null;
   end if;
   return data||jsonb_build_object('album',args->>'album');
 else
  select * into msg from public.workspace_chat_messages where id=mid_arg and chat_id=cid;
  if not found then raise exception 'Сообщение недоступно' using errcode='42501'; end if;
  rid:=coalesce(msg.root_id,msg.id);
  if op='thread' then
    select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'sender_id',m.sender_id,'sender_name',btrim(concat_ws(' ',p.first_name,p.last_name)),
      'body',m.body,'created_at',m.created_at,'sticker',m.sticker,'file_name',m.file_name,'decision',m.decision,
      'fresh',m.id>coalesce(f.cursor_id,0) and m.id<>rid and m.sender_id<>actor) order by m.id),'[]')
    into result from public.workspace_chat_messages m left join public.app_profiles p on p.id=m.sender_id
     left join panda_messenger.flags f on f.uid=actor and f.mid=rid where m.chat_id=cid and (m.id=rid or m.root_id=rid);
    insert into panda_messenger.flags(uid,mid,cursor_id) values(actor,rid,(result->-1->>'id')::bigint)
      on conflict(uid,mid) do update set cursor_id=greatest(panda_messenger.flags.cursor_id,excluded.cursor_id);
    return jsonb_build_object('messages',result,'root',rid,'closed',(select resolved from public.workspace_chat_messages where id=rid),
      'manage',rights or (select sender_id=actor from public.workspace_chat_messages where id=rid),
      'following',coalesce((select following from panda_messenger.flags where uid=actor and mid=rid),
        exists(select from public.workspace_chat_messages where (id=rid or root_id=rid) and sender_id=actor)));
  elsif op='follow' then
   insert into panda_messenger.flags(uid,mid,following) values(actor,rid,val='on')
   on conflict(uid,mid) do update set following=excluded.following;
  elsif op in ('resolve','decision') and (rights or exists(select from public.workspace_chat_messages where id=rid and sender_id=actor)) then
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
   update public.workspace_chat_messages set body=val,edited_at=now() where id=mid_arg and removed_at is null;
  elsif op='delete' and msg.sender_id=actor then
   update public.workspace_chat_messages set body='Сообщение удалено',file_as_document=false,file_path=null,file_name=null,
     sticker=null,removed_at=now(),pinned=false,decision=false,reply_to=null where id=mid_arg;
   delete from panda_messenger.versions where mid=mid_arg;
   delete from public.workspace_chat_reactions where message_id=mid_arg;
  else raise exception 'Действие недоступно' using errcode='42501';end if;
 end if;
 if op in ('save','remind','follow','folder','archive','unseen','alerts','read','listen') then perform public.workspace_chat_signal(array[actor]);
 else perform public.workspace_chat_signal(array(select user_id from public.workspace_chat_members where chat_id=cid));end if;
 return '{}'::jsonb;
end $$;

create function panda_messenger.notify_thread() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.root_id is not null and old.root_id is distinct from new.root_id then
   insert into public.app_notifications(recipient_id,kind,category,title,body,href,dedupe_key)
    select cm.user_id,'chat_thread','messenger','Ответ в обсуждении','Открыть ответ','/messenger?chat='||new.chat_id||'&message='||new.id,'reply:'||new.id
    from public.workspace_chat_members cm left join panda_messenger.flags f on f.uid=cm.user_id and f.mid=new.root_id
    where cm.chat_id=new.chat_id and cm.user_id<>new.sender_id and not cm.muted and not cm.mentions_only
      and not exists (select from panda_messenger.presence p where p.uid=cm.user_id and p.state='busy') and coalesce(cm.silence_until,now())<=now()
      and coalesce(f.following,exists(select from public.workspace_chat_messages x where x.sender_id=cm.user_id and
        (x.id=new.root_id or x.root_id=new.root_id))) on conflict(recipient_id,dedupe_key) do nothing;
 end if;
 return new;
end $$;
create trigger panda_thread_reply after update of reply_to on public.workspace_chat_messages for each row execute function panda_messenger.notify_thread();
create function public.workspace_messenger_hub(p_op text,p_args jsonb default '{}') returns jsonb
language sql security invoker set search_path='' as $$select panda_messenger.run(p_op,p_args)$$;
revoke all on all functions in schema panda_messenger from public,anon,authenticated;
revoke all on function public.workspace_messenger_hub(text,jsonb) from public,anon;
grant execute on function public.workspace_messenger_hub(text,jsonb),panda_messenger.run(text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
