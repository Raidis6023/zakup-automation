-- Imported isolated copy only. Never invoke the real calculation on production.
-- Run after the reviewed RPC and trigger ACL corrections. All DML rolls back;
-- identity sequences can advance on this disposable database.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';
DO $guard$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery()
       OR md5(pg_get_functiondef('public.run_ozon_fbo_replenishment()'::regprocedure))
          IS DISTINCT FROM 'bb09690ee19a1fb75b017a0000cff625'
       OR EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN
           ('anon','authenticated','authenticator') AND
           has_function_privilege(r.oid,'public.run_ozon_fbo_replenishment()','EXECUTE'))
       OR NOT has_function_privilege('service_role','public.run_ozon_fbo_replenishment()','EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_roles r CROSS JOIN (VALUES
           ('public.ozon_fbo_replenishment_item_before_write()'::regprocedure),
           ('public.ozon_fbo_replenishment_run_before_finish()'::regprocedure)
         ) f(oid) WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
           AND has_function_privilege(r.oid,f.oid,'EXECUTE'))
    THEN RAISE EXCEPTION 'Unexpected isolated rehearsal state'; END IF;
END
$guard$;
SELECT count(*) AS runs FROM public.ozon_fbo_replenishment_runs \gset before_
SELECT count(*) AS items FROM public.ozon_fbo_replenishment_items \gset before_
SET LOCAL ROLE anon;
DO $test$
BEGIN
    BEGIN
        PERFORM public.run_ozon_fbo_replenishment();
        RAISE EXCEPTION 'Unexpected anon RPC success';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: anon denied';
    END;
END
$test$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
    BEGIN
        PERFORM public.run_ozon_fbo_replenishment();
        RAISE EXCEPTION 'Unexpected authenticated RPC success';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: authenticated denied';
    END;
END
$test$;
RESET ROLE;
SET LOCAL ROLE authenticator;
DO $test$
BEGIN
    BEGIN
        PERFORM public.run_ozon_fbo_replenishment();
        RAISE EXCEPTION 'Unexpected authenticator RPC success';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: authenticator denied';
    END;
END
$test$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $test$
DECLARE v_id uuid; v_run record; v_stats record;
BEGIN
    v_id := public.run_ozon_fbo_replenishment();
    SELECT * INTO STRICT v_run FROM public.ozon_fbo_replenishment_runs WHERE id=v_id;
    SELECT count(*) AS pairs, count(*) FILTER (WHERE calculated_need>0) AS positive,
        coalesce(sum(calculated_need),0) AS units
    INTO v_stats FROM public.ozon_fbo_replenishment_items WHERE calculation_run_id=v_id;
    IF v_run.status IS DISTINCT FROM 'success'
       OR v_run.total_product_cluster_pairs IS DISTINCT FROM v_stats.pairs
       OR v_run.pairs_with_need IS DISTINCT FROM v_stats.positive
       OR v_run.total_need_units IS DISTINCT FROM v_stats.units
       OR EXISTS (SELECT 1 FROM public.ozon_fbo_replenishment_items i
           JOIN public.products p ON p.id=i.product_id
           WHERE i.calculation_run_id=v_id AND
             (i.calculated_need_raw IS NULL OR i.needs_supply IS DISTINCT FROM (i.calculated_need>0)
              OR (p.is_discontinued AND (i.calculated_need<>0 OR i.needs_supply))))
    THEN RAISE EXCEPTION 'Replenishment result invariant failed'; END IF;
    RAISE NOTICE 'PASS: service_role completed calculation, item/run invariants hold';
END
$test$;
RESET ROLE;
SELECT 1 / CASE WHEN count(*) = :before_runs + 1 THEN 1 ELSE 0 END
FROM public.ozon_fbo_replenishment_runs;
ROLLBACK;
SELECT 1 / CASE WHEN count(*) = :before_runs THEN 1 ELSE 0 END
FROM public.ozon_fbo_replenishment_runs;
SELECT 1 / CASE WHEN count(*) = :before_items THEN 1 ELSE 0 END
FROM public.ozon_fbo_replenishment_items;
\echo PASS: rehearsal rolled back; original counts restored
