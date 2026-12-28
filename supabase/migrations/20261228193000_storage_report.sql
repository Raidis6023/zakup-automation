begin;
-- Deliberately omit keys, names, private recipients and download URLs.
create or replace function public.panda_storage_usage()
returns jsonb language sql stable security invoker set search_path='' as $$
with recursive trash as (
 select id from public.ved_drive_nodes where deleted_at is not null
 union select d.id from public.ved_drive_nodes d join trash t on d.parent_id=t.id
), files as materialized (
 select o.bucket_id,o.created_at,
 case when o.metadata->>'size' ~ '^[0-9]+$' then (o.metadata->>'size')::bigint end bytes,
 t.id is not null trashed
 from storage.objects o left join trash t on o.bucket_id='ved-documents' and o.name=t.id::text
 where o.bucket_id in ('ved-documents','workspace-messenger','panda-task-files')
), stats as (
 select b.id,b.file_size_limit as max_size,count(f.bucket_id) as objects,
 count(f.bucket_id)-count(f.bytes) unknown_size,coalesce(sum(f.bytes),0) as bytes,
 coalesce(sum(f.bytes) filter(where f.trashed),0) as trash_size,
 coalesce(sum(f.bytes) filter(where f.created_at>=now()-interval '7 days'),0) as recent
 from storage.buckets b left join files f on f.bucket_id=b.id
 where b.id in ('ved-documents','workspace-messenger','panda-task-files')
 group by b.id,b.file_size_limit
)
select jsonb_build_object('stats',(select jsonb_agg(to_jsonb(s) order by s.id) from stats s),
 'largest',coalesce((select jsonb_agg(to_jsonb(f)) from
    (select bucket_id,bytes,trashed from files where bytes is not null order by bytes desc limit 10) f),'[]'::jsonb));
$$;
revoke all on function public.panda_storage_usage() from public,anon,authenticated;
grant execute on function public.panda_storage_usage() to service_role;
commit;
