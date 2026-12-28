begin;
update storage.buckets set file_size_limit=104857600 where id='ved-documents';
update storage.buckets set file_size_limit=314572800 where id='workspace-messenger';
alter table public.ved_drive_nodes drop constraint if exists ved_drive_nodes_bytes_check;
alter table public.ved_drive_nodes add constraint ved_drive_nodes_bytes_check check(bytes between 1 and 104857600);

create table if not exists public.ved_upload_sessions(
 id uuid primary key, actor uuid not null, folder uuid, name text not null,
 bytes integer not null check(bytes between 1 and 104857600),
 expires_at timestamptz not null default now()+interval '2 hours'
);
alter table public.ved_upload_sessions enable row level security;
revoke all on public.ved_upload_sessions from public,anon,authenticated;
grant select,insert,update,delete on public.ved_upload_sessions to service_role;
create or replace function public.ved_finish_upload(p_user uuid,p_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare s public.ved_upload_sessions%rowtype;
begin
 select * into s from public.ved_upload_sessions where id=p_id and actor=p_user and expires_at>now() for update;
 if not found then
   if exists(select from public.ved_drive_nodes where id=p_id and created_by=p_user and deleted_at is null) then return; end if;
   raise exception 'missing_upload';
 end if;
 if not exists(select from storage.objects where bucket_id='ved-documents' and name=p_id::text
    and metadata->>'size'=s.bytes::text) then raise exception 'missing_or_incomplete_upload'; end if;
 perform public.ved_drive_change(p_user,'upload',s.id,s.folder,s.name,s.bytes);
 delete from public.ved_upload_sessions where id=p_id;
end $$;
revoke all on function public.ved_finish_upload(uuid,uuid) from public,anon,authenticated;
grant execute on function public.ved_finish_upload(uuid,uuid) to service_role;
commit;
