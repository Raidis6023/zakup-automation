-- Synthetic CI schema only. Do not execute against imported business tables.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
DO $test$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles r CROSS JOIN (VALUES
        ('public.ozon_fbo_replenishment_item_before_write()'::regprocedure),
        ('public.ozon_fbo_replenishment_run_before_finish()'::regprocedure)
    ) f(oid) WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
        AND has_function_privilege(r.oid,f.oid,'EXECUTE'))
    THEN RAISE EXCEPTION 'Unexpected EXECUTE'; END IF;
END
$test$;
INSERT INTO public.products VALUES
 ('00000000-0000-4000-8000-000000000001',false),
 ('00000000-0000-4000-8000-000000000002',true),
 ('00000000-0000-4000-8000-000000000003',NULL);
SET LOCAL ROLE service_role;
INSERT INTO public.ozon_fbo_replenishment_runs(id,status) VALUES
 ('00000000-0000-4000-8000-000000000011','running'),
 ('00000000-0000-4000-8000-000000000012','running');
INSERT INTO public.ozon_fbo_replenishment_items VALUES
 ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001',12,NULL,true),
 ('00000000-0000-4000-8000-000000000022','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000002',99,NULL,true),
 ('00000000-0000-4000-8000-000000000023','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000003',7,8,true),
 ('00000000-0000-4000-8000-000000000024','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001',4,NULL,true);
UPDATE public.ozon_fbo_replenishment_items SET product_id='00000000-0000-4000-8000-000000000002'
 WHERE id='00000000-0000-4000-8000-000000000024';
UPDATE public.ozon_fbo_replenishment_items SET calculated_need=101
 WHERE id='00000000-0000-4000-8000-000000000022';
UPDATE public.ozon_fbo_replenishment_runs SET status='success';
RESET ROLE;
DO $test$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.ozon_fbo_replenishment_items
        WHERE id='00000000-0000-4000-8000-000000000021'
          AND calculated_need=12 AND calculated_need_raw=12 AND needs_supply)
       OR NOT EXISTS (SELECT 1 FROM public.ozon_fbo_replenishment_items
        WHERE id='00000000-0000-4000-8000-000000000022'
          AND calculated_need=0 AND calculated_need_raw=99 AND NOT needs_supply)
       OR NOT EXISTS (SELECT 1 FROM public.ozon_fbo_replenishment_items
        WHERE id='00000000-0000-4000-8000-000000000023'
          AND calculated_need=7 AND calculated_need_raw=8 AND needs_supply)
       OR NOT EXISTS (SELECT 1 FROM public.ozon_fbo_replenishment_items
        WHERE id='00000000-0000-4000-8000-000000000024'
          AND calculated_need=0 AND calculated_need_raw=4 AND NOT needs_supply)
    THEN RAISE EXCEPTION 'Item invariant regression'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.ozon_fbo_replenishment_runs
        WHERE id='00000000-0000-4000-8000-000000000011'
          AND status='success' AND pairs_with_need=2 AND total_need_units=19)
       OR NOT EXISTS (SELECT 1 FROM public.ozon_fbo_replenishment_runs
        WHERE id='00000000-0000-4000-8000-000000000012'
          AND status='success' AND pairs_with_need=0 AND total_need_units=0)
    THEN RAISE EXCEPTION 'Run totals regression'; END IF;
    RAISE NOTICE 'PASS: discontinued products, raw needs, positive totals and empty run';
END
$test$;
ROLLBACK;
