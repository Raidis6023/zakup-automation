begin;

-- Personal removal is independent of the author's delete-for-everyone operation.
create table panda_messenger.hidden_messages (
  uid uuid not null references public.app_profiles(id) on delete cascade,
  mid bigint not null references public.workspace_chat_messages(id) on delete cascade,
  primary key (uid, mid)
);
alter table panda_messenger.hidden_messages enable row level security;
revoke all on panda_messenger.hidden_messages from public, anon, authenticated;

-- Private to the existing definer functions. Filter before pagination and aggregation.
create view panda_messenger.visible_messages as
  select m.* from public.workspace_chat_messages m
  where not exists (select from panda_messenger.hidden_messages h
                    where h.uid = (select auth.uid()) and h.mid = m.id);
revoke all on panda_messenger.visible_messages from public, anon, authenticated;

-- A separate private bucket keeps group images independent from employee avatars.
alter table public.workspace_chats add column group_photo text unique;
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('workspace-group-photos', 'workspace-group-photos', false, 524288, array['image/jpeg']);

create function public.workspace_group_photo_access(p_name text, p_write boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare actor uuid;
begin
  if p_name !~ '^groups/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$' then return false; end if;
  actor := public.workspace_chat_actor();
  if p_write then
    return split_part(p_name, '/', 2) = actor::text
       and not exists (select from public.workspace_chats where group_photo = p_name);
  end if;
  return exists (select from public.workspace_chat_members m join public.workspace_chats c on c.id=m.chat_id
                 where m.user_id=actor and c.group_photo=p_name);
end $$;
revoke all on function public.workspace_group_photo_access(text,boolean) from public,anon;
grant execute on function public.workspace_group_photo_access(text,boolean) to authenticated;
create policy group_photo_upload on storage.objects for insert to authenticated
  with check (bucket_id='workspace-group-photos' and public.workspace_group_photo_access(name,true));
create policy group_photo_read on storage.objects for select to authenticated
  using (bucket_id='workspace-group-photos' and (public.workspace_group_photo_access(name,false)
      or public.workspace_group_photo_access(name,true)));
create policy group_photo_discard on storage.objects for delete to authenticated
  using (bucket_id='workspace-group-photos' and public.workspace_group_photo_access(name,true));

create or replace function public.workspace_chat_create_everyday(
  p_members uuid[], p_title text, p_request uuid, p_avatar text default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid := public.workspace_chat_actor();
  chat uuid;
  photo boolean := coalesce(p_avatar like 'groups/%',false);
begin
  if p_avatar is not null and nullif(btrim(p_title), '') is null then
    raise exception 'Аватар доступен для группового чата';
  end if;
  if photo and (p_avatar is distinct from 'groups/'||actor||'/'||p_request||'.jpg'
      or not exists (select from storage.objects where bucket_id='workspace-group-photos' and name=p_avatar)) then
    raise exception 'Фото группы недоступно' using errcode='42501';
  end if;
  chat := public.workspace_chat_create(p_members, p_title, p_request);
  if p_avatar is not null then
    update public.workspace_chats
      set group_photo=case when photo then p_avatar end, group_avatar=case when not photo then p_avatar end
      where id=chat and owner_id=actor and direct_key is null and group_avatar is null and group_photo is null;
    if photo and not exists (select from public.workspace_chats where id=chat and group_photo=p_avatar and owner_id=actor)
      then raise exception 'Не удалось сохранить фото'; end if;
  end if;
  return chat;
end $$;

create or replace function public.workspace_chat_history(p_chat uuid, p_before bigint default null, p_files boolean default false)
returns table(id bigint, sender_id uuid, sender_name text, body text, file_name text, file_path text, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  if not exists (select 1 from public.workspace_chat_members where chat_id = p_chat and user_id = actor)
  then raise exception 'Чат недоступен' using errcode = '42501'; end if;
  return query select m.id, m.sender_id, coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Сотрудник'),
    m.body, m.file_name, m.file_path, m.created_at
    from panda_messenger.visible_messages m left join public.app_profiles p on p.id = m.sender_id
    where m.chat_id = p_chat and (p_before is null or m.id < p_before) and (not p_files or m.file_path is not null)
    order by m.id desc limit 50;
end;
$$;

create or replace function public.workspace_messenger_unread()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  return jsonb_build_object('user_id', actor, 'chats', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'title', coalesce(c.title, peer.name, 'Сотрудник'), 'count', unread.total,
      'latest', unread.latest, 'muted', m.muted
    ) order by unread.latest desc)
    from public.workspace_chat_members m join public.workspace_chats c on c.id = m.chat_id
    cross join lateral (
      select count(*) as total, max(id) as latest from panda_messenger.visible_messages
      where chat_id = m.chat_id and id > m.last_read and sender_id is distinct from actor
    ) unread
    left join lateral (
      select nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') as name
      from public.workspace_chat_members other join public.app_profiles p on p.id = other.user_id
      where other.chat_id = c.id and other.user_id <> actor limit 1
    ) peer on c.direct_key is not null
    where m.user_id = actor and unread.total > 0
  ), '[]'::jsonb));
end;
$$;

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
    where my.user_id = actor
  ), '[]'::jsonb));
