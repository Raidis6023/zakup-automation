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
posting_lines as (
 select s.run_id,s.row_index,s.amount parent,s.type_id,s.accrued_category,p->>'sku' sku,
   coalesce(nullif(p#>>'{commission,sale_amount,amount}','')::numeric,0)
   +coalesce(nullif(p#>>'{commission,bonus,amount}','')::numeric,0)
   +coalesce(nullif(p#>>'{commission,coinvestment,amount}','')::numeric,0)
   +coalesce(nullif(p#>>'{commission,commission,amount}','')::numeric,0)
   +coalesce(d.fee,0) as amount,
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
confirmed as (
 select run_id,row_index from posting_lines group by run_id,row_index
 having not bool_or(bad) and bool_and(amount=round(amount,2)) and sum(amount)=max(parent)
   and count(distinct sku)>1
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
 join confirmed using(run_id,row_index)
)
select x.sku,x.type_id,x.accrued_category,
  sum(x.amount)::numeric as amount,count(*)::bigint as item_count
from allentries x
group by x.sku,x.type_id,x.accrued_category
$$;
revoke all on function public.ozon_finance_report_v3(date,date,text) from public,anon,authenticated;
grant execute on function public.ozon_finance_report_v3(date,date,text) to service_role;


create index if not exists ozon_realized_posting_lookup on public.ozon_finance_accruals(account_key,unit_number,day)
 where accrued_category='POSTING';

-- The financial register and its quantity basis must see the same published runs.
-- Never add a second source of revenue or add a return to an earlier period.
create or replace function public.panda_ozon_realized_register(p_from date,p_to date,p_account text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
 result := public.panda_ozon_register(p_from,p_to,p_account);
 with current_days as materialized (
   select d.day,d.active_run_id,v.source from public.ozon_finance_sync_days d
   left join public.ozon_finance_buyout_coverage v on v.account_key=d.account_key and v.day=d.day
   where d.account_key=p_account and d.day between p_from and p_to
 ), raw_units as materialized (
   select d.day,a.unit_number,nullif(trim(p->>'sku'),'') sku,p->>'quantity' qty,
     coalesce(nullif(p#>>'{commission,sale_amount,amount}',''),
       nullif(p#>>'{commission,sale_price,amount}',''),
       nullif(p#>>'{commission,seller_price,amount}','')) amount
   from current_days d join public.ozon_finance_accruals a
    on a.account_key=p_account and a.day=d.day and a.run_id=d.active_run_id
   cross join lateral jsonb_array_elements(case when jsonb_typeof(a.raw#>'{posting,products}')='array'
     then a.raw#>'{posting,products}' else '[]'::jsonb end) p
   where a.accrued_category='POSTING' and d.source is null
 ), movements as materialized (
   select day,unit_number,sku,case when qty ~ '^-?[0-9]{1,10}$' and amount ~ '^-?[0-9]+([.][0-9]+)?$'
     then nullif(abs(qty::bigint),0)*sign(amount::numeric)::bigint end units
   from raw_units where amount is not null and amount !~ '^-?0+([.]0+)?$'
 ), refund_keys as (
   select distinct unit_number,sku from movements where units<0 and nullif(unit_number,'') is not null
 ), originals as (
   select k.unit_number,k.sku,min(a.day) first_sale
   from refund_keys k join public.ozon_finance_accruals a on a.unit_number=k.unit_number
    and a.account_key=p_account and a.day<=p_to and a.accrued_category='POSTING'
   join public.ozon_finance_sync_days d on d.account_key=a.account_key and d.day=a.day and d.active_run_id=a.run_id
   cross join lateral jsonb_array_elements(case when jsonb_typeof(a.raw#>'{posting,products}')='array'
     then a.raw#>'{posting,products}' else '[]'::jsonb end) p
   where p->>'sku'=k.sku and coalesce(nullif(p#>>'{commission,sale_amount,amount}',''),
      nullif(p#>>'{commission,sale_price,amount}',''),nullif(p#>>'{commission,seller_price,amount}',''))::numeric>0
   group by k.unit_number,k.sku having count(distinct a.day)=1
 ), basis as (
   select m.day,m.sku,case when m.units>0 then m.day when o.first_sale<=m.day then o.first_sale end rate_day,
      greatest(m.units,0) sold,greatest(-m.units,0) returned
   from movements m left join originals o using(unit_number,sku)
   union all
   select d.day,b.sku,d.day,b.buyout_units,0 from current_days d join public.ozon_finance_buyouts_daily b
     on b.account_key=p_account and b.sale_date=d.day and b.source=d.source where b.buyout_units>0
   union all
   select d.day,b.sku,null::date,0,b.return_units from current_days d join public.ozon_finance_buyouts_daily b
     on b.account_key=p_account and b.sale_date=d.day and b.source=d.source where b.return_units>0
 ), grouped as (
   select sku,rate_day,sum(sold) sold,sum(returned) returned from basis group by sku,rate_day
 )
 select result || jsonb_build_object(
  'movements',coalesce((select jsonb_agg(g) from grouped g),'[]'),
  'invalid_days',coalesce((select jsonb_agg(distinct day) from movements where units is null or sku is null or sku='0'),'[]')
 ) into result;
 return result;
end $$;
revoke all on function public.panda_ozon_realized_register(date,date,text) from public,anon,authenticated;
grant execute on function public.panda_ozon_realized_register(date,date,text) to service_role;

-- A late-fee repair must retain the complete prior multiset, including repeated
-- equal amounts. Keep the previous published version available for reconciliation.
create or replace function public.ozon_validate_late_refresh() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if old.account_key='main' and old.day in (date '2026-12-22',date '2026-12-23')
    and old.active_run_id is distinct from new.active_run_id then
   if exists(
    select unit_number,sku,type_id,accrued_category,amount from public.ozon_finance_accruals
     where account_key=old.account_key and day=old.day and run_id=old.active_run_id
    except all
    select unit_number,sku,type_id,accrued_category,amount from public.ozon_finance_accruals
     where account_key=new.account_key and day=new.day and run_id=new.active_run_id
   ) then raise exception 'Ozon: refresh omits existing operations, prior run retained'; end if;
 end if;
 return new;
end $$;
revoke all on function public.ozon_validate_late_refresh() from public,anon,authenticated;
create or replace trigger ozon_validate_late_refresh before update of active_run_id
 on public.ozon_finance_sync_days for each row execute function public.ozon_validate_late_refresh();

-- Re-read late charges for the audited close. Keep the old active run visible
-- until the paged worker has completed and validated its replacement.
update public.ozon_finance_page_jobs j set
 run_id=gen_random_uuid(),status='running',last_id='',pages_completed=0,rows_saved=0,
 lease_token=null,lease_until=null,last_error=null,started_at=now(),completed_at=null,updated_at=now()
where j.account_key='main' and j.day in (date '2026-12-22',date '2026-12-23')
 and j.status='complete' and exists(
   select 1 from public.ozon_finance_sync_days d where d.account_key=j.account_key
   and d.day=j.day and d.active_run_id=j.run_id
 ) and not exists(
   select 1 from public.ozon_finance_accruals a where a.run_id=j.run_id and a.day=j.day and a.type_id='41'
 );
