begin;

-- Read only established ENOT assignments. Old marketplace_listings may still
-- have the previous seller article. Never join two offers on the ENOT alone.
create or replace function public.proc_fby_keys()
returns table(offer text,enot text) language sql stable set search_path='' as $$
 with known as (
   select btrim(offer_id) offer,nullif(btrim(master_code),'') code,
     is_active is false blocked from public.yandex_products
   union all
   select btrim(item),nullif(btrim(master_code),''),hidden from public.enot_finance_links where market='ym'
   union all
   select btrim(external_id),nullif(btrim(master_code),''),
     (is_active and china_procurement_enabled) is not true from public.marketplace_listings
     where account_key='main' and lower(marketplace)='yandex_market'
 )
 select offer,min(code) from known where offer<>''
 group by offer having not bool_or(blocked) and count(distinct code)=1
$$;

-- Use the same publication date, model precedence and unit quantities as
-- WB Finance. No rows means incomplete window. A complete window with zero
-- FBW transactions still returns a marker, so it cannot revive old sales.
create or replace function public.proc_fbw_window(p_start date,p_end date)
returns table(day date,item text,units integer,refunds integer)
language sql stable set search_path='' as $$
 with days as (
   select snapshot_day,source_run_day,line_count from public.wb_finance_daily_snapshots
   where snapshot_day between p_start and p_end
 ), lines as materialized (
   select l.snapshot_day,l.payload from public.wb_finance_daily_lines l
   join days using(snapshot_day,source_run_day)
 ), complete as (
   select true ok from days d
   left join (select snapshot_day,count(*) n from lines group by 1) l using(snapshot_day)
   having p_end-p_start=27 and count(*)=28 and bool_and(d.line_count>0 and d.line_count=coalesce(l.n,0))
 ), transactions as (
   select snapshot_day,payload->>'nmId' item,lower(payload->>'docTypeName') op,
     case when payload->>'quantity' ~ '^[0-9]+([.]0+)?$' then (payload->>'quantity')::numeric::int else 0 end qty
   from lines l
   where lower(payload->>'docTypeName') in ('продажа','возврат')
     and lower(coalesce(payload->>'sellerOperName',payload->>'docTypeName'))=lower(payload->>'docTypeName')
     and payload->>'nmId' ~ '^[1-9][0-9]*$'
     and case
       when lower(payload->>'officeName')='склад wb' then true
       when lower(payload->>'officeName') like '%склад поставщика%' or lower(payload->>'officeName') like '%склад продавца%' then false
       else exists (select from public.wb_orders o where o.srid=l.payload->>'srid'
         and o.order_date >= (p_start-45)::timestamp at time zone 'UTC'
         and o.order_date < (p_end+1)::timestamp at time zone 'UTC'
         and o.warehouse_type='Склад WB') end
 )
 select t.snapshot_day,t.item,sum(case when op='продажа' then qty else -qty end)::int,
   sum(case when op='возврат' then qty else 0 end)::int
 from complete left join transactions t on true group by 1,2
$$;
revoke all on function public.proc_fby_keys(), public.proc_fbw_window(date,date) from public,anon,authenticated;
grant execute on function public.proc_fby_keys(), public.proc_fbw_window(date,date) to service_role;

-- The confirmed calculation includes installation-specific patches. Retain
-- its logistics, VED, horizon and source readiness checks. Fail closed if a
-- query changed instead of replacing its entire definition from an old dump.
do $patch$
declare
  fn regprocedure;
  src text;
  old_sales text := $s$JOIN eligible_listings e
          ON e.marketplace = 'yandex_market'
         AND e.external_id = btrim(y.shop_sku)
         AND e.master_code = btrim(y.master_code)$s$;
  old_stock text := replace(replace(old_sales,'y.shop_sku','s.offer_id'),'y.master_code','s.master_code');
  new_sales text := $s$JOIN public.proc_fby_keys() e(offer,master_code)
          ON e.offer=btrim(y.shop_sku)
         AND (nullif(btrim(y.master_code),'') IS NULL OR e.master_code=btrim(y.master_code))$s$;
  old_week text := $s$JOIN listings l ON l.marketplace='yandex_market'
    AND l.external_id=btrim(s.shop_sku) AND l.enot=btrim(s.master_code)$s$;