end;
$$;

create or replace function public.workspace_chat_everyday_page(
  p_chat uuid, p_before bigint default null, p_files boolean default false,
  p_open boolean default false, p_target bigint default null, p_after bigint default null
)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  read_cursor bigint;
  read_boundary bigint;
  anchor bigint := p_target;
  current_page jsonb;
  oldest bigint;
  newest bigint;
begin
  select last_read into read_cursor from public.workspace_chat_members where chat_id = p_chat and user_id = actor;
  if not found then raise exception 'Чат недоступен' using errcode = '42501'; end if;

  if not p_files then
    select id into read_boundary from panda_messenger.visible_messages
    where chat_id = p_chat and id > read_cursor and sender_id is distinct from actor
    order by id limit 1;

    if p_open and read_boundary is not null and (
      select count(*) from (
        select id from panda_messenger.visible_messages where chat_id = p_chat and id >= read_boundary limit 41
      ) recent
    ) > 40 then
      anchor := read_boundary;
    end if;
  end if;

  if anchor is not null and not exists (
    select 1 from panda_messenger.visible_messages where chat_id = p_chat and id = anchor
  ) then raise exception 'Сообщение недоступно' using errcode = '42501'; end if;

  with page as (
    (select m.* from panda_messenger.visible_messages m
     where m.chat_id = p_chat and (not p_files or m.file_path is not null)
       and p_after is null
       and (p_before is null or m.id < p_before) and (anchor is null or m.id < anchor)
     order by m.id desc limit (case when anchor is null then 50 else 10 end))
    union all
    (select m.* from panda_messenger.visible_messages m
     where m.chat_id = p_chat and (not p_files or m.file_path is not null)
       and (p_after is not null or anchor is not null)
       and (p_after is null or m.id > p_after) and (anchor is null or m.id >= anchor)
     order by m.id limit (case when anchor is null then 50 else 40 end))
  )
  select min(m.id), max(m.id), coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'sender_id', m.sender_id, 'body', m.body, 'file_name', m.file_name,
    'file_path', m.file_path, 'file_as_document', m.file_as_document, 'created_at', m.created_at, 'request_id', m.request_id,
    'file_size', case when attachment.metadata->>'size' ~ '^[0-9]{1,15}$'
      then (attachment.metadata->>'size')::bigint end,
    'sticker', m.sticker, 'avatar_path', sender.avatar_path, 'reply_to', reply.id,
    'sender_name', coalesce(nullif(btrim(concat_ws(' ', sender.first_name, sender.last_name)), ''), 'Сотрудник'),
    'quote', case when reply.id is not null then jsonb_build_object(
      'id', reply.id, 'name', coalesce(nullif(btrim(concat_ws(' ', quoted.first_name, quoted.last_name)), ''), 'Сотрудник'),
      'text', left(coalesce(nullif(reply.body, ''), reply.file_name, case when reply.sticker is not null then 'Стикер' else 'Сообщение' end), 180)
    ) end,
    'reactions', coalesce(reaction.items, '[]'::jsonb)
  ) order by m.id desc), '[]'::jsonb)
  into oldest, newest, current_page
  from page m
  left join storage.objects attachment on attachment.bucket_id = 'workspace-messenger'
    and attachment.name = m.file_path
  left join public.app_profiles sender on sender.id = m.sender_id
  left join panda_messenger.visible_messages reply on reply.chat_id = p_chat and reply.id = m.reply_to
  left join public.app_profiles quoted on quoted.id = reply.sender_id
  left join lateral (
    select jsonb_agg(jsonb_build_object('emoji', g.emoji, 'count', g.total, 'mine', g.mine) order by g.emoji) as items
    from (
      select emoji, count(*) as total, bool_or(user_id = actor) as mine
      from public.workspace_chat_reactions where message_id = m.id group by emoji
    ) g
  ) reaction on true;

  return jsonb_build_object(
    'messages', current_page, 'first_unread', read_boundary, 'last_read', read_cursor,
    'has_older', exists (select 1 from panda_messenger.visible_messages
      where chat_id = p_chat and id < oldest and (not p_files or file_path is not null)),
    'has_newer', exists (select 1 from panda_messenger.visible_messages
      where chat_id = p_chat and id > coalesce(newest, p_after) and (not p_files or file_path is not null)),
    'readers', coalesce((
      select jsonb_agg(jsonb_build_object('last_read', last_read, 'joined_after', joined_after))
      from public.workspace_chat_members where chat_id = p_chat and user_id <> actor
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function panda_messenger.run(op text, args jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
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
   join panda_messenger.visible_messages latest on latest.id=(it->>'latest')::bigint and latest.chat_id=cm.chat_id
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
      and strpos(lower(x.body),lower('@'||profile_name))>0),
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
       when 'mentions' then strpos(lower(m.body),lower('@'||profile_name))>0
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
     'removed',m.removed_at,'pinned',m.pinned,'saved',coalesce(f.saved,false),'listened',f.listened,'album',m.album,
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
 elsif op='send' then
   data:=public.workspace_chat_send_everyday(cid,request_arg,val,args->>'filename',args->>'sticker',(args->>'reply')::bigint);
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

notify pgrst, 'reload schema';
commit;
