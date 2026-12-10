begin;

alter table public.workspace_chats
  add column description text not null default '' check (char_length(description) <= 400),
  add column owner_id uuid references public.app_profiles(id) on delete set null;
alter table public.workspace_chats alter column owner_id set default auth.uid();
-- The previous schema did not record a creator. Leave existing group ownership unset.

alter table public.workspace_chat_members
  add column muted boolean not null default false,
  add column joined_after bigint not null default 0;

alter table public.workspace_chat_messages
  add column sticker text check (sticker in ('ok', 'thanks', 'fire', 'looking', 'done', 'hello'));

update storage.buckets set file_size_limit = 209715200 where id = 'workspace-messenger';

create table public.workspace_chat_signals (
  user_id uuid primary key references public.app_profiles(id) on delete cascade,
  version bigint not null default 1
);
alter table public.workspace_chat_signals enable row level security;
revoke all on public.workspace_chat_signals from public, anon, authenticated;
grant select on public.workspace_chat_signals to authenticated;
create function public.workspace_chat_signal_access(p_user uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select p_user = auth.uid() and exists (
    select 1 from public.app_user_access a where a.user_id = p_user and not a.is_blocked and a.system_role is not null
  );
$$;
revoke all on function public.workspace_chat_signal_access(uuid) from public, anon;
grant execute on function public.workspace_chat_signal_access(uuid) to authenticated;
create policy workspace_chat_signal_recipient on public.workspace_chat_signals for select to authenticated
  using (user_id = auth.uid() and public.workspace_chat_signal_access(user_id));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.workspace_chat_signals;
  end if;
end;
$$;

create function public.workspace_chat_signal(p_users uuid[])
returns void language sql security definer set search_path = ''
as $$
  insert into public.workspace_chat_signals(user_id)
  select distinct id from unnest(p_users) as id order by id
  on conflict (user_id) do update set version = public.workspace_chat_signals.version + 1;
$$;

create function public.workspace_chat_signal_group()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform public.workspace_chat_signal(array(
    select user_id from public.workspace_chat_members where chat_id = new.chat_id
  ));
  return new;
end;
$$;

create trigger workspace_chat_message_signal after insert on public.workspace_chat_messages
  for each row execute function public.workspace_chat_signal_group();
create trigger workspace_chat_read_signal after update of last_read on public.workspace_chat_members
  for each row when (old.last_read is distinct from new.last_read) execute function public.workspace_chat_signal_group();

create function public.workspace_chat_avatar_access(p_path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.app_user_access a
    join public.workspace_chat_members mine on mine.user_id = a.user_id
    join public.workspace_chat_members member on member.chat_id = mine.chat_id
    join public.app_profiles p on p.id = member.user_id
    where a.user_id = auth.uid() and not a.is_blocked and a.system_role is not null and p.avatar_path = p_path
  );
$$;

create policy workspace_chat_shared_avatar on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and public.workspace_chat_avatar_access(name));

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

create function public.workspace_messenger_unread()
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
      select count(*) as total, max(id) as latest from public.workspace_chat_messages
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

