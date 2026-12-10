begin;

create table public.workspace_chats (
  id uuid primary key default gen_random_uuid(),
  title text check (char_length(btrim(title)) between 1 and 100),
  direct_key text unique,
  created_at timestamptz not null default now(),
  check ((title is null) <> (direct_key is null))
);

create table public.workspace_chat_members (
  chat_id uuid not null references public.workspace_chats(id) on delete cascade,
  user_id uuid not null references public.app_profiles(id) on delete cascade,
  last_read bigint not null default 0,
  primary key (chat_id, user_id)
);
create index workspace_chat_members_user_idx on public.workspace_chat_members(user_id, chat_id);

create table public.workspace_chat_messages (
  id bigint generated always as identity primary key,
  chat_id uuid not null references public.workspace_chats(id) on delete cascade,
  sender_id uuid references public.app_profiles(id) on delete set null,
  request_id uuid not null unique,
  body text not null check (char_length(body) <= 4000),
  file_name text check (char_length(file_name) between 1 and 255),
  file_path text unique,
  created_at timestamptz not null default now(),
  check ((file_name is null) = (file_path is null)),
  check (body <> '' or file_path is not null)
);
create index workspace_chat_messages_history_idx on public.workspace_chat_messages(chat_id, id desc);

alter table public.workspace_chats enable row level security;
alter table public.workspace_chat_members enable row level security;
alter table public.workspace_chat_messages enable row level security;
revoke all on public.workspace_chats, public.workspace_chat_members, public.workspace_chat_messages from public, anon, authenticated;

create function public.workspace_chat_actor()
returns uuid language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := auth.uid();
begin
  if not exists (
    select 1 from public.app_user_access a join public.app_profiles p on p.id = a.user_id
    where a.user_id = actor and not a.is_blocked and a.system_role is not null
  ) then raise exception 'Нет доступа к мессенджеру' using errcode = '42501'; end if;
  return actor;
end;
$$;

create function public.workspace_chat_directory()
returns table(id uuid, name text) language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  return query
    select p.id, coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Сотрудник')
    from public.app_user_access a join public.app_profiles p on p.id = a.user_id
    where a.user_id <> actor and not a.is_blocked and a.system_role is not null
    order by p.last_name, p.first_name, p.id;
end;
$$;

create function public.workspace_chat_create(p_members uuid[], p_title text, p_request uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  participants uuid[];
  chat_title text := nullif(btrim(p_title), '');
  chat_key text;
  chat uuid;
begin
  select array_agg(distinct member order by member) into participants
  from unnest(p_members) member where member <> actor;
  if coalesce(cardinality(participants), 0) not between 1 and 49
      or (chat_title is null and cardinality(participants) <> 1)
      or char_length(chat_title) > 100 or p_request is null then
    raise exception 'Проверьте название и участников чата';
  end if;
  if exists (
    select 1 from unnest(participants) member
    where not exists (
      select 1 from public.app_user_access a join public.app_profiles p on p.id = a.user_id
      where a.user_id = member and not a.is_blocked and a.system_role is not null
    )
  ) then raise exception 'Один из участников недоступен'; end if;

  if chat_title is null then
    chat_key := least(actor, participants[1])::text || ':' || greatest(actor, participants[1])::text;
    insert into public.workspace_chats(direct_key) values (chat_key)
      on conflict (direct_key) do nothing returning id into chat;
    if chat is null then
      select id into chat from public.workspace_chats where direct_key = chat_key;
      return chat;
    end if;
  else
    insert into public.workspace_chats(id, title) values (p_request, chat_title)
      on conflict (id) do nothing returning id into chat;
    if chat is null then
      if not exists (select 1 from public.workspace_chat_members where chat_id = p_request and user_id = actor)
      then raise exception 'Не удалось создать чат'; end if;
      return p_request;
    end if;
  end if;

  insert into public.workspace_chat_members(chat_id, user_id)
    select chat, member from unnest(array_append(participants, actor)) member;
  return chat;
end;
$$;

create function public.workspace_chats_list()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  return jsonb_build_object('user_id', actor, 'chats', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'title', coalesce(c.title, members.peer_name, 'Сотрудник'),
      'is_group', c.direct_key is null, 'member_count', members.total,
      'preview', left(coalesce(nullif(latest.body, ''), latest.file_name), 150),
      'last_at', latest.created_at, 'unread', unread.total
    ) order by coalesce(latest.created_at, c.created_at) desc, c.id)
    from public.workspace_chat_members my
    join public.workspace_chats c on c.id = my.chat_id
    cross join lateral (
      select count(*) as total,
        max(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''))
          filter (where m.user_id <> actor) as peer_name
      from public.workspace_chat_members m join public.app_profiles p on p.id = m.user_id
      where m.chat_id = c.id
    ) members
    left join lateral (
      select body, file_name, created_at from public.workspace_chat_messages
      where chat_id = c.id order by id desc limit 1
    ) latest on true
    cross join lateral (
      select count(*) as total from public.workspace_chat_messages
      where chat_id = c.id and id > my.last_read and sender_id is distinct from actor
    ) unread
    where my.user_id = actor
  ), '[]'::jsonb));
