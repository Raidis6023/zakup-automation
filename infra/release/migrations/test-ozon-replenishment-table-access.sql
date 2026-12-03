-- Isolated restored or synthetic database only. Do not run on production.
-- No data-changing statements or sequence increments: check denied SELECT and effective grants.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL statement_timeout='30s';
SET LOCAL lock_timeout='5s';
DO $test$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() THEN RAISE EXCEPTION 'Unexpected database context'; END IF;
    IF EXISTS (SELECT 1 FROM pg_roles r CROSS JOIN (VALUES
       ('public.ozon_fbo_replenishment_runs'::regclass),
       ('public.ozon_fbo_replenishment_items'::regclass)
    ) t(oid) WHERE r.rolname IN ('anon','authenticated','authenticator')
       AND (has_table_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
         OR has_any_column_privilege(r.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
       OR EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','authenticator')
         AND has_sequence_privilege(r.oid,'public.ozon_fbo_replenishment_items_id_seq','USAGE,SELECT,UPDATE'))
    THEN RAISE EXCEPTION 'Unexpected residual client rights'; END IF;
END
$test$;
SET LOCAL ROLE anon;
DO $test$
BEGIN
    BEGIN
        PERFORM 1 FROM public.ozon_fbo_replenishment_runs LIMIT 0;
        RAISE EXCEPTION 'Unexpected run SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM 1 FROM public.ozon_fbo_replenishment_items LIMIT 0;
        RAISE EXCEPTION 'Unexpected item SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM last_value FROM public.ozon_fbo_replenishment_items_id_seq;
        RAISE EXCEPTION 'Unexpected sequence SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RAISE NOTICE 'PASS: anon denied direct table and sequence SELECT';
END
$test$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
    BEGIN
        PERFORM 1 FROM public.ozon_fbo_replenishment_runs LIMIT 0;
        RAISE EXCEPTION 'Unexpected run SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM 1 FROM public.ozon_fbo_replenishment_items LIMIT 0;
        RAISE EXCEPTION 'Unexpected item SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM last_value FROM public.ozon_fbo_replenishment_items_id_seq;
        RAISE EXCEPTION 'Unexpected sequence SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RAISE NOTICE 'PASS: authenticated denied direct table and sequence SELECT';
END
$test$;
RESET ROLE;
SET LOCAL ROLE authenticator;
DO $test$
BEGIN
    BEGIN
        PERFORM 1 FROM public.ozon_fbo_replenishment_runs LIMIT 0;
        RAISE EXCEPTION 'Unexpected run SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM 1 FROM public.ozon_fbo_replenishment_items LIMIT 0;
        RAISE EXCEPTION 'Unexpected item SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM last_value FROM public.ozon_fbo_replenishment_items_id_seq;
        RAISE EXCEPTION 'Unexpected sequence SELECT success';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RAISE NOTICE 'PASS: authenticator denied direct table and sequence SELECT';
END
$test$;
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT count(*) FROM (SELECT id FROM public.ozon_fbo_replenishment_runs LIMIT 1) r;
SELECT count(*) FROM (SELECT id FROM public.ozon_fbo_replenishment_items LIMIT 1) r;
SELECT 1 FROM public.ozon_fbo_replenishment_items_id_seq;
RESET ROLE;
ROLLBACK;
\echo PASS: service_role direct reads preserved