create function public.workspace_chat_thread(p_chat uuid, p_before bigint default null, p_files boolean default false)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  return jsonb_build_object(
    'messages', coalesce((
      select jsonb_agg(to_jsonb(h) || jsonb_build_object(
        'request_id', msg.request_id, 'sticker', msg.sticker, 'avatar_path', p.avatar_path
      ) order by h.id desc)
      from public.workspace_chat_history(p_chat, p_before, p_files) h
      join public.workspace_chat_messages msg on msg.id = h.id
      left join public.app_profiles p on p.id = h.sender_id
    ), '[]'::jsonb),
    'readers', coalesce((
      select jsonb_agg(jsonb_build_object('last_read', last_read, 'joined_after', joined_after))
      from public.workspace_chat_members where chat_id = p_chat and user_id <> actor
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.workspace_chat_send(p_chat uuid, p_request uuid, p_body text, p_file_name text default null)
returns bigint language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  message_id bigint;
  message_body text := btrim(coalesce(p_body, ''));
  object_path text;
begin
  -- Check membership under the same lock that serializes changes to the group.
  perform 1 from public.workspace_chats where id = p_chat for update;
  if not exists (select 1 from public.workspace_chat_members where chat_id = p_chat and user_id = actor)
  then raise exception 'Чат недоступен' using errcode = '42501'; end if;
  select id into message_id from public.workspace_chat_messages
    where request_id = p_request and chat_id = p_chat and sender_id = actor;
  if found then return message_id; end if;

  if p_file_name is not null then
    object_path := p_chat::text || '/' || actor::text || '/' || p_request::text;
  end if;
  insert into public.workspace_chat_messages(chat_id, sender_id, request_id, body, file_name, file_path)
    values (p_chat, actor, p_request, message_body, p_file_name, object_path)
    returning id into message_id;
  return message_id;
end;
$$;

create function public.workspace_chat_send_message(
  p_chat uuid, p_request uuid, p_body text, p_file_name text default null, p_sticker text default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  message_id bigint;
  sticker_body text := case p_sticker
    when 'ok' then 'Договорились' when 'thanks' then 'Спасибо!' when 'fire' then 'Огонь'
    when 'looking' then 'Смотрю' when 'done' then 'Готово' when 'hello' then 'Привет!'
  end;
begin
  if p_sticker is not null and (sticker_body is null or p_file_name is not null or btrim(coalesce(p_body, '')) <> '') then
    raise exception 'Недоступный стикер';
  end if;
  message_id := public.workspace_chat_send(p_chat, p_request, coalesce(sticker_body, p_body), p_file_name);
  if p_sticker is not null then
    update public.workspace_chat_messages set sticker = p_sticker
    where id = message_id and sender_id = actor and sticker is null and body = sticker_body and file_path is null;
  end if;
  return (
    select to_jsonb(m) || jsonb_build_object('sender_name', btrim(concat_ws(' ', p.first_name, p.last_name)))
    from public.workspace_chat_messages m join public.app_profiles p on p.id = m.sender_id
    where m.id = message_id and m.sender_id = actor
  );
end;
$$;

create function public.workspace_chat_set_mute(p_chat uuid, p_muted boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  update public.workspace_chat_members set muted = p_muted where chat_id = p_chat and user_id = actor;
  if not found then raise exception 'Чат недоступен' using errcode = '42501'; end if;
  perform public.workspace_chat_signal(array[actor]);
end;
$$;

create function public.workspace_chat_group(p_chat uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare actor uuid := public.workspace_chat_actor();
begin
  if not exists (select 1 from public.workspace_chat_members where chat_id = p_chat and user_id = actor)
  then raise exception 'Чат недоступен' using errcode = '42501'; end if;

  return (
    select jsonb_build_object('description', c.description, 'owner_id', c.owner_id,
      'can_edit', c.owner_id = actor or c.owner_id is null,
      'can_manage_members', c.owner_id is not distinct from actor,
      'people', (
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'name', coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Сотрудник'),
          'avatar_path', p.avatar_path
        ) order by p.last_name, p.first_name, p.id)
        from public.workspace_chat_members m join public.app_profiles p on p.id = m.user_id
        where m.chat_id = p_chat
      ))
    from public.workspace_chats c where c.id = p_chat and c.direct_key is null
  );
end;
$$;

create function public.workspace_chat_group_save(p_chat uuid, p_title text, p_description text, p_members uuid[] default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := public.workspace_chat_actor();
  owner uuid;
  previous uuid[];
  next_members uuid[];
  latest bigint;
begin
  select owner_id into owner from public.workspace_chats where id = p_chat and direct_key is null for update;
  if not found or not exists (
    select 1 from public.workspace_chat_members where chat_id = p_chat and user_id = actor
  ) or (owner is not null and owner <> actor) then
    raise exception 'Настройки чата недоступны' using errcode = '42501';
  end if;
  if coalesce(char_length(btrim(p_title)), 0) not between 1 and 100 or char_length(coalesce(p_description, '')) > 400
  then raise exception 'Проверьте название и описание группы'; end if;

  select array_agg(user_id) into previous from public.workspace_chat_members where chat_id = p_chat;
  if p_members is not null then
    if owner is distinct from actor then raise exception 'Управлять составом может владелец' using errcode = '42501'; end if;
    select array_agg(distinct id) into next_members from unnest(array_append(p_members, actor)) id where id is not null;
    if cardinality(next_members) > 50 or exists (
      select 1 from unnest(next_members) id
      where id <> all(previous) and not exists (
        select 1 from public.app_user_access a join public.app_profiles p on p.id = a.user_id
        where a.user_id = id and not a.is_blocked and a.system_role is not null
      )
    ) then raise exception 'Проверьте состав группы'; end if;

    select coalesce(max(id), 0) into latest from public.workspace_chat_messages where chat_id = p_chat;
    delete from public.workspace_chat_members where chat_id = p_chat and user_id <> all(next_members);
    insert into public.workspace_chat_members(chat_id, user_id, last_read, joined_after)
      select p_chat, id, latest, latest from unnest(next_members) id on conflict do nothing;
  end if;
  update public.workspace_chats set title = btrim(p_title), description = btrim(coalesce(p_description, '')) where id = p_chat;
  perform public.workspace_chat_signal(previous || coalesce(next_members, '{}'::uuid[]));
end;
$$;

revoke all on function public.workspace_chat_signal(uuid[]), public.workspace_chat_signal_group()
  from public, anon, authenticated;
revoke all on function public.workspace_chat_avatar_access(text), public.workspace_messenger_unread(),
  public.workspace_chat_thread(uuid, bigint, boolean), public.workspace_chat_send_message(uuid, uuid, text, text, text),
  public.workspace_chat_set_mute(uuid, boolean), public.workspace_chat_group(uuid),
  public.workspace_chat_group_save(uuid, text, text, uuid[]) from public, anon;
grant execute on function public.workspace_chat_avatar_access(text), public.workspace_messenger_unread(),
  public.workspace_chat_thread(uuid, bigint, boolean), public.workspace_chat_send_message(uuid, uuid, text, text, text),
  public.workspace_chat_set_mute(uuid, boolean), public.workspace_chat_group(uuid),
  public.workspace_chat_group_save(uuid, text, text, uuid[]) to authenticated;

commit;
