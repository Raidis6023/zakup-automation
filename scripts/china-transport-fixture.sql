CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE sku_product_flags (master_code text, flag text, PRIMARY KEY (master_code,flag));
CREATE TABLE china_calculation_runs (id uuid PRIMARY KEY, sales_date_from date, sales_date_to date,
  calculated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE china_calculation_items (id uuid PRIMARY KEY, calculation_run_id uuid, product_id uuid);
CREATE TABLE products (id uuid PRIMARY KEY, master_code text, offer_id text, is_active boolean, name text,
  chinese_article text, transport_carton_volume_m3 numeric, carton_volume_m3 numeric, carton_weight_kg numeric,
  carton_length_mm integer, carton_width_mm integer, carton_height_mm integer,
  main_photo_url text, units_per_carton integer, last_unit_price_cny numeric, last_moq integer);
CREATE TABLE marketplace_listings (is_active boolean, china_procurement_enabled boolean, account_key text,
  marketplace text, external_id text, master_code text, seller_article text);
CREATE TABLE wb_finance_cache_jobs (run_day date, status text, rows_saved int, completed_at timestamptz);
CREATE TABLE wb_finance_cache_lines (run_day date, payload jsonb);
CREATE TABLE wb_orders (srid text, warehouse_type text);
CREATE TABLE china_wb_feed_orders (srid text, nm_id bigint, status_at timestamptz, is_mp boolean, status text);
CREATE TABLE china_wb_feed_days (sale_day date);
CREATE TABLE china_wb_operational_sales (sale_day date, is_return boolean, nm_id bigint);
CREATE TABLE china_wb_operational_days (sale_day date);
CREATE TABLE ozon_sales_daily (product_id uuid, sale_date date, sales_quantity integer);
CREATE TABLE yandex_sales_daily (sale_date date, net_sales_quantity integer, shop_sku text,
  master_code text, warehouse_id integer);
CREATE TABLE ved_orders (id uuid PRIMARY KEY, workflow_status text, status text, preparation_department text,
  first_sent_to_ved_at timestamptz, transport_mode text, calculation_scenario text, expected_arrival_date date,
  created_by_name text, created_by_user_id uuid, preparation_responsible_name text, calculation_run_id uuid,
  transport_variant text, transport_units int, selected_capacity_m3 numeric, new_products_volume_m3 numeric,
  updated_at timestamptz);
CREATE TABLE ved_order_items (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, ved_order_id uuid REFERENCES ved_orders(id),
  product_id uuid, our_article_snapshot text, status text, order_quantity integer, quantity integer,
  cartons integer, carton_volume_m3_snapshot numeric, units_per_carton_snapshot integer, item_kind text,
  position_sort integer, chinese_article_snapshot text, product_name_snapshot text, photo_url text, priority_group text,
  moq_quantity integer, unit_price_cny numeric, carton_weight_kg_snapshot numeric, manual_cartons_override boolean,
  total_price_cny numeric GENERATED ALWAYS AS (order_quantity*unit_price_cny) STORED,
  total_volume_m3 numeric GENERATED ALWAYS AS (cartons*carton_volume_m3_snapshot) STORED,
  total_weight_tons numeric GENERATED ALWAYS AS (cartons*carton_weight_kg_snapshot/1000) STORED,
  import_carton_length_cm numeric, import_carton_width_cm numeric, import_carton_height_cm numeric);
CREATE TABLE ved_order_audit_log (ved_order_id uuid, ved_order_item_id uuid, event_type text, field_name text,
  new_value jsonb, actor_user_id uuid, actor_name text, actor_role text, metadata jsonb);
CREATE FUNCTION run_china_calculation() RETURNS uuid LANGUAGE sql AS
  $$ SELECT id FROM china_calculation_runs ORDER BY calculated_at DESC LIMIT 1 $$;
