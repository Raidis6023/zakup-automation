create or replace function public.panda_ozon_register(p_from date,p_to date,p_account text)
returns jsonb language plpgsql stable security invoker set search_path=public as $$
declare result jsonb;
begin
 if p_from is null or p_to is null or p_from>p_to or p_to-p_from>365 or p_account is distinct from 'main'
 then raise exception 'Invalid finance scope'; end if;
 with current_days as materialized (
  select day,active_run_id,record_count,synced_at from public.ozon_finance_sync_days
  where account_key=p_account and day between p_from and p_to
 ), daily as (
  select d.day,d.active_run_id,d.synced_at,d.record_count,count(a.run_id) as actual,
   coalesce(sum(a.amount),0) as amount
  from current_days d left join public.ozon_finance_accruals a
   on a.account_key=p_account and a.day=d.day and a.run_id=d.active_run_id
  group by d.day,d.active_run_id,d.synced_at,d.record_count
 ), ledger as (
  select * from public.ozon_finance_report_v3(p_from,p_to,p_account)
 ), packing_candidates as (
  select distinct a.sku,a.unit_number
  from public.ozon_finance_accruals a join current_days d on a.day=d.day and a.run_id=d.active_run_id
  where a.account_key=p_account and a.accrued_category='POSTING' and a.sku is not null and a.unit_number is not null
   and lower(a.raw #>> '{posting,delivery_schema}')='fbs'
   and jsonb_typeof(a.raw #> '{posting,products,0,commission}')='object'
   and a.raw #>> '{posting,products,0,sku}'=a.sku
 ), first_packing as (
  -- A posting may reappear in a later settlement. Charge only on the
  -- earliest confirmed posting date, independent of the requested window.
  select a.sku,a.unit_number,min(a.day) first_day,
   max(greatest(0,coalesce(nullif(a.raw #>> '{posting,products,0,quantity}','')::integer,0))) qty
  from packing_candidates c join public.ozon_finance_accruals a using(sku,unit_number)
  join public.ozon_finance_sync_days d on d.account_key=a.account_key and d.day=a.day and d.active_run_id=a.run_id
  where a.account_key=p_account and a.accrued_category='POSTING'
   and lower(a.raw #>> '{posting,delivery_schema}')='fbs'
   and jsonb_typeof(a.raw #> '{posting,products,0,commission}')='object'
   and a.raw #>> '{posting,products,0,sku}'=a.sku
   and coalesce(nullif(a.raw #>> '{posting,products,0,quantity}','')::integer,0)>0
  group by a.sku,a.unit_number
 ), packing as (
  select sku,sum(qty) units,sum(qty)*20 amount from first_packing
  where first_day between p_from and p_to group by sku
 )
 select jsonb_build_object(
  'days',coalesce((select jsonb_agg(d order by day) from daily d),'[]'),
  'ledger',coalesce((select jsonb_agg(l) from ledger l),'[]'),
  'packing',coalesce((select jsonb_agg(f) from packing f),'[]'),
  'orders',coalesce((select jsonb_agg(o) from public.ozon_finance_order_totals(p_from,p_to) o),'[]'),
  'revenue',coalesce((select jsonb_agg(r) from public.ozon_finance_sales_revenue(p_from,p_to,p_account) r),'[]'),
  'mapping',coalesce((select jsonb_agg(jsonb_build_object('sku',m.sku,'offer_id',m.offer_id,'master_code',m.master_code))
   from public.ozon_finance_sku_map m where m.account_key=p_account),'[]'),
  'items',coalesce((select jsonb_agg(i) from public.ozon_finance_itemized_per_sku(p_from,p_to,p_account) i),'[]'),
  -- Link only unambiguous SKU observations to the very same product used
  -- by order_totals. Never match names or overwrite the historical SKU map.
  'sku_links',coalesce((select jsonb_agg(l) from (
    select sku.key as sku,min(p.offer_id) as offer_id,min(p.master_code) as master_code
    from public.ozon_sales_daily s join public.products p on p.id=s.product_id
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(s.raw_payload->'ozon_skus')='array'
       then s.raw_payload->'ozon_skus' else '[]'::jsonb end) sku(key)
    where sku.key ~ '^[1-9][0-9]+$'
    group by sku.key having count(distinct p.offer_id)=1 and count(distinct p.master_code)=1
      and bool_and(nullif(btrim(p.offer_id),'') is not null and nullif(btrim(p.master_code),'') is not null)
   ) l),'[]'),
  'campaign_days',coalesce((select jsonb_agg(q order by q.day,q.sku) from (
    select day,sku,sum(expense_rub) as expense from public.ozon_finance_ad_sku_daily
    where account_key=p_account and day between p_from and p_to group by day,sku
  ) q),'[]'),
  'campaigns',coalesce((select jsonb_agg(k) from public.ozon_finance_ad_by_sku(p_from,p_to,p_account) k),'[]')
 ) into result;
 return result;
end $$;
revoke all on function public.panda_ozon_register(date,date,text) from public,anon,authenticated;
grant execute on function public.panda_ozon_register(date,date,text) to service_role;

-- Manual reconciliation visits both archived reports and daily snapshots.
-- Page by order id even when the provider cannot confirm the first 50.
create or replace function public.panda_order_repair_page(p_from date,p_to date,p_after text)
returns table(id text,business text) language sql stable security invoker set search_path='' as $$
 with sources as (
  select d.order_id::text id,r.business_id::text business
  from public.yandex_finance_daily_orders d left join public.yandex_finance_reports r on r.id=d.source_report_id
  where d.snapshot_day between p_from and p_to and d.quantity>0
  union all
  select o.order_id::text,r.business_id::text
  from public.yandex_finance_order_quantities o join public.yandex_finance_reports r on r.id=o.report_id
  where o.order_date between p_from and p_to and o.quantity>0 and r.status='ready'
 ), candidates as (
  select s.* from sources s where s.id>p_after and s.id ~ '^[1-9][0-9]{0,15}$'
    and not exists (select 1 from public.yandex_finance_programs p where p.order_id=s.id)
  union all
  select * from public.ym_pending_cancellations(p_from,p_to,p_after)
 ), cabinet as (
  select case when count(distinct business_id)=1 then min(business_id::text) end as only_id
  from public.yandex_finance_reports where status='ready'
 )
 select c.id,case when count(distinct c.business)<=1 then coalesce(min(c.business),(select only_id from cabinet)) end
 from candidates c group by c.id order by c.id limit 51
$$;
revoke all on function public.panda_order_repair_page(date,date,text) from public,anon,authenticated;
grant execute on function public.panda_order_repair_page(date,date,text) to service_role;

-- No UPDATE/DELETE on source reports. Publish each checked import atomically.
create table public.panda_ym_delivery_batches (
 report_ref text primary key,
 date_from date not null, date_to date not null check (date_to>=date_from),
 requested_at timestamptz not null default now(),
 deliveries jsonb check(deliveries is null or (jsonb_typeof(deliveries)='array' and jsonb_array_length(deliveries)>0))
);
alter table public.panda_ym_delivery_batches enable row level security;
revoke all on public.panda_ym_delivery_batches from public,anon,authenticated;
grant select,insert,update(deliveries) on public.panda_ym_delivery_batches to service_role;

create or replace function public.panda_ym_delivery_slice(p_from date,p_to date)
returns jsonb language sql stable security invoker set search_path='' as $$
 with observations as (
   select b.requested_at as stamp,b.report_ref as source,v.payload
   from public.panda_ym_delivery_batches b
   cross join lateral jsonb_array_elements(b.deliveries) v(payload)
   where b.deliveries is not null
   union all
   select r.created_at,r.id::text,l.payload::jsonb
   from public.yandex_finance_reports r join public.yandex_finance_lines l on l.report_id=r.id
   where r.status='ready' and l.payload->>'source'='income'
    and lower(trim(l.payload->>'status'))='доставлен покупателю'
    and l.payload->>'deliveryDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    and l.payload->>'deliveredUnits' ~ '^[1-9][0-9]*$'
 ), latest as (
  select distinct on (payload->>'orderId',payload->>'article') payload
  from observations
  order by payload->>'orderId',payload->>'article',stamp desc,source desc
 )
 select coalesce(jsonb_agg(payload),'[]'::jsonb) from latest
 where payload->>'orderDate' between p_from::text and p_to::text
    or payload->>'deliveryDate' between p_from::text and p_to::text
$$;
revoke all on function public.panda_ym_delivery_slice(date,date) from public,anon,authenticated;
grant execute on function public.panda_ym_delivery_slice(date,date) to service_role;
