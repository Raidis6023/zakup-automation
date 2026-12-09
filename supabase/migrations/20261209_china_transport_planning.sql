BEGIN;

ALTER TABLE public.ved_orders ADD COLUMN IF NOT EXISTS china_plan_vehicle text
  CHECK (china_plan_vehicle IN ('container','truck_90','truck_100'));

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
  SELECT i.id, p.id AS product_id, btrim(p.master_code) AS enot, p.offer_id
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
  WHERE o.workflow_status IN ('sent_to_ved','ved_in_work','production_confirmed','in_transit')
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
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_china_transport_draft(uuid,text,jsonb,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_china_transport_draft(uuid,text,jsonb,uuid,text,uuid) TO service_role;

-- The existing VED handoff remains the only transition. Check the actual draft
-- composition there, including items added after procurement opened the draft.
CREATE OR REPLACE FUNCTION public.validate_china_transport_handoff()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp
AS $function$
DECLARE
  v_volume numeric;
  v_missing integer;
  v_max integer;
BEGIN
  IF NEW.china_plan_vehicle IS NULL OR NEW.workflow_status IS DISTINCT FROM 'sent_to_ved'
    OR OLD.workflow_status IS NOT DISTINCT FROM NEW.workflow_status THEN RETURN NEW; END IF;
  v_max := CASE NEW.china_plan_vehicle WHEN 'container' THEN 68 WHEN 'truck_90' THEN 90 WHEN 'truck_100' THEN 100 END;
  SELECT coalesce(sum(i.cartons::numeric*i.carton_volume_m3_snapshot),0),
    count(*) FILTER (WHERE coalesce(i.cartons,0)<=0 OR coalesce(i.carton_volume_m3_snapshot,0)<=0
        OR coalesce(i.units_per_carton_snapshot,0)<=0
        OR i.cartons::numeric*i.units_per_carton_snapshot<>coalesce(i.order_quantity,i.quantity,0))
  INTO v_volume,v_missing
  FROM public.ved_order_items i WHERE i.ved_order_id=NEW.id
   AND i.status NOT IN ('rejected','cancelled') AND coalesce(i.order_quantity,i.quantity,0)>0;
  IF v_missing>0 THEN RAISE EXCEPTION 'Заполните коробность и объём всех заказанных товаров'; END IF;
  IF v_volume<v_max-10 OR v_volume>v_max THEN
    RAISE EXCEPTION 'Загрузка % м³ вне допустимых пределов %–% м³',v_volume,v_max-10,v_max;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS china_transport_handoff_check ON public.ved_orders;
CREATE TRIGGER china_transport_handoff_check BEFORE UPDATE OF workflow_status ON public.ved_orders
FOR EACH ROW EXECUTE FUNCTION public.validate_china_transport_handoff();


CREATE OR REPLACE FUNCTION public.set_china_draft_vehicle(p_order_id uuid, p_vehicle text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_capacity integer := CASE p_vehicle WHEN 'container' THEN 68 WHEN 'truck_90' THEN 90 WHEN 'truck_100' THEN 100 END;
  v_mode text := CASE WHEN p_vehicle='container' THEN 'container' ELSE 'truck' END;
BEGIN
  IF v_capacity IS NULL THEN RETURN false; END IF;
  UPDATE public.ved_orders SET china_plan_vehicle=p_vehicle, transport_mode=v_mode,
    transport_variant=p_vehicle, calculation_scenario=v_mode, selected_capacity_m3=v_capacity, updated_at=now()
    WHERE id=p_order_id AND china_plan_vehicle IS NOT NULL AND workflow_status IN ('draft','returned_for_edit');
  RETURN FOUND;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_china_draft_vehicle(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_china_draft_vehicle(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.add_ved_draft_items_with_dimensions(
  p_order_id uuid, p_items jsonb, p_actor_id uuid, p_actor_name text, p_actor_role text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result jsonb;
  v_input jsonb;
  v_id uuid;
BEGIN
  v_result := public.ved_add_draft_items(p_order_id,p_items,p_actor_id,p_actor_name,p_actor_role);
  FOR v_input,v_id IN
    SELECT i.value,(o.value->>'id')::uuid
    FROM jsonb_array_elements(p_items) WITH ORDINALITY i
    JOIN jsonb_array_elements(v_result->'items') WITH ORDINALITY o USING (ordinality)
    WHERE i.value->>'mode'='new'
  LOOP
    UPDATE public.ved_order_items SET
      import_carton_length_cm=nullif(v_input->>'carton_length_cm','')::numeric,
      import_carton_width_cm=nullif(v_input->>'carton_width_cm','')::numeric,
      import_carton_height_cm=nullif(v_input->>'carton_height_cm','')::numeric
    WHERE id=v_id AND ved_order_id=p_order_id;
  END LOOP;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.add_ved_draft_items_with_dimensions(uuid,jsonb,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_ved_draft_items_with_dimensions(uuid,jsonb,uuid,text,text) TO service_role;


-- Ambiguous aliases and manually assigned ENOTs are left for the product registry.
CREATE OR REPLACE FUNCTION public.link_china_marketplace_articles()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_linked integer;
BEGIN
  WITH unique_articles AS (
    SELECT upper(btrim(offer_id)) AS article, min(btrim(master_code)) AS enot
    FROM public.products WHERE is_active AND nullif(btrim(offer_id),'') IS NOT NULL
    GROUP BY upper(btrim(offer_id))
    HAVING count(DISTINCT btrim(master_code))=1 AND bool_and(nullif(btrim(master_code),'') IS NOT NULL)
  )
  UPDATE public.marketplace_listings l SET master_code=a.enot
    FROM unique_articles a
    WHERE l.is_active AND l.account_key='main'
      AND lower(l.marketplace) IN ('ozon','wildberries','yandex_market')
      AND nullif(btrim(l.master_code),'') IS NULL
      AND upper(substring(l.seller_article from '(?i)[[:space:],]арт\.[[:space:]]*["«„]?([A-Z0-9._/-]+)["»“]?[[:space:]]*$'))=a.article;
  GET DIAGNOSTICS v_linked = ROW_COUNT;
  RETURN v_linked;
END;
$function$;
REVOKE ALL ON FUNCTION public.link_china_marketplace_articles() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_china_marketplace_articles() TO service_role;

CREATE OR REPLACE FUNCTION public.run_china_transport_planning()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_run uuid;
BEGIN
  PERFORM public.link_china_marketplace_articles();
  v_run := public.run_china_calculation();
  IF v_run IS NULL OR public.get_china_transport_plan_inputs(v_run) IS NULL THEN
    RAISE EXCEPTION 'Нет подтверждённых данных для расчёта транспорта';
  END IF;
  RETURN jsonb_build_object('ok',true,'calculation_run_id',v_run);
END;
$function$;
REVOKE ALL ON FUNCTION public.run_china_transport_planning() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_china_transport_planning() TO service_role;

COMMIT;
