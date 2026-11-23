-- Read-only, snapshot-consistent counts for key Panda business tables.
-- Run separately in cloud and self-hosted PostgreSQL; compare named counts.
-- Never reads row contents, tokens, emails or secret values.
-- A mismatch requires investigation; matching counts do not prove data parity.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;
SET LOCAL statement_timeout = '20s';

SELECT transaction_timestamp() AS captured_at, table_name, row_count
FROM (
  SELECT 'app_profiles' AS table_name, count(*)::bigint AS row_count FROM public.app_profiles
  UNION ALL SELECT 'app_user_access', count(*) FROM public.app_user_access
  UNION ALL SELECT 'workspace_tasks', count(*) FROM public.workspace_tasks
  UNION ALL SELECT 'workspace_task_notes', count(*) FROM public.workspace_task_notes
  UNION ALL SELECT 'ved_orders', count(*) FROM public.ved_orders
  UNION ALL SELECT 'ved_order_items', count(*) FROM public.ved_order_items
  UNION ALL SELECT 'ved_commercial_offers', count(*) FROM public.ved_commercial_offers
  UNION ALL SELECT 'ved_commercial_offer_items', count(*) FROM public.ved_commercial_offer_items
  UNION ALL SELECT 'ozon_finance_sync_days', count(*) FROM public.ozon_finance_sync_days
  UNION ALL SELECT 'ozon_finance_accruals', count(*) FROM public.ozon_finance_accruals
  UNION ALL SELECT 'ozon_finance_costs', count(*) FROM public.ozon_finance_costs
  UNION ALL SELECT 'ozon_fbo_supply_runs', count(*) FROM public.ozon_fbo_supply_runs
  UNION ALL SELECT 'ozon_sales_sync_runs', count(*) FROM public.ozon_sales_sync_runs
  UNION ALL SELECT 'wb_finance_cache_jobs', count(*) FROM public.wb_finance_cache_jobs
  UNION ALL SELECT 'wb_finance_cache_lines', count(*) FROM public.wb_finance_cache_lines
  UNION ALL SELECT 'wb_sales', count(*) FROM public.wb_sales
  UNION ALL SELECT 'yandex_sales_sync_runs', count(*) FROM public.yandex_sales_sync_runs
) AS business_counts
ORDER BY table_name;

COMMIT;