end;
$$;

create function public.workspace_chat_history(p_chat uuid, p_before bigint default null, p_files boolean default false)
returns table(id bigint, sender_id uuid, sender_name text, body text, file_name text, file_path text, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  if not exists (select 1 from public.workspace_chat_members where chat_id = p_chat and user_id = actor)
  then raise exception 'Чат недоступен' using errcode = '42501'; end if;
  return query select m.id, m.sender_id, coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Сотрудник'),
    m.body, m.file_name, m.file_path, m.created_at
    from public.workspace_chat_messages m left join public.app_profiles p on p.id = m.sender_id
    where m.chat_id = p_chat and (p_before is null or m.id < p_before) and (not p_files or m.file_path is not null)
    order by m.id desc limit 50;
end;
$$;

create function public.workspace_chat_mark_read(p_chat uuid, p_message bigint)
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  update public.workspace_chat_members
    set last_read = p_message
    where chat_id = p_chat and user_id = actor and last_read < p_message
      and exists (select 1 from public.workspace_chat_messages where chat_id = p_chat and id = p_message);
end;
$$;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('workspace-messenger', 'workspace-messenger', false, 26214400, array['application/octet-stream']);

create function public.workspace_chat_file_access(p_path text, p_operation text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_chat_members m
    join public.app_user_access a on a.user_id = m.user_id
    where m.user_id = auth.uid() and not a.is_blocked and a.system_role is not null
      and split_part(p_path, '/', 1) = m.chat_id::text
      and case p_operation
        when 'upload' then p_path ~ ('^' || m.chat_id || '/' || m.user_id || '/[0-9a-f-]{36}$')
        when 'download' then exists (
          select 1 from public.workspace_chat_messages msg where msg.chat_id = m.chat_id and msg.file_path = p_path
        ) or split_part(p_path, '/', 2) = m.user_id::text
        else false
      end
  );
$$;

create policy workspace_messenger_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'workspace-messenger' and public.workspace_chat_file_access(name, 'upload'));
create policy workspace_messenger_download on storage.objects for select to authenticated
  using (bucket_id = 'workspace-messenger' and public.workspace_chat_file_access(name, 'download'));

create function public.workspace_chat_send(p_chat uuid, p_request uuid, p_body text, p_file_name text default null)
returns bigint language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  message_id bigint;
  message_body text := btrim(coalesce(p_body, ''));
  object_path text;
begin
  if not exists (select 1 from public.workspace_chat_members where chat_id = p_chat and user_id = actor)
  then raise exception 'Чат недоступен' using errcode = '42501'; end if;

  -- Serialize sends within a chat so that message IDs follow commit order.
  perform 1 from public.workspace_chats where id = p_chat for update;
  select id into message_id from public.workspace_chat_messages
    where request_id = p_request and chat_id = p_chat and sender_id = actor;
  if found then return message_id; end if;

  if p_file_name is not null then
    object_path := p_chat::text || '/' || actor::text || '/' || p_request::text;
    if not exists (select 1 from storage.objects where bucket_id = 'workspace-messenger' and name = object_path)
    then raise exception 'Файл ещё не загружен'; end if;
  end if;
  insert into public.workspace_chat_messages(chat_id, sender_id, request_id, body, file_name, file_path)
    values (p_chat, actor, p_request, message_body, p_file_name, object_path)
    returning id into message_id;
  return message_id;
end;
$$;

revoke all on function public.workspace_chat_actor() from public, anon, authenticated;
revoke all on function public.workspace_chat_directory(), public.workspace_chat_create(uuid[], text, uuid),
  public.workspace_chats_list(), public.workspace_chat_history(uuid, bigint, boolean),
  public.workspace_chat_mark_read(uuid, bigint), public.workspace_chat_file_access(text, text),
  public.workspace_chat_send(uuid, uuid, text, text) from public, anon;
grant execute on function public.workspace_chat_directory(), public.workspace_chat_create(uuid[], text, uuid),
  public.workspace_chats_list(), public.workspace_chat_history(uuid, bigint, boolean),
  public.workspace_chat_mark_read(uuid, bigint), public.workspace_chat_file_access(text, text),
  public.workspace_chat_send(uuid, uuid, text, text) to authenticated;

commit;
