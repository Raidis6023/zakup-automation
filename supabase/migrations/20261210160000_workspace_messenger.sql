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

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('workspace-messenger', 'workspace-messenger', false, 26214400, array['application/octet-stream']);

commit;
