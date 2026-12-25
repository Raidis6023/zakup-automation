begin;
create table public.proc_refresh_queue (tx bigint primary key default txid_current(), queued_at timestamptz default now());
create table public.proc_packaging_history (
 id bigint generated always as identity primary key, product_id uuid not null, actor uuid not null, author text not null,
 changed_at timestamptz default now(), previous jsonb not null, current_values jsonb not null);
create index on public.proc_packaging_history(product_id,changed_at desc);
create table public.ved_price_trials (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null references auth.users(id) on delete cascade,
 product_key text not null, version_id uuid not null, name text not null check(length(name) between 1 and 80),
 price numeric not null check(price>0), created_at timestamptz not null default now());
create index on public.ved_price_trials(owner_id,product_key,created_at desc);
alter table public.proc_refresh_queue enable row level security;
alter table public.proc_packaging_history enable row level security;
alter table public.ved_price_trials enable row level security;
revoke all on public.proc_refresh_queue,public.proc_packaging_history,public.ved_price_trials from public,anon,authenticated;
grant select,insert,delete,update on public.ved_price_trials to service_role;
grant select on public.proc_packaging_history to service_role;

create function public.proc_mark_dirty() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 insert into public.proc_refresh_queue default values on conflict do nothing;
 return null;
end $$;
revoke all on function public.proc_mark_dirty() from public,anon,authenticated;
do $$ declare t text; begin
 foreach t in array array['products','marketplace_listings','sku_product_flags','ozon_sales_daily','yandex_sales_daily',
 'china_wb_feed_orders','china_wb_feed_days','china_wb_operational_sales','china_wb_operational_days','wb_sync_state','yandex_stock_snapshots','wb_finance_cache_jobs','own_stock_snapshots','responsible_storage_stock_snapshots',
 'ozon_stock_snapshots','wb_stock_product_snapshots','yandex_stock_sync_runs','ved_orders','ved_order_items','ved_tariff_history']
 loop
 if to_regclass('public.'||t) is not null then
 execute format('create trigger proc_refresh after insert or update or delete or truncate on public.%I for each statement execute function public.proc_mark_dirty()',t);
 end if;
 end loop;
end $$;
insert into public.proc_refresh_queue default values;
create function public.proc_refresh_demand() returns text language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not pg_try_advisory_xact_lock(24012261) then return 'busy'; end if;
 if not exists(select from public.proc_refresh_queue) and exists(
 select from public.china_calculation_runs where calculated_at>now()-interval '6 hours'
 and calculated_at >= date_trunc('day',now(),'Asia/Krasnoyarsk')) then return 'current'; end if;
 delete from public.proc_refresh_queue;
 perform public.run_china_transport_planning();
 delete from public.proc_refresh_queue where tx=txid_current();
 return 'updated';
end $$;
revoke all on function public.proc_refresh_demand() from public,anon,authenticated;
grant execute on function public.proc_refresh_demand() to service_role;

