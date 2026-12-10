begin;

-- Count dates with saved rows or a successful sync that explicitly covered the
-- date, including zero-sales days. Excel is scoped independently from live data.
create function public.get_marketplace_sales_history_days()
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  with automatic_days (marketplace, day) as (
    select distinct 'ozon', sale_date::date from public.ozon_sales_daily
    union all
    select 'ozon', r.date_from::date + d.offset_day
    from public.ozon_sales_sync_runs r
    cross join lateral pg_catalog.generate_series(0, r.completed_days - 1) d(offset_day)
    where r.status = 'success' and r.completed_days = r.date_to::date - r.date_from::date + 1
    union all
    select distinct 'yandex_market', sale_date::date from public.yandex_sales_daily
    union all
    select 'yandex_market', r.date_from::date + d.offset_day
    from public.yandex_sales_sync_runs r
    cross join lateral pg_catalog.generate_series(0, r.date_to::date - r.date_from::date) d(offset_day)
    where r.status = 'success' and r.unmatched_order_items = 0 and r.unmatched_return_items = 0
    union all
    select distinct 'wildberries', sale_date::date from public.wb_sales
    union all
    select distinct 'wildberries', sale_day from public.wb_sales_event_history
    union all
    select 'wildberries', sale_day from public.china_wb_operational_days
    union all
    select 'wildberries', sale_day from public.china_wb_feed_days
  ),
  excel_days (marketplace, day) as (
    select distinct marketplace, sale_day from public.marketplace_sales_excel_daily
    union all
    select distinct 'wildberries', sale_day from public.wb_sales_excel_daily
  ),
  coverage as (
    select marketplace, day, pg_catalog.bool_or(automatic) as automatic, pg_catalog.bool_or(excel) as excel
    from (
      select marketplace, day, true as automatic, false as excel from automatic_days
      union all
      select marketplace, day, false, true from excel_days
    ) sources
    where day < (pg_catalog.now() at time zone 'Asia/Krasnoyarsk')::date
    group by marketplace, day
  )
  select pg_catalog.jsonb_build_object(
    'from', min(day),
    'through', (pg_catalog.now() at time zone 'Asia/Krasnoyarsk')::date - 1,
    'days', coalesce(
      pg_catalog.jsonb_agg(pg_catalog.to_jsonb(coverage) order by marketplace, day),
      '[]'::jsonb
    )
  )
  from coverage;
$$;

revoke all on function public.get_marketplace_sales_history_days() from public, anon, authenticated;
grant execute on function public.get_marketplace_sales_history_days() to service_role;

commit;
