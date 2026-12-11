-- Prefer verified realization by day. Otherwise use the published accrual run:
-- positive sale amounts add product units and negative amounts subtract returns.
create function public.sku_list_ozon_buyouts(p_from date, p_to date, p_account text default 'main')
returns jsonb language sql stable security invoker set search_path = ''
as $$
with verified_days as materialized (
  select day, source from public.ozon_finance_buyout_coverage
  where account_key = p_account and day between p_from and p_to
),
finance_days as materialized (
  select d.day, d.active_run_id from public.ozon_finance_sync_days d
  where d.account_key = p_account and d.day between p_from and p_to
    and not exists (select 1 from verified_days v where v.day = d.day)
),
accrual_products as (
  select d.day, nullif(btrim(p->>'sku'), '') as sku, p->>'quantity' as quantity,
    coalesce(nullif(p#>>'{commission,sale_amount,amount}', ''),
      nullif(p#>>'{commission,sale_price,amount}', ''),
      nullif(p#>>'{commission,seller_price,amount}', '')) as amount
  from finance_days d
  join public.ozon_finance_accruals a
    on a.account_key = p_account and a.day = d.day and a.run_id = d.active_run_id
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(a.raw#>'{posting,products}') = 'array'
      then a.raw#>'{posting,products}' else '[]'::jsonb end
  ) p
  where a.accrued_category = 'POSTING'
),
movements as materialized (
  select day, sku,
    case when quantity ~ '^-?[0-9]{1,10}$' and quantity::bigint <> 0
      then sign(amount::numeric)::bigint * abs(quantity::bigint) end as units
  from accrual_products
  where case when amount ~ '^-?[0-9]+([.][0-9]+)?$' then amount::numeric <> 0 else false end
),
complete_finance_days as (
  select d.day from finance_days d
  where not exists (
    select 1 from movements m where m.day = d.day and (m.sku is null or m.sku = '0' or m.units is null)
  )
),
daily_units as (
  select b.sku, b.buyout_units::bigint - b.return_units as units
  from public.ozon_finance_buyouts_daily b
  join verified_days v on v.day = b.sale_date and v.source = b.source
  where b.account_key = p_account and b.sale_date between p_from and p_to
  union all
  select m.sku, m.units from movements m join complete_finance_days d using (day)
),
totals as (
  select m.offer_id as item, sum(d.units) as purchases
  from daily_units d
  join public.ozon_finance_sku_map m on m.account_key = p_account and m.sku = d.sku
  where m.offer_id is not null
  group by m.offer_id
)
select jsonb_build_object(
  'covered', (select count(*) from verified_days) + (select count(*) from complete_finance_days),
  'rows', coalesce((select jsonb_agg(to_jsonb(totals)) from totals), '[]'::jsonb)
);
$$;
revoke all on function public.sku_list_ozon_buyouts(date,date,text) from public, anon, authenticated;
grant execute on function public.sku_list_ozon_buyouts(date,date,text) to service_role;
