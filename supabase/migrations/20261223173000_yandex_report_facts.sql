-- Nullable for earlier delivery imports. Never replace an existing publication.
alter table public.panda_ym_delivery_batches add column order_facts jsonb
 check(order_facts is null or (jsonb_typeof(order_facts)='array' and jsonb_array_length(order_facts)>0));
grant update(order_facts) on public.panda_ym_delivery_batches to service_role;

create function public.panda_ym_order_facts(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path='' as $$
 with snapshots as (
  select b.requested_at,b.report_ref,f.value as fact
  from public.panda_ym_delivery_batches b
  cross join lateral jsonb_array_elements(b.order_facts) f
  where b.date_to>=p_from and b.deliveries is not null
   and f.value->>'day' between p_from::text and p_to::text
 ), ranked as (
  select fact,dense_rank() over(partition by fact->>'id' order by requested_at desc,report_ref desc) as n
  from snapshots
 )
 select coalesce(jsonb_agg(fact),'[]'::jsonb) from ranked where n=1
$$;
revoke all on function public.panda_ym_order_facts(date,date) from public,anon,authenticated;
grant execute on function public.panda_ym_order_facts(date,date) to service_role;
