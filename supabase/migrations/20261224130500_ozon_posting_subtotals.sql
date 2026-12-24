-- Explicit ITEM accrual fee rows are authoritative at the SKU level.
-- Older reports grouped multi-SKU ITEM accruals as unallocated. Only split
-- those whose nested sum reconciles EXACTLY to the parent amount.
create or replace function public.ozon_finance_report_v3(
  p_from date,p_to date,p_account_key text default 'main'
)
returns table(sku text,type_id text,accrued_category text,amount numeric,item_count bigint)
language sql stable security invoker set search_path=public as $$
with source as (
 select a.run_id,a.row_index,a.raw,a.sku,
   a.type_id,a.accrued_category,a.amount
 from public.ozon_finance_accruals a
 join public.ozon_finance_sync_days d
   on d.day=a.day and d.account_key=a.account_key
  and d.active_run_id=a.run_id
 where a.account_key=p_account_key and a.day between p_from and p_to
),
-- Split a POSTING only if all SKU subtotals reproduce its signed Seller amount.
posting_source as (
 select s.run_id,s.row_index,s.amount parent,s.type_id,s.accrued_category,p->>'sku' sku,
   nullif(p#>>'{commission,sale_amount,amount}','')::numeric sale,
   nullif(p#>>'{commission,sale_price,amount}','')::numeric price,
   nullif(p#>>'{commission,sale_commission,amount}','')::numeric final_fee,
   coalesce(nullif(p#>>'{commission,commission,amount}','')::numeric,0) fee,
   coalesce(nullif(p#>>'{commission,bonus,amount}','')::numeric,0)
   +coalesce(nullif(p#>>'{commission,coinvestment,amount}','')::numeric,0) credits,
   nullif(p#>>'{delivery,total_accrued,amount}','')::numeric delivery_total,
   coalesce(d.fee,0) services,
   d.invalid or coalesce(p->>'sku','') !~ '^[1-9][0-9]*$' as bad
 from source s
 cross join lateral jsonb_array_elements(case when jsonb_typeof(s.raw#>'{posting,products}')='array'
   then s.raw#>'{posting,products}' else '[]'::jsonb end) p
 cross join lateral (
   select sum(nullif(f#>>'{accrued,amount}','')::numeric) fee,
     count(*) filter(where nullif(f#>>'{accrued,amount}','') is null)>0 invalid
   from jsonb_array_elements(case when jsonb_typeof(p#>'{delivery,services}')='array'
     then p#>'{delivery,services}' else '[]'::jsonb end) f
 ) d
 where s.sku is null and s.accrued_category='POSTING'
),
-- Apply the same representation to every line of a posting. Never add
-- a subtotal to its own components or distribute a residual by weight.
posting_lines as (
 select s.run_id,s.row_index,s.parent,s.type_id,s.accrued_category,s.sku,
   v.kind,d.kind delivery,v.net+d.amount amount,s.bad
 from posting_source s
 cross join lateral (values
   (1,coalesce(s.sale,0)+s.fee+s.credits),
   (2,s.price+s.final_fee+s.credits),
   (3,s.sale+s.final_fee+s.credits),
   (4,s.price+s.fee+s.credits),
   (5,s.sale+s.fee),
   (6,s.sale+s.final_fee)
 ) v(kind,net)
 cross join lateral (values (1,s.services),(2,s.delivery_total)) d(kind,amount)
),
matched as (
 select run_id,row_index,kind,delivery,
   jsonb_agg(jsonb_build_array(sku,amount) order by sku,amount) breakdown
 from posting_lines group by run_id,row_index,kind,delivery
 having not bool_or(bad) and count(amount)=count(*) and bool_and(amount=round(amount,2))
   and sum(amount)=max(parent) and count(distinct sku)>1
),
confirmed as (
 select run_id,row_index,min(kind*10+delivery) choice
 from matched group by run_id,row_index having count(distinct breakdown)=1
),
rawfees as (
 select s.run_id,s.row_index,s.amount as parent_amount,
   item->>'sku' as sku,
   fee->>'type_id' as fee_type,
   fee#>>'{accrued,amount}' as fee_money
 from source s
 cross join lateral jsonb_array_elements(
   case when jsonb_typeof(s.raw#>'{item_fees,fees}')='array'
   then s.raw#>'{item_fees,fees}' else '[]'::jsonb end
 ) item
 cross join lateral jsonb_array_elements(
   case when jsonb_typeof(item->'fees')='array'
   then item->'fees' else '[]'::jsonb end
 ) fee
 where s.accrued_category='ITEM' and s.sku is null
),
itemchecks as (
 select run_id,row_index,
 count(*) as fee_count,
 count(*) filter(where sku !~ '^[0-9]{1,30}$'
    or fee_type !~ '^[0-9]+$'
    or fee_money !~ '^-?[0-9]+(\.[0-9]{1,2})?$') as invalid_count,
 sum(case when fee_money ~ '^-?[0-9]+(\.[0-9]{1,2})?$'
   then fee_money::numeric else 0 end)::numeric as split_sum,
 max(parent_amount) as parent_amount
 from rawfees
 group by run_id,row_index
),
eligible as (
 select run_id,row_index from itemchecks
 where invalid_count=0 and fee_count>0 and split_sum=parent_amount
),
parts as (
 select r.sku,r.fee_type as type_id,
   'ITEM'::text as accrued_category,r.fee_money::numeric as amount
 from rawfees r
 join eligible e using(run_id,row_index)
),
unchanged as (
 select s.sku,coalesce(s.type_id,
   s.raw#>>'{non_item_fee,type_id}',
   s.raw#>>'{container_fees,fees,0,type_id}') as type_id,
   s.accrued_category,s.amount
 from source s
 left join eligible e using(run_id,row_index)
 left join confirmed c on c.run_id=s.run_id and c.row_index=s.row_index
 where e.run_id is null and c.run_id is null
),
allentries as (
 select * from parts union all select * from unchanged
 union all select p.sku,p.type_id,p.accrued_category,p.amount from posting_lines p
 join confirmed using(run_id,row_index) where p.kind*10+p.delivery=choice
)
select x.sku,x.type_id,x.accrued_category,
  sum(x.amount)::numeric as amount,count(*)::bigint as item_count
from allentries x
group by x.sku,x.type_id,x.accrued_category
$$;
revoke all on function public.ozon_finance_report_v3(date,date,text) from public,anon,authenticated;
grant execute on function public.ozon_finance_report_v3(date,date,text) to service_role;
