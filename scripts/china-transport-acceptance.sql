DO $test$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Krasnoyarsk')::date;
  v_run uuid := gen_random_uuid();
  v_product uuid := gen_random_uuid();
  v_item uuid := gen_random_uuid();
  v_actor uuid := gen_random_uuid();
  v_order uuid := gen_random_uuid();
  v_reply jsonb;
  v_rows jsonb := jsonb_build_array(jsonb_build_object('mode','catalog','cartons',60,'product_id',v_product));
BEGIN
  INSERT INTO china_calculation_runs(id,sales_date_from,sales_date_to) VALUES(v_run,v_today-28,v_today-1);
  INSERT INTO products(id,master_code,offer_id,is_active,name,units_per_carton,transport_carton_volume_m3)
    VALUES(v_product,'ABCDEF','ART-123',true,'Товар',10,1);
  INSERT INTO china_calculation_items VALUES(v_item,v_run,v_product);
  INSERT INTO marketplace_listings VALUES
    (true,true,'main','ozon','ART-123',NULL,'Информация о товаре, арт. «ART-123»'),
    (true,true,'main','wildberries','123','ABCDEF','ART-123');
  IF link_china_marketplace_articles()<>1 THEN RAISE EXCEPTION 'Не привязан точный артикул'; END IF;
  IF get_china_transport_plan_inputs(v_run) IS NOT NULL THEN
    RAISE EXCEPTION 'Дни с отсутствующими данными не должны считаться нулём'; END IF;
  INSERT INTO china_wb_operational_days SELECT v_today-n FROM generate_series(1,28) n;
  INSERT INTO ozon_sales_daily SELECT v_product,v_today-n,10 FROM generate_series(1,28) n;
  INSERT INTO china_wb_operational_sales VALUES (v_today-1,false,123),(v_today-1,true,123),(v_today-2,false,123);
  v_reply := get_china_transport_plan_inputs(v_run)->v_item::text;
  IF v_reply->'weeks' <> '[70,70,70,71]' THEN RAISE EXCEPTION 'Недели продаж: %',v_reply; END IF;
  IF create_china_transport_draft(v_run,'container',v_rows,v_actor,'Тест',v_order)<>v_order OR
     create_china_transport_draft(v_run,'container',v_rows,v_actor,'Тест',v_order)<>v_order THEN
    RAISE EXCEPTION 'Ошибка повторного создания черновика';
  END IF;
  IF (SELECT count(*) FROM ved_order_items WHERE ved_order_id=v_order)<>1 THEN RAISE EXCEPTION 'Дубли строк'; END IF;
  IF NOT set_china_draft_vehicle(v_order,'truck_90') THEN RAISE EXCEPTION 'Нельзя изменить черновик'; END IF;
  BEGIN
    UPDATE ved_orders SET workflow_status='sent_to_ved',first_sent_to_ved_at=now() WHERE id=v_order;
    RAISE EXCEPTION 'Недогруз пропущен' USING ERRCODE='XX000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  IF NOT set_china_draft_vehicle(v_order,'container') THEN RAISE EXCEPTION 'Нельзя вернуть контейнер'; END IF;
  IF (get_china_transport_plan_inputs(v_run)->v_item::text->'arrivals') <> '[]' THEN RAISE EXCEPTION 'Черновик учтён в ВЭД'; END IF;
  UPDATE ved_orders SET workflow_status='sent_to_ved',first_sent_to_ved_at=now() WHERE id=v_order;
  v_reply := get_china_transport_plan_inputs(v_run)->v_item::text->'arrivals'->0;
  IF v_reply->>'units'<>'600' OR (v_reply->>'day')::date<>v_today+90 THEN RAISE EXCEPTION 'Ошибка срока или объёма ВЭД: %',v_reply; END IF;
  UPDATE ved_order_items SET order_quantity=590,cartons=59 WHERE ved_order_id=v_order;
  IF (get_china_transport_plan_inputs(v_run)->v_item::text->'arrivals'->0->>'units')<>'590' THEN
    RAISE EXCEPTION 'Корректировка ВЭД не попала в закуп';
  END IF;
  UPDATE ved_orders SET workflow_status='arrived' WHERE id=v_order;
  IF (get_china_transport_plan_inputs(v_run)->v_item::text->'arrivals') <> '[]' THEN
    RAISE EXCEPTION 'Прибывший груз остался в ВЭД';
  END IF;
END;
$test$;
