begin;
-- Only individual files already in the trash may enter this state. A failed
-- storage request can be retried, never restored as a broken document.
alter table public.ved_drive_nodes add column purging boolean not null default false,
  add constraint ved_drive_purge_trashed_file check (not purging or (deleted_at is not null and bytes is not null));
grant delete on public.ved_drive_nodes to service_role;

create or replace function public.ved_drive_list(p_user uuid, p_edit boolean) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with recursive items as (
    select n.* from public.ved_drive_nodes n where n.parent_id is null
    union all
    select n.* from public.ved_drive_nodes n join items i on n.parent_id=i.id where i.deleted_at is null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'parent',i.parent_id,'name',i.name,'size',i.bytes,
    'updated',i.updated_at,'trashed',i.deleted_at is not null,'star',s.node_id is not null,
    'purging',i.purging
  )), '[]'::jsonb)
  from items i left join public.ved_drive_stars s on s.node_id=i.id and s.user_id=p_user
  where i.deleted_at is null or p_edit
$$;

-- Same lock as ved_drive_change. Keep the version stable so a retry after
-- a lost response can safely finish the same, already confirmed deletion.
create function public.ved_drive_purge(p_id uuid, p_version timestamptz, p_finish boolean)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  item public.ved_drive_nodes%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(870121, 2112);
  select * into item from public.ved_drive_nodes where id=p_id for update;
  if not found or item.bytes is null then raise exception 'missing_item'; end if;
  if item.deleted_at is null or item.updated_at is distinct from p_version then
    raise exception 'stale_item';
  end if;
  if p_finish then
    if not item.purging or exists (
      select 1 from storage.objects where bucket_id='ved-documents' and name=p_id::text
    ) then raise exception 'purge_pending'; end if;
    delete from public.ved_drive_nodes where id=p_id;
  else
    if item.parent_id is not null and not public.ved_drive_active(item.parent_id) then
      raise exception 'missing_folder';
    end if;
    update public.ved_drive_nodes set purging=true where id=p_id;
  end if;
end $$;
revoke execute on function public.ved_drive_purge(uuid,timestamptz,boolean) from public,anon,authenticated;
grant execute on function public.ved_drive_purge(uuid,timestamptz,boolean) to service_role;
notify pgrst, 'reload schema';
commit;
