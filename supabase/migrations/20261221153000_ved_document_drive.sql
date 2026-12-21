begin;
-- VED originals are addressable only through the authenticated application.
insert into storage.buckets (id, name, public, file_size_limit)
values ('ved-documents', 'ved-documents', false, 10000000);

create table public.ved_drive_nodes (
  id uuid primary key,
  parent_id uuid references public.ved_drive_nodes(id),
  name text not null check (char_length(name) between 1 and 220
    and name = btrim(name) and name not in ('.','..')
    and name !~ '[[:cntrl:]/]' and position(chr(92) in name) = 0),
  bytes integer check (bytes between 1 and 10000000), -- null for a folder
  created_by uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz,
  check (id is distinct from parent_id)
);
create unique index ved_drive_live_names on public.ved_drive_nodes
  (coalesce(parent_id,'00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  where deleted_at is null;
create index ved_drive_parent on public.ved_drive_nodes(parent_id);
create table public.ved_drive_stars (
  user_id uuid not null,
  node_id uuid not null references public.ved_drive_nodes(id) on delete cascade,
  primary key(user_id,node_id)
);
create index ved_drive_stars_node on public.ved_drive_stars(node_id);
alter table public.ved_drive_nodes enable row level security;
alter table public.ved_drive_stars enable row level security;
revoke all on public.ved_drive_nodes, public.ved_drive_stars from public, anon, authenticated;
grant select,insert,update on public.ved_drive_nodes to service_role;
grant select,insert,delete on public.ved_drive_stars to service_role;

-- Reject direct client access even if another bucket has a permissive policy.
create policy ved_drive_server_only on storage.objects as restrictive for all to anon, authenticated
  using (bucket_id <> 'ved-documents') with check (bucket_id <> 'ved-documents');

-- A removed folder hides its subtree without overwriting earlier individual deletions.
create function public.ved_drive_active(p_id uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  with recursive chain as (
    select id,parent_id,deleted_at from public.ved_drive_nodes where id=p_id
    union all
    select n.id,n.parent_id,n.deleted_at from public.ved_drive_nodes n join chain c on c.parent_id=n.id
  )
  select coalesce(bool_and(deleted_at is null),false) from chain
$$;

-- One snapshot for paths, search and the destination picker, independent of the
-- PostgREST row limit. No storage keys or employee identifiers leave the API.
create function public.ved_drive_list(p_user uuid, p_edit boolean) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with recursive items as (
    select n.* from public.ved_drive_nodes n where n.parent_id is null
    union all
    select n.* from public.ved_drive_nodes n join items i on n.parent_id=i.id where i.deleted_at is null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'parent',i.parent_id,'name',i.name,'size',i.bytes,
    'updated',i.updated_at,'trashed',i.deleted_at is not null,'star',s.node_id is not null
  )), '[]'::jsonb)
  from items i left join public.ved_drive_stars s on s.node_id=i.id and s.user_id=p_user
  where i.deleted_at is null or p_edit
$$;

-- Serialize short metadata operations only. A move and its inverse must not
-- both pass the ancestor test on concurrent connections.
create function public.ved_drive_change(
  p_user uuid, p_op text, p_id uuid, p_parent uuid default null,
  p_name text default null, p_bytes integer default null, p_version timestamptz default null
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  item public.ved_drive_nodes%rowtype;
  cursor_id uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(870121, 2112);
  if p_op not in ('folder','upload') then
    select * into item from public.ved_drive_nodes where id=p_id;
    if not found then raise exception 'missing_item'; end if;
    if p_op='restore' then
      if item.deleted_at is null then raise exception 'stale_item'; end if;
      p_parent := item.parent_id;
    elsif not public.ved_drive_active(p_id) then raise exception 'missing_item';
    end if;
    if p_op not in ('star','unstar') and item.updated_at is distinct from p_version then
      raise exception 'stale_item';
    end if;
  end if;

  if p_op in ('folder','upload','move','restore') then
    cursor_id := p_parent;
    while cursor_id is not null loop
      if cursor_id=p_id then raise exception 'folder_cycle'; end if;
      select parent_id into cursor_id from public.ved_drive_nodes
        where id=cursor_id and bytes is null and deleted_at is null;
      if not found then raise exception 'missing_folder'; end if;
    end loop;
  end if;

  case p_op
    when 'folder','upload' then
      if (p_op='folder') <> (p_bytes is null) then raise exception 'invalid_size'; end if;
      insert into public.ved_drive_nodes(id,parent_id,name,bytes,created_by)
        values (p_id,p_parent,p_name,p_bytes,p_user);
    when 'star' then
      insert into public.ved_drive_stars(user_id,node_id) values(p_user,p_id) on conflict do nothing;
    when 'unstar' then
      delete from public.ved_drive_stars where user_id=p_user and node_id=p_id;
    when 'rename' then
      if item.bytes is not null and lower(substring(item.name from '\.[^.]+$')) is distinct from
        lower(substring(p_name from '\.[^.]+$')) then raise exception 'extension_changed'; end if;
      update public.ved_drive_nodes set name=p_name,updated_at=clock_timestamp() where id=p_id;
    when 'move' then
      update public.ved_drive_nodes set parent_id=p_parent,updated_at=clock_timestamp() where id=p_id;
    when 'trash' then
      update public.ved_drive_nodes set deleted_at=now(), updated_at=clock_timestamp() where id=p_id;
    when 'restore' then
      update public.ved_drive_nodes set deleted_at=null, updated_at=clock_timestamp() where id=p_id;
    else raise exception 'invalid_action';
  end case;
end $$;

revoke execute on function public.ved_drive_active(uuid), public.ved_drive_list(uuid,boolean),
  public.ved_drive_change(uuid,text,uuid,uuid,text,integer,timestamptz) from public,anon,authenticated;
grant execute on function public.ved_drive_active(uuid), public.ved_drive_list(uuid,boolean),
  public.ved_drive_change(uuid,text,uuid,uuid,text,integer,timestamptz) to service_role;
notify pgrst, 'reload schema';
commit;
