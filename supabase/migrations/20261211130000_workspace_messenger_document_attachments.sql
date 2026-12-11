begin;

alter table public.workspace_chat_messages
  add column file_as_document boolean not null default false,
  add constraint workspace_chat_document_has_file check (not file_as_document or file_path is not null);

create function public.workspace_chat_send_document(
  p_chat uuid, p_request uuid, p_body text, p_file_name text,
  p_sticker text default null, p_reply bigint default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  result jsonb;
  existing_id bigint;
  as_document boolean;
begin
  if p_file_name is null or p_sticker is not null then
    raise exception 'Укажите файл для сообщения' using errcode = '22023';
  end if;

  -- Serialize with the existing send operation so retries preserve the original mode.
  perform 1 from public.workspace_chats where id = p_chat for update;
  select id into existing_id from public.workspace_chat_messages
    where chat_id = p_chat and sender_id = actor and request_id = p_request;

  result := public.workspace_chat_send_everyday(p_chat, p_request, p_body, p_file_name, p_sticker, p_reply);
  if existing_id is null then
    update public.workspace_chat_messages set file_as_document = true
      where id = (result->>'id')::bigint and chat_id = p_chat and sender_id = actor;
  end if;
  select file_as_document into as_document from public.workspace_chat_messages
    where id = (result->>'id')::bigint and chat_id = p_chat and sender_id = actor;
  return jsonb_set(result, '{file_as_document}', to_jsonb(coalesce(as_document, false)));
end;
$$;

revoke all on function public.workspace_chat_send_document(uuid,uuid,text,text,text,bigint) from public, anon;
grant execute on function public.workspace_chat_send_document(uuid,uuid,text,text,text,bigint) to authenticated;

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
