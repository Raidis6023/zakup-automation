BEGIN;

-- Retain the complete file, lines and original status. No inventory movement.
ALTER TABLE public.ved_orders
  ADD COLUMN IF NOT EXISTS china_archive_reason text CHECK (china_archive_reason IN ('received_external','test')),
  ADD COLUMN IF NOT EXISTS china_archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS china_archived_by uuid;

-- The last verified procurement run defines the sales period and stock snapshot.
-- VED is read live so an edited order does not wait for a new sales snapshot.
CREATE OR REPLACE FUNCTION public.get_china_transport_plan_inputs(p_run_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
WITH active_run AS (
  SELECT id, sales_date_from AS from_day, sales_date_to AS to_day
  FROM public.china_calculation_runs WHERE id = p_run_id
    AND sales_date_to - sales_date_from = 27
    AND sales_date_to >= (now() AT TIME ZONE 'Asia/Krasnoyarsk')::date - 4
),
catalog AS (
  SELECT i.id, p.id AS product_id, btrim(p.master_code) AS enot, p.offer_id, p.carton_weight_kg,
    EXISTS (SELECT 1 FROM public.sku_product_flags f
      WHERE f.master_code=btrim(p.master_code) AND f.flag='Сезонный') AS seasonal
  FROM active_run r JOIN public.china_calculation_items i ON i.calculation_run_id = r.id
  JOIN public.products p ON p.id = i.product_id
),
listings AS (
  SELECT DISTINCT c.enot, lower(l.marketplace) AS marketplace, btrim(l.external_id) AS external_id
  FROM public.marketplace_listings l JOIN catalog c ON c.enot = btrim(l.master_code)
  WHERE l.is_active AND l.china_procurement_enabled AND l.account_key = 'main'
    AND nullif(btrim(l.external_id),'') IS NOT NULL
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
SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM active_run) OR NOT (SELECT ok FROM covered)
  THEN NULL ELSE coalesce(jsonb_object_agg(c.id::text, jsonb_build_object(
    'cartonKg', c.carton_weight_kg, 'seasonal', c.seasonal,
    'weeks', (SELECT jsonb_agg(coalesce(w.units,0) ORDER BY k) FROM generate_series(0,3) k
              LEFT JOIN weekly w ON w.enot=c.enot AND w.week=k),
    'arrivals', (SELECT coalesce(jsonb_agg(jsonb_build_object('day',b.day,'units',b.units,'orderId',b.order_id)
      ORDER BY b.day),'[]'::jsonb) FROM booked b WHERE b.enot=c.enot AND b.units>0),
    'canReduceRate', NOT EXISTS (
      SELECT 1 FROM active_run r, generate_series(r.to_day-interval '13 days',r.to_day::timestamp,interval '1 day') g(day)
      WHERE NOT EXISTS (SELECT 1 FROM sales s WHERE s.enot=c.enot AND s.day=g.day::date AND s.units>0)
    )
  )), '{}'::jsonb) END
FROM catalog c;
$function$;

REVOKE ALL ON FUNCTION public.get_china_transport_plan_inputs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_china_transport_plan_inputs(uuid) TO service_role;


-- Validate the actual frozen carton weights, including lines added manually.
CREATE OR REPLACE FUNCTION public.check_china_payload(p_order_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $check$
DECLARE
  v_kg numeric;
  v_missing integer;
BEGIN
  SELECT sum(i.cartons::numeric*i.carton_weight_kg_snapshot),
    count(*) FILTER (WHERE coalesce(i.cartons,0)<=0 OR coalesce(i.carton_weight_kg_snapshot,0)<=0)
  INTO v_kg,v_missing FROM public.ved_order_items i
  WHERE i.ved_order_id=p_order_id
    AND coalesce(i.status,'') NOT IN ('rejected','cancelled')
    AND (coalesce(i.order_quantity,i.quantity,0)>0 OR coalesce(i.cartons,0)>0);
  IF v_missing>0 THEN RAISE EXCEPTION 'Заполните вес и количество коробов для всех позиций'; END IF;
  IF v_kg>20000 THEN RAISE EXCEPTION 'Вес груза % кг превышает 20 000 кг', v_kg; END IF;
END
$check$;
REVOKE ALL ON FUNCTION public.check_china_payload(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.check_china_payload(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_china_order_limits()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $guard$
BEGIN
  IF NEW.workflow_status IS DISTINCT FROM OLD.workflow_status THEN
    IF OLD.china_archive_reason IS NOT NULL THEN
      RAISE EXCEPTION 'Заказ в архиве';
    END IF;
    IF NEW.workflow_status IN ('sent_to_ved','production_confirmed','in_transit') THEN
      PERFORM public.check_china_payload(NEW.id);
    END IF;
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.enforce_china_order_limits() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS china_weight_and_archive_check ON public.ved_orders;
CREATE TRIGGER china_weight_and_archive_check BEFORE UPDATE OF workflow_status ON public.ved_orders
FOR EACH ROW EXECUTE FUNCTION public.enforce_china_order_limits();

-- Order composition is written in the same transaction as the draft. Reuse
-- the regular VED item initializer, including product snapshots and audit.
CREATE OR REPLACE FUNCTION public.create_china_transport_draft(
  p_run_id uuid, p_vehicle text, p_items jsonb, p_actor_id uuid, p_actor_name text, p_request_id uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_id uuid;
  v_capacity integer;
  v_scenario text;
  v_chunk jsonb;
BEGIN
  v_capacity := CASE p_vehicle WHEN 'container' THEN 68 WHEN 'truck_90' THEN 90 WHEN 'truck_100' THEN 100 END;
  IF v_capacity IS NULL OR p_actor_id IS NULL OR p_request_id IS NULL OR nullif(btrim(p_actor_name),'') IS NULL
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items)>500
  THEN RAISE EXCEPTION 'Некорректные данные заказа'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  SELECT id INTO v_id FROM public.ved_orders WHERE id=p_request_id AND created_by_user_id=p_actor_id;
  IF FOUND THEN RETURN v_id; END IF;
  IF jsonb_array_length(p_items)>0 AND (
    p_run_id IS NULL OR p_run_id IS DISTINCT FROM (
      SELECT r.id FROM public.china_calculation_runs r ORDER BY calculated_at DESC, id DESC LIMIT 1
    ) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) line
      WHERE NOT EXISTS (SELECT 1 FROM public.china_calculation_items i
        WHERE i.calculation_run_id=p_run_id AND i.product_id::text=line->>'product_id')
    )
  ) THEN RAISE EXCEPTION 'Расчёт обновился. Откройте свежий состав заказа'; END IF;

  v_scenario := CASE WHEN p_vehicle='container' THEN 'container' ELSE 'truck' END;
  INSERT INTO public.ved_orders(
    id, status, workflow_status, preparation_department, created_by_name, created_by_user_id,
    preparation_responsible_name, calculation_run_id, calculation_scenario, transport_mode,
    transport_variant, transport_units, selected_capacity_m3, new_products_volume_m3, china_plan_vehicle
  ) VALUES (
    p_request_id,'draft','draft','procurement',p_actor_name,p_actor_id,
    p_actor_name,p_run_id,v_scenario,v_scenario,p_vehicle,1,v_capacity,0,p_vehicle
  ) RETURNING id INTO v_id;

  FOR v_chunk IN SELECT jsonb_agg(value ORDER BY ordinality)
    FROM jsonb_array_elements(p_items) WITH ORDINALITY GROUP BY (ordinality-1)/50 ORDER BY (ordinality-1)/50
  LOOP
    PERFORM public.ved_add_draft_items(v_id,v_chunk,p_actor_id,p_actor_name,'Закуп');
  END LOOP;
  IF jsonb_array_length(p_items)>0 THEN
    IF EXISTS (
      SELECT 1 FROM public.ved_order_items i JOIN public.products p ON p.id=i.product_id
      JOIN public.sku_product_flags f ON f.master_code=btrim(p.master_code) AND f.flag='Сезонный'
      WHERE i.ved_order_id=v_id
    ) THEN RAISE EXCEPTION 'Сезонный товар в автоматическом заказе. Обновите расчёт'; END IF;
    PERFORM public.check_china_payload(v_id);
  END IF;
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_china_transport_draft(uuid,text,jsonb,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_china_transport_draft(uuid,text,jsonb,uuid,text,uuid) TO service_role;


NOTIFY pgrst, 'reload schema';
COMMIT;
