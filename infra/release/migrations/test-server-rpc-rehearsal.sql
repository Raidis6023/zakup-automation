-- Isolated restored/CI database only. Never invoke on production.
-- No calls to marketplace APIs; the entire fixture transaction is rolled back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL statement_timeout='60s';
SET LOCAL lock_timeout='5s';
DO $test$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres' OR pg_is_in_recovery()
    THEN RAISE EXCEPTION 'Unexpected database context'; END IF;
    IF EXISTS (SELECT 1 FROM pg_roles r CROSS JOIN (VALUES
        ('public.app_emit_due_reminders()'::regprocedure),
        ('public.claim_next_ozon_fbo_supply_request(uuid)'::regprocedure),
        ('public.create_ozon_fbo_supply_run(uuid,bigint,bigint,text,text,text,date,date,date,date,jsonb)'::regprocedure)
    ) f(oid) WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
        AND has_function_privilege(r.oid,f.oid,'EXECUTE') IS DISTINCT FROM (r.rolname='service_role'))
    THEN RAISE EXCEPTION 'Unexpected RPC rights'; END IF;
END
$test$;
SELECT jsonb_build_array(
    (SELECT count(*) FROM public.workspace_task_notes),
    (SELECT count(*) FROM public.app_notifications),
    (SELECT count(*) FROM public.ozon_fbo_replenishment_runs),
    (SELECT count(*) FROM public.ozon_fbo_replenishment_items),
    (SELECT count(*) FROM public.ozon_fbo_supply_runs),
    (SELECT count(*) FROM public.ozon_fbo_supply_requests)
)::text AS before_counts \gset

DO $test$
DECLARE v_user uuid; v_note uuid := gen_random_uuid(); v_future uuid := gen_random_uuid(); v_completed uuid := gen_random_uuid();
BEGIN
    SELECT a.user_id INTO STRICT v_user FROM public.app_user_access a
    JOIN public.app_profiles p ON p.id=a.user_id WHERE a.is_blocked=false
    ORDER BY a.user_id LIMIT 1;
    INSERT INTO public.workspace_task_notes(id,owner_id,title,urgency,remind_at,status) VALUES
        (v_note,v_user,'Synthetic due note','urgent',now()-interval '1 minute','not_started'),
        (v_future,v_user,'Synthetic future note','current',now()+interval '1 day','not_started'),
        (v_completed,v_user,'Synthetic completed note','current',now()-interval '1 minute','completed');
    PERFORM set_config('panda_test.due',v_note::text,true);
    PERFORM set_config('panda_test.future',v_future::text,true);
    PERFORM set_config('panda_test.completed',v_completed::text,true);
    PERFORM set_config('panda_test.note_owner',v_user::text,true);
END
$test$;

SET LOCAL ROLE anon;
DO $test$
BEGIN
    BEGIN
        PERFORM public.app_emit_due_reminders();
        RAISE EXCEPTION 'Unexpected reminder execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM public.claim_next_ozon_fbo_supply_request(NULL::uuid);
        RAISE EXCEPTION 'Unexpected claim execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM public.create_ozon_fbo_supply_run(NULL::uuid,NULL::bigint,NULL::bigint,NULL::text,NULL::text,NULL::text,NULL::date,NULL::date,NULL::date,NULL::date,NULL::jsonb);
        RAISE EXCEPTION 'Unexpected create execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RAISE NOTICE 'PASS: anon denied all three RPCs';
END
$test$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
    BEGIN
        PERFORM public.app_emit_due_reminders();
        RAISE EXCEPTION 'Unexpected reminder execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM public.claim_next_ozon_fbo_supply_request(NULL::uuid);
        RAISE EXCEPTION 'Unexpected claim execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM public.create_ozon_fbo_supply_run(NULL::uuid,NULL::bigint,NULL::bigint,NULL::text,NULL::text,NULL::text,NULL::date,NULL::date,NULL::date,NULL::date,NULL::jsonb);
        RAISE EXCEPTION 'Unexpected create execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RAISE NOTICE 'PASS: authenticated denied all three RPCs';
END
$test$;
RESET ROLE;
SET LOCAL ROLE authenticator;
DO $test$
BEGIN
    BEGIN
        PERFORM public.app_emit_due_reminders();
        RAISE EXCEPTION 'Unexpected reminder execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM public.claim_next_ozon_fbo_supply_request(NULL::uuid);
        RAISE EXCEPTION 'Unexpected claim execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
        PERFORM public.create_ozon_fbo_supply_run(NULL::uuid,NULL::bigint,NULL::bigint,NULL::text,NULL::text,NULL::text,NULL::date,NULL::date,NULL::date,NULL::date,NULL::jsonb);
        RAISE EXCEPTION 'Unexpected create execution';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RAISE NOTICE 'PASS: authenticator denied all three RPCs';
