DO $test$
DECLARE
  v_run uuid;
  v_product uuid;
  v_item uuid;
  v_order uuid := gen_random_uuid();
  v_actor uuid := gen_random_uuid();
  v_rows jsonb;
  v_reply jsonb;
BEGIN
  SELECT id, calculation_run_id, product_id INTO STRICT v_item, v_run, v_product FROM china_calculation_items;
  UPDATE products SET carton_weight_kg=250, transport_carton_volume_m3=0.8 WHERE id=v_product;
  v_rows := jsonb_build_array(jsonb_build_object('mode','catalog','cartons',80,'product_id',v_product));
  INSERT INTO sku_product_flags VALUES ('ABCDEF','Сезонный');
  v_reply := get_china_transport_plan_inputs(v_run)->v_item::text;
  IF v_reply->>'seasonal' IS DISTINCT FROM 'true' OR (v_reply->>'cartonKg')::numeric IS DISTINCT FROM 250
    THEN RAISE EXCEPTION 'Не получены признаки товара %',v_reply; END IF;
  BEGIN
    PERFORM create_china_transport_draft(v_run,'container',v_rows,v_actor,'Тест',v_order);
    RAISE EXCEPTION 'Сезонный товар принят' USING ERRCODE='XX000';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Сезонный%' THEN RAISE; END IF;
  END;
  DELETE FROM sku_product_flags WHERE master_code='ABCDEF';
  UPDATE products SET carton_weight_kg=250.0001 WHERE id=v_product;
  BEGIN
    PERFORM create_china_transport_draft(v_run,'container',v_rows,v_actor,'Тест',v_order);
    RAISE EXCEPTION 'Перегруз принят' USING ERRCODE='XX000';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Вес груза%' THEN RAISE; END IF;
  END;
  UPDATE products SET carton_weight_kg=250 WHERE id=v_product;
  PERFORM create_china_transport_draft(v_run,'container',v_rows,v_actor,'Тест',v_order);
  UPDATE ved_order_items SET carton_weight_kg_snapshot=null WHERE ved_order_id=v_order;
  BEGIN
    UPDATE ved_orders SET workflow_status='sent_to_ved' WHERE id=v_order;
    RAISE EXCEPTION 'Неизвестный вес принят' USING ERRCODE='XX000';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Заполните вес%' THEN RAISE; END IF;
  END;
  UPDATE ved_order_items SET carton_weight_kg_snapshot=251 WHERE ved_order_id=v_order;
  BEGIN
    UPDATE ved_orders SET workflow_status='sent_to_ved' WHERE id=v_order;
    RAISE EXCEPTION 'Нарушен лимит передачи' USING ERRCODE='XX000';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Вес груза%' THEN RAISE; END IF;
  END;
  UPDATE ved_order_items SET carton_weight_kg_snapshot=250 WHERE ved_order_id=v_order;
  UPDATE ved_orders SET workflow_status='sent_to_ved',first_sent_to_ved_at=now() WHERE id=v_order;
  IF get_china_transport_plan_inputs(v_run)->v_item::text->'arrivals'->0->>'units' IS DISTINCT FROM '800'
    THEN RAISE EXCEPTION 'Пропала поставка в пределах лимита'; END IF;
  UPDATE ved_orders SET china_archive_reason='received_external',china_archived_at=now(),china_archived_by=v_actor WHERE id=v_order;
  IF get_china_transport_plan_inputs(v_run)->v_item::text->'arrivals' IS DISTINCT FROM '[]'::jsonb OR
    NOT EXISTS (SELECT FROM ved_order_items WHERE ved_order_id=v_order AND order_quantity=800)
    THEN RAISE EXCEPTION 'Нарушение правил архива'; END IF;
END;
$test$;