create function public.proc_save_packaging(p_id uuid,p_version timestamptz,p_actor uuid,p_author text,p_values jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare oldrow public.products; newrow public.products; vals public.products; prior jsonb;
begin
 select * into oldrow from public.products where id=p_id and is_active and supply_origin='own_import'
 and master_code is not null and procurement_packaging_updated_at is not distinct from p_version for update;
 if not found then return null; end if;
 vals:=jsonb_populate_record(oldrow,p_values);
 update public.products set units_per_carton=vals.units_per_carton,carton_length_mm=vals.carton_length_mm,
 carton_width_mm=vals.carton_width_mm,carton_height_mm=vals.carton_height_mm,carton_weight_kg=vals.carton_weight_kg,
 transport_carton_volume_m3=vals.transport_carton_volume_m3 where id=p_id returning * into newrow;
 select jsonb_object_agg(key,value) into prior from jsonb_each(to_jsonb(oldrow)) where p_values ? key;
 if prior is distinct from p_values then
 insert into public.proc_packaging_history(product_id,actor,author,previous,current_values) values(p_id,p_actor,p_author,prior,p_values);
 end if;
 return p_values||jsonb_build_object('id',p_id,'name',newrow.name,'master_code',newrow.master_code,'offer_id',newrow.offer_id,
 'procurement_packaging_updated_at',newrow.procurement_packaging_updated_at);
end $$;
revoke all on function public.proc_save_packaging(uuid,timestamptz,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.proc_save_packaging(uuid,timestamptz,uuid,text,jsonb) to service_role;
CREATE OR REPLACE FUNCTION public.proc_available_plan_inputs(p_run_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
WITH active_run AS (
  SELECT p_run_id AS id, (now() at time zone 'Asia/Krasnoyarsk')::date-28 as from_day,
   (now() at time zone 'Asia/Krasnoyarsk')::date-1 as to_day

),
catalog AS (
  SELECT coalesce(i.id,p.id) as id,p.name, p.id AS product_id, btrim(p.master_code) AS enot, p.offer_id, p.carton_weight_kg,p.units_per_carton,p.transport_carton_volume_m3,
    EXISTS (SELECT 1 FROM public.sku_product_flags f
      WHERE f.master_code=btrim(p.master_code) AND f.flag='Сезонный') AS seasonal
  FROM public.products p LEFT JOIN public.china_calculation_items i ON i.calculation_run_id=p_run_id and i.product_id=p.id
  WHERE p.is_active and p.supply_origin='own_import' and nullif(btrim(p.master_code),'') is not null
  and (p_run_id is null or i.id is not null)
),
listings AS (
  SELECT DISTINCT c.enot, lower(l.marketplace) AS marketplace, btrim(l.external_id) AS external_id
  FROM public.marketplace_listings l JOIN catalog c ON c.enot = btrim(l.master_code)
  WHERE l.is_active AND l.china_procurement_enabled AND l.account_key = 'main'
    AND nullif(btrim(l.external_id),'') IS NOT NULL
),
stock_by_code AS (
 select btrim(p.master_code) as enot, sum(s.ozon_stock) ozon, sum(s.main_stock) own, sum(s.ox_stock) storage
 from public.ozon_finance_stock_summary() s join public.products p on p.id=s.product_id group by btrim(p.master_code)
),
wb_stock AS (
 select l.enot,sum(w.stock_count) units from public.wb_stock_product_snapshots w join listings l
 on l.marketplace='wildberries' and w.nm_id::text=l.external_id
 where w.snapshot_id=(select last_snapshot_id from public.wb_sync_state where sync_key='stocks' and last_success_at is not null limit 1)
 group by l.enot
),
ym_stock AS (
 select l.enot,sum(y.available) units from public.yandex_stock_snapshots y join listings l
 on l.marketplace='yandex_market' and y.offer_id=l.external_id
 where y.sync_run_id=(select id from public.yandex_stock_sync_runs where status='success' order by snapshot_date desc,created_at desc limit 1)
 group by l.enot
),
finance_job AS (
  SELECT j.run_day FROM public.wb_finance_cache_jobs j
  WHERE j.status = 'complete' AND j.rows_saved > 0
    AND j.completed_at >= now() - interval '48 hours'
    AND j.rows_saved = (SELECT count(*) FROM public.wb_finance_cache_lines l WHERE l.run_day = j.run_day)
  ORDER BY j.completed_at DESC, j.run_day DESC LIMIT 1
),
wb_finance AS (
  SELECT l.payload, ((l.payload->>'saleDt')::timestamptz AT TIME ZONE 'Europe/Moscow')::date AS day
  FROM finance_job j JOIN public.wb_finance_cache_lines l USING (run_day)
  LEFT JOIN public.wb_orders o ON o.srid = l.payload->>'srid'
  WHERE l.payload->>'docTypeName' IN ('Продажа','Возврат')
    AND l.payload->>'sellerOperName' IN ('Продажа','Возврат')
    AND l.payload->>'rrdId' ~ '^[0-9]+$' AND l.payload->>'nmId' ~ '^[0-9]+$'
    AND (o.warehouse_type = 'Склад WB' OR (o.srid IS NULL AND l.payload->>'officeName' = 'Склад WB'))
),
wb_feed AS (
  SELECT f.*, (f.status_at AT TIME ZONE 'Europe/Moscow')::date AS day
  FROM public.china_wb_feed_orders f
  JOIN public.china_wb_feed_days d ON d.sale_day = (f.status_at AT TIME ZONE 'Europe/Moscow')::date
  CROSS JOIN active_run r
  WHERE f.is_mp = false AND f.status IN ('buyout','return','returnDefective')
    AND d.sale_day BETWEEN r.from_day AND r.to_day
),
sales AS (
  SELECT l.enot, s.sale_date AS day, s.sales_quantity AS units, 'ozon' AS source
  FROM public.ozon_sales_daily s JOIN public.products p ON p.id=s.product_id AND p.is_active
  JOIN listings l ON l.marketplace='ozon' AND l.external_id=btrim(p.offer_id) AND l.enot=btrim(p.master_code)
  CROSS JOIN active_run r WHERE s.sale_date BETWEEN r.from_day AND r.to_day
  UNION ALL
  SELECT l.enot, s.sale_date, s.net_sales_quantity, 'yandex_market'
  FROM public.yandex_sales_daily s JOIN listings l ON l.marketplace='yandex_market'
    AND l.external_id=btrim(s.shop_sku) AND l.enot=btrim(s.master_code)
  CROSS JOIN active_run r WHERE s.sale_date BETWEEN r.from_day AND r.to_day
    AND s.warehouse_id IN (147,172,300,301,302,304,305,308,313,314)
  UNION ALL
  SELECT l.enot, f.day, CASE WHEN f.status='buyout' THEN 1 ELSE -1 END, 'wildberries'
  FROM wb_feed f JOIN listings l ON l.marketplace='wildberries' AND l.external_id=f.nm_id::text
  UNION ALL
  SELECT l.enot, f.day, CASE WHEN f.payload->>'sellerOperName'='Продажа' THEN 1 ELSE -1 END, 'wildberries'
  FROM wb_finance f JOIN listings l ON l.marketplace='wildberries' AND l.external_id=f.payload->>'nmId'
  CROSS JOIN active_run r WHERE f.day BETWEEN r.from_day AND r.to_day
    AND NOT EXISTS (SELECT 1 FROM public.china_wb_feed_days d WHERE d.sale_day=f.day)
    AND NOT EXISTS (SELECT 1 FROM wb_feed a WHERE a.srid=f.payload->>'srid')
  UNION ALL
  SELECT l.enot, s.sale_day, CASE WHEN s.is_return THEN -1 ELSE 1 END, 'wildberries'
  FROM public.china_wb_operational_sales s
  JOIN public.china_wb_operational_days d USING (sale_day)
  JOIN listings l ON l.marketplace='wildberries' AND l.external_id=s.nm_id::text
  CROSS JOIN active_run r WHERE s.sale_day BETWEEN r.from_day AND r.to_day
    AND NOT EXISTS (SELECT 1 FROM public.china_wb_feed_days f WHERE f.sale_day=s.sale_day)
    AND NOT EXISTS (SELECT 1 FROM wb_finance f WHERE f.day=s.sale_day)
),
weekly_by_source AS (
  SELECT s.enot, (s.day-r.from_day)/7 AS week, sum(s.units) AS units, s.source
  FROM sales s CROSS JOIN active_run r GROUP BY s.enot, (s.day-r.from_day)/7, s.source
),
weekly AS (
  SELECT enot, week, sum(greatest(units,0)) AS units FROM weekly_by_source GROUP BY enot, week
),
booked AS (
  SELECT c.enot, o.id AS order_id,
    coalesce(
      CASE WHEN o.first_sent_to_ved_at IS NOT NULL THEN
        (o.first_sent_to_ved_at AT TIME ZONE 'Asia/Krasnoyarsk')::date +
          CASE WHEN o.transport_mode='container' OR o.calculation_scenario='container' THEN 90 ELSE 80 END
      END, o.expected_arrival_date::date
    ) AS day,
    coalesce(i.order_quantity,i.quantity,0) AS units
  FROM public.ved_orders o JOIN public.ved_order_items i ON i.ved_order_id=o.id
  JOIN catalog c ON c.product_id=i.product_id OR (
    i.product_id IS NULL AND c.offer_id=btrim(i.our_article_snapshot)
    AND 1=(SELECT count(*) FROM public.products p
           WHERE p.is_active AND btrim(p.offer_id)=btrim(i.our_article_snapshot))
  )
  WHERE o.china_archive_reason IS NULL AND o.workflow_status IN ('sent_to_ved','ved_in_work','production_confirmed','in_transit')
    AND i.status NOT IN ('rejected','cancelled')
),
covered AS (
  SELECT NOT EXISTS (
    SELECT 1 FROM active_run r,
      generate_series(r.from_day::timestamp,r.to_day::timestamp,interval '1 day') g(day)
    WHERE NOT EXISTS (SELECT 1 FROM public.china_wb_feed_days d WHERE d.sale_day=g.day::date)
      AND NOT EXISTS (SELECT 1 FROM public.china_wb_operational_days d WHERE d.sale_day=g.day::date)
      AND NOT EXISTS (SELECT 1 FROM wb_finance f WHERE f.day=g.day::date)
  ) AS ok
)
SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM active_run)
  THEN NULL ELSE coalesce(jsonb_object_agg(c.id::text, jsonb_build_object(
    'master_code',c.enot,'name',c.name,'offer_id',c.offer_id,'calculation_item_id',c.id,
    'units_per_carton',c.units_per_carton,'transport_carton_volume_m3',c.transport_carton_volume_m3,
    'own_stock_quantity',stock.own,'responsible_storage_quantity',stock.storage,'ozon_stock_quantity',stock.ozon,
    'wb_stock_quantity',wb.units,'yandex_stock_quantity',ym.units,
    'physical_stock',coalesce(stock.own,0)+coalesce(stock.storage,0)+coalesce(stock.ozon,0)+coalesce(wb.units,0)+coalesce(ym.units,0),
    'sales_28_days',(select sum(units) from weekly where enot=c.enot),
    'ozon_sales_28_days',(select sum(greatest(units,0)) from weekly_by_source where enot=c.enot and source='ozon'),
    'wb_sales_28_days',(select sum(greatest(units,0)) from weekly_by_source where enot=c.enot and source='wildberries'),
    'yandex_sales_28_days',(select sum(greatest(units,0)) from weekly_by_source where enot=c.enot and source='yandex_market'),
    'cartonKg', c.carton_weight_kg, 'cartonUnits', c.units_per_carton,'cartonVolume',c.transport_carton_volume_m3, 'seasonal', c.seasonal,
    'weeks', (SELECT jsonb_agg(coalesce(w.units,0) ORDER BY k) FROM generate_series(0,3) k
              LEFT JOIN weekly w ON w.enot=c.enot AND w.week=k),
    'arrivals', (SELECT coalesce(jsonb_agg(jsonb_build_object('day',b.day,'units',b.units,'orderId',b.order_id)
      ORDER BY b.day),'[]'::jsonb) FROM booked b WHERE b.enot=c.enot AND b.units>0),
    'canReduceRate', NOT EXISTS (
      SELECT 1 FROM active_run r, generate_series(r.to_day-interval '13 days',r.to_day::timestamp,interval '1 day') g(day)
      WHERE NOT EXISTS (SELECT 1 FROM sales s WHERE s.enot=c.enot AND s.day=g.day::date AND s.units>0)
    )
  )), '{}'::jsonb) END
FROM catalog c left join stock_by_code stock using(enot) left join wb_stock wb using(enot) left join ym_stock ym using(enot);
$function$;

REVOKE ALL ON FUNCTION public.proc_available_plan_inputs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.proc_available_plan_inputs(uuid) TO service_role;




commit;