END
$test$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
    v_calc uuid;
    v_run uuid;
    v_again uuid;
    v_claim public.ozon_fbo_supply_requests%ROWTYPE;
    v_plan jsonb := '[{"macrolocal_cluster_id":1,"cluster_type":"CLUSTER_TYPE_OZON","items":[{"sku":1,"quantity":3}]},{"macrolocal_cluster_id":2,"cluster_type":"CLUSTER_TYPE_OZON","items":[{"sku":2,"quantity":4}]}]'::jsonb;
BEGIN
    PERFORM public.app_emit_due_reminders();
    IF public.app_emit_due_reminders() <> 0 THEN RAISE EXCEPTION 'Reminder deduplication failed'; END IF;
    -- A new calculation guarantees no conflict with existing supply runs.
    v_calc := public.run_ozon_fbo_replenishment();
    v_run := public.create_ozon_fbo_supply_run(v_calc,1,1,'SYNTHETIC','Fixture','Fixture',current_date,current_date,current_date,current_date+1,v_plan);
    v_again := public.create_ozon_fbo_supply_run(v_calc,1,1,'SYNTHETIC','Fixture','Fixture',current_date,current_date,current_date,current_date+1,v_plan);
    IF v_run IS NULL OR v_again IS DISTINCT FROM v_run
       OR (SELECT count(*) FROM public.ozon_fbo_supply_requests WHERE supply_run_id=v_run) <> 2
       OR NOT EXISTS (SELECT 1 FROM public.ozon_fbo_supply_runs WHERE id=v_run AND total_clusters=2 AND total_units=7)
    THEN RAISE EXCEPTION 'Supply create or idempotency failed'; END IF;
    SELECT * INTO STRICT v_claim FROM public.claim_next_ozon_fbo_supply_request(v_run);
    IF v_claim.macrolocal_cluster_id<>1 OR NOT v_claim.is_processing OR v_claim.attempts<>1
    THEN RAISE EXCEPTION 'First claim failed'; END IF;
    SELECT * INTO STRICT v_claim FROM public.claim_next_ozon_fbo_supply_request(v_run);
    IF v_claim.macrolocal_cluster_id<>2 OR NOT v_claim.is_processing OR v_claim.attempts<>1
    THEN RAISE EXCEPTION 'Second claim failed'; END IF;
    IF EXISTS (SELECT 1 FROM public.claim_next_ozon_fbo_supply_request(v_run))
    THEN RAISE EXCEPTION 'Already processing requests returned'; END IF;
    UPDATE public.ozon_fbo_supply_requests SET processing_started_at=now()-interval '4 minutes'
    WHERE supply_run_id=v_run AND macrolocal_cluster_id=1;
    SELECT * INTO STRICT v_claim FROM public.claim_next_ozon_fbo_supply_request(v_run);
    IF v_claim.macrolocal_cluster_id<>1 OR v_claim.attempts<>2 OR NOT v_claim.is_processing
    THEN RAISE EXCEPTION 'Stale claim recovery failed'; END IF;
    RAISE NOTICE 'PASS: service_role supply create, repeat, claim, exclusion and stale retry';
END
$test$;
RESET ROLE;
DO $test$
BEGIN
    IF (SELECT count(*) FROM public.app_notifications
        WHERE recipient_id=current_setting('panda_test.note_owner')::uuid
          AND kind='note_reminder' AND severity='warning'
          AND dedupe_key LIKE 'note:due:'||current_setting('panda_test.due')||':%') <> 1
       OR EXISTS (SELECT 1 FROM public.app_notifications
          WHERE dedupe_key LIKE 'note:due:'||current_setting('panda_test.future')||':%'
             OR dedupe_key LIKE 'note:due:'||current_setting('panda_test.completed')||':%')
    THEN RAISE EXCEPTION 'Reminder fixture mismatch'; END IF;
    RAISE NOTICE 'PASS: due note notification, future/completed excluded, deduplication';
END
$test$;
ROLLBACK;
BEGIN READ ONLY;
SELECT 1/(jsonb_build_array(
    (SELECT count(*) FROM public.workspace_task_notes),
    (SELECT count(*) FROM public.app_notifications),
    (SELECT count(*) FROM public.ozon_fbo_replenishment_runs),
    (SELECT count(*) FROM public.ozon_fbo_replenishment_items),
    (SELECT count(*) FROM public.ozon_fbo_supply_runs),
    (SELECT count(*) FROM public.ozon_fbo_supply_requests)
) = :'before_counts'::jsonb)::integer AS rollback_verified;
COMMIT;
\echo PASS: server RPC rehearsal rolled back
