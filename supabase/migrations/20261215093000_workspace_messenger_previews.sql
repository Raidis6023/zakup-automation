begin;

-- Keep the list and history contracts compatible while enriching their previews.
-- Storage metadata supplies bytes for both newly uploaded and historic files.
create or replace function public.workspace_chats_list()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  return jsonb_build_object('user_id', actor, 'chats', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'title', coalesce(c.title, members.peer_name, 'Сотрудник'),
      'is_group', c.direct_key is null, 'member_count', members.total,
      'avatar_path', case when c.direct_key is not null then members.peer_avatar end,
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
      select id, body, file_name, created_at, sticker, sender_id from public.workspace_chat_messages
      where chat_id = c.id order by id desc limit 1
    ) latest on true
    left join public.app_profiles sender on sender.id = latest.sender_id and c.direct_key is null
    cross join lateral (
      select count(*) as total from public.workspace_chat_messages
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
    select id into read_boundary from public.workspace_chat_messages
    where chat_id = p_chat and id > read_cursor and sender_id is distinct from actor
    order by id limit 1;

    if p_open and read_boundary is not null and (
      select count(*) from (
        select id from public.workspace_chat_messages where chat_id = p_chat and id >= read_boundary limit 41
      ) recent
    ) > 40 then
      anchor := read_boundary;
    end if;
  end if;

  if anchor is not null and not exists (
    select 1 from public.workspace_chat_messages where chat_id = p_chat and id = anchor
  ) then raise exception 'Сообщение недоступно' using errcode = '42501'; end if;

  with page as (
    (select m.* from public.workspace_chat_messages m
     where m.chat_id = p_chat and (not p_files or m.file_path is not null)
       and p_after is null
       and (p_before is null or m.id < p_before) and (anchor is null or m.id < anchor)
     order by m.id desc limit (case when anchor is null then 50 else 10 end))
    union all
    (select m.* from public.workspace_chat_messages m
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
    'sticker', m.sticker, 'avatar_path', sender.avatar_path, 'reply_to', m.reply_to,
    'sender_name', coalesce(nullif(btrim(concat_ws(' ', sender.first_name, sender.last_name)), ''), 'Сотрудник'),
    'quote', case when reply.id is not null then jsonb_build_object(
      'id', reply.id, 'name', coalesce(nullif(btrim(concat_ws(' ', quoted.first_name, quoted.last_name)), ''), 'Сотрудник'),
      'text', left(coalesce(nullif(reply.body, ''), reply.file_name, 'Сообщение'), 180)
    ) end,
    'reactions', coalesce(reaction.items, '[]'::jsonb)
  ) order by m.id desc), '[]'::jsonb)
  into oldest, newest, current_page
  from page m
  left join storage.objects attachment on attachment.bucket_id = 'workspace-messenger'
    and attachment.name = m.file_path
  left join public.app_profiles sender on sender.id = m.sender_id
  left join public.workspace_chat_messages reply on reply.chat_id = p_chat and reply.id = m.reply_to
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
    'has_older', exists (select 1 from public.workspace_chat_messages
      where chat_id = p_chat and id < oldest and (not p_files or file_path is not null)),
    'has_newer', exists (select 1 from public.workspace_chat_messages
      where chat_id = p_chat and id > coalesce(newest, p_after) and (not p_files or file_path is not null)),
    'readers', coalesce((
      select jsonb_agg(jsonb_build_object('last_read', last_read, 'joined_after', joined_after))
      from public.workspace_chat_members where chat_id = p_chat and user_id <> actor
    ), '[]'::jsonb)
  );
end;
$$;

notify pgrst, 'reload schema';

commit;