begin
  src:=replace(pg_get_functiondef('public.run_china_calculation_v9_preview()'::regprocedure),chr(13),'');
  if strpos(src,'proc_fbw_window(')=0 then
    if strpos(src,old_sales)=0 or strpos(src,old_stock)=0 or strpos(src,'    wb_sales AS (')=0
       or strpos(src,'    wb_cancelled AS (')=0 then raise exception 'Unexpected China calculation'; end if;
    src:=replace(src,old_sales,new_sales);
    src:=replace(src,old_stock,replace(replace(new_sales,'y.shop_sku','s.offer_id'),'y.master_code','s.master_code'));
    src:=replace(src,'    wb_sales AS (','    previous_wb_sales AS (');
    src:=replace(src,'    wb_cancelled AS (',$wb$    published_fbw AS MATERIALIZED (
      SELECT * FROM public.proc_fbw_window(v_date_from,v_date_to)
    ),
    wb_sales AS (
      SELECT e.master_code,greatest(sum(f.units),0)::integer sales_quantity,sum(f.refunds)::integer returns_quantity
      FROM published_fbw f JOIN eligible_listings e ON e.marketplace='wildberries' AND e.external_id=f.item
      GROUP BY e.master_code
      UNION ALL
      SELECT * FROM previous_wb_sales WHERE NOT EXISTS (SELECT FROM published_fbw)
    ),
    wb_cancelled AS ($wb$);
    execute src;
  end if;

  foreach fn in array array['public.get_china_transport_plan_inputs(uuid)'::regprocedure,
                            'public.proc_available_plan_inputs(uuid)'::regprocedure] loop
    src:=replace(pg_get_functiondef(fn),chr(13),'');
    if strpos(src,'proc_fbw_window(')>0 then continue; end if;
    if strpos(src,old_week)=0 or strpos(src,chr(10)||'sales AS (')=0 or strpos(src,'weekly_by_source AS (')=0
      or strpos(src,chr(10)||'weekly AS (')=0 then raise exception 'Unexpected plan inputs %',fn; end if;
    src:=replace(src,old_week,$fby$JOIN public.proc_fby_keys() l ON l.offer=btrim(s.shop_sku)
    AND (nullif(btrim(s.master_code),'') IS NULL OR l.enot=btrim(s.master_code))$fby$);
    if fn='public.proc_available_plan_inputs(uuid)'::regprocedure then
      if strpos(src,'from public.yandex_stock_snapshots y join listings l')=0 or
         strpos(src,'on l.marketplace=''yandex_market'' and y.offer_id=l.external_id')=0 then raise exception 'Unexpected FBY stock'; end if;
      src:=replace(src,'from public.yandex_stock_snapshots y join listings l','from public.yandex_stock_snapshots y join public.proc_fby_keys() l');
      src:=replace(src,'on l.marketplace=''yandex_market'' and y.offer_id=l.external_id',
        $fby$on l.offer=btrim(y.offer_id) and (nullif(btrim(y.master_code),'') is null or l.enot=btrim(y.master_code))
 and y.warehouse_id in (147,172,300,301,302,304,305,308,313,314)$fby$);
    end if;
    src:=replace(src,chr(10)||'sales AS (',chr(10)||'previous_sales AS (');
    src:=replace(src,'weekly_by_source AS (',$wb$published_fbw AS MATERIALIZED (
  SELECT f.* FROM active_run r CROSS JOIN LATERAL public.proc_fbw_window(r.from_day,r.to_day) f
),
sales AS (
  SELECT * FROM previous_sales WHERE source<>'wildberries' OR NOT EXISTS (SELECT FROM published_fbw)
  UNION ALL
  SELECT l.enot,f.day,f.units,'wildberries' FROM published_fbw f JOIN listings l
    ON l.marketplace='wildberries' AND l.external_id=f.item
),
raw_weeks AS ($wb$);
    -- A net negative week must reduce the 28-day total. Offset the deficit
    -- against earlier positive quantities first, keeping planner inputs >=0.
    src:=replace(src,chr(10)||'weekly AS (',$wb$
weekly_by_source AS (
  SELECT enot,week,source,case when source='wildberries' then
    greatest(0, least(greatest(units,0),sum(units) over (partition by enot,source)
      - coalesce(sum(greatest(units,0)) over (partition by enot,source order by week desc
         rows between unbounded preceding and 1 preceding),0))) else units end units
  FROM raw_weeks
),
weekly AS ($wb$);
    if strpos(src,'covered AS (')>0 then
      src:=replace(src,'covered AS ('||chr(10)||'  SELECT NOT EXISTS (',
        'covered AS ( SELECT EXISTS(SELECT FROM published_fbw) OR NOT EXISTS (');
    end if;
    execute src;
  end loop;
end $patch$;

drop trigger if exists proc_refresh on public.wb_finance_daily_snapshots;
create trigger proc_refresh after insert or update or delete or truncate on public.wb_finance_daily_snapshots
for each statement execute function public.proc_mark_dirty();
insert into public.proc_refresh_queue default values on conflict do nothing;
commit;
