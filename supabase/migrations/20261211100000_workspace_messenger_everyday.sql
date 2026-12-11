begin;

alter table public.workspace_chat_members add column pinned_at timestamptz;
alter table public.workspace_chats
  add column group_avatar text check (group_avatar in ('📦','🚚','🛒','📊','🧾','👥'));
alter table public.workspace_chat_messages
  add column reply_to bigint references public.workspace_chat_messages(id) on delete set null;
create index workspace_chat_messages_reply_idx on public.workspace_chat_messages(reply_to) where reply_to is not null;

create table public.workspace_chat_reactions (
  message_id bigint not null references public.workspace_chat_messages(id) on delete cascade,
  user_id uuid not null references public.app_profiles(id) on delete cascade,
  emoji text not null check (emoji in ('👍','❤️','🔥','👏','😂','👀')),
  primary key (message_id, user_id, emoji)
);
alter table public.workspace_chat_reactions enable row level security;
revoke all on public.workspace_chat_reactions from public, anon, authenticated;

create function public.workspace_chat_create_everyday(p_members uuid[], p_title text, p_request uuid, p_avatar text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  chat uuid;
begin
  if p_avatar is not null and nullif(btrim(p_title), '') is null then
    raise exception 'Аватар доступен для группового чата';
  end if;
  chat := public.workspace_chat_create(p_members, p_title, p_request);
  if p_avatar is not null then
    update public.workspace_chats set group_avatar = p_avatar
    where id = chat and owner_id = actor and direct_key is null and group_avatar is null;
  end if;
  return chat;
end;
$$;

create function public.workspace_chats_everyday()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  result jsonb := public.workspace_chats_list();
begin
  return jsonb_set(result, '{chats}', coalesce((
    select jsonb_agg(item || jsonb_build_object('pinned_at', m.pinned_at, 'group_avatar', c.group_avatar)
      order by m.pinned_at desc nulls last, ord)
    from jsonb_array_elements(result->'chats') with ordinality as list(item, ord)
    join public.workspace_chat_members m on m.chat_id = (item->>'id')::uuid and m.user_id = actor
    join public.workspace_chats c on c.id = m.chat_id
  ), '[]'::jsonb));
end;
$$;

create function public.workspace_chat_set_pin(p_chat uuid, p_pinned boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  update public.workspace_chat_members
  set pinned_at = case when p_pinned then coalesce(pinned_at, now()) else null end
  where chat_id = p_chat and user_id = actor;
  if not found then raise exception 'Чат недоступен' using errcode = '42501'; end if;
  perform public.workspace_chat_signal(array[actor]);
end;
$$;

create function public.workspace_chat_set_reaction(p_chat uuid, p_message bigint, p_emoji text, p_enabled boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  perform 1 from public.workspace_chats where id = p_chat for update;
  if not exists (select 1 from public.workspace_chat_members where chat_id = p_chat and user_id = actor)
    or not exists (select 1 from public.workspace_chat_messages where chat_id = p_chat and id = p_message)
  then raise exception 'Сообщение недоступно' using errcode = '42501'; end if;

  if p_enabled then
    insert into public.workspace_chat_reactions(message_id, user_id, emoji)
      values (p_message, actor, p_emoji) on conflict do nothing;
  else
    delete from public.workspace_chat_reactions where message_id = p_message and user_id = actor and emoji = p_emoji;
  end if;
  if found then
    perform public.workspace_chat_signal(array(select user_id from public.workspace_chat_members where chat_id = p_chat));
  end if;
end;
$$;

create function public.workspace_chat_send_everyday(
  p_chat uuid, p_request uuid, p_body text, p_file_name text default null,
  p_sticker text default null, p_reply bigint default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  result jsonb;
  message_id bigint;
begin
  perform 1 from public.workspace_chats where id = p_chat for update;
  if not exists (select 1 from public.workspace_chat_members where chat_id = p_chat and user_id = actor)
  then raise exception 'Чат недоступен' using errcode = '42501'; end if;

  select id into message_id from public.workspace_chat_messages
  where chat_id = p_chat and sender_id = actor and request_id = p_request;
  if p_reply is not null and message_id is null and not exists (
    select 1 from public.workspace_chat_messages where chat_id = p_chat and id = p_reply
  ) then raise exception 'Сообщение для ответа недоступно' using errcode = '42501'; end if;

  result := public.workspace_chat_send_message(p_chat, p_request, p_body, p_file_name, p_sticker);
  if p_reply is not null and message_id is null then
    update public.workspace_chat_messages set reply_to = p_reply where id = (result->>'id')::bigint;
    result := jsonb_set(result, '{reply_to}', to_jsonb(p_reply));
  end if;
  return result;
end;
$$;

create function public.workspace_chat_everyday_page(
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
    'file_path', m.file_path, 'created_at', m.created_at, 'request_id', m.request_id,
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

revoke all on function public.workspace_chat_create_everyday(uuid[],text,uuid,text),
  public.workspace_chats_everyday(), public.workspace_chat_set_pin(uuid,boolean),
  public.workspace_chat_set_reaction(uuid,bigint,text,boolean),
  public.workspace_chat_send_everyday(uuid,uuid,text,text,text,bigint),
  public.workspace_chat_everyday_page(uuid,bigint,boolean,boolean,bigint,bigint) from public, anon;
grant execute on function public.workspace_chat_create_everyday(uuid[],text,uuid,text),
  public.workspace_chats_everyday(), public.workspace_chat_set_pin(uuid,boolean),
  public.workspace_chat_set_reaction(uuid,bigint,text,boolean),
  public.workspace_chat_send_everyday(uuid,uuid,text,text,text,bigint),
  public.workspace_chat_everyday_page(uuid,bigint,boolean,boolean,bigint,bigint) to authenticated;

commit;
