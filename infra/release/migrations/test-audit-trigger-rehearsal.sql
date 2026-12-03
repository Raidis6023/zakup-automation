-- Run only against an independently verified isolated database, after ACL correction.
-- No calls to marketplace services; only synthetic journal records and local DML.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $test$
DECLARE f record;
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() THEN RAISE EXCEPTION 'Unexpected database context'; END IF;
    FOR f IN SELECT * FROM (VALUES
        ('public.app_track_access_request()', '0171896147074689afa33b650ba86826', 'public.app_access_requests', 'app_audit_access_request_trigger', 21),
        ('public.app_track_sync()', '84d589f9014e0f95b019a84a499b2ff2', 'public.marketplace_daily_sync_runs', 'app_audit_marketplace_sync_trigger', 21),
        ('public.app_track_task()', 'b79f6d815f68e2a20b8d777a70a42e99', 'public.workspace_tasks', 'app_audit_task_trigger', 29),
        ('public.app_track_user_access()', 'f3ccc5a16254d46f01abad0805916a06', 'public.app_user_access', 'app_audit_user_access_trigger', 29),
        ('public.workspace_emit_task_realtime_event()', 'f1856f09be26706282f9e25c59d35cce', 'public.workspace_tasks', 'workspace_tasks_emit_realtime_event', 29)
    ) AS x(signature,digest,relation,trigger_name,trigger_type)
    LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_proc p
            WHERE p.oid=to_regprocedure(f.signature)
            AND p.prosecdef AND p.provolatile='v'
            AND p.prorettype='trigger'::regtype
            AND pg_get_userbyid(p.proowner)='postgres'
            AND p.proconfig=ARRAY['search_path=""']
            AND md5(pg_get_functiondef(p.oid))=f.digest)
           OR (SELECT count(*) FROM pg_trigger
               WHERE tgfoid=to_regprocedure(f.signature)) <> 1
           OR NOT EXISTS (SELECT 1 FROM pg_trigger t
               WHERE t.tgfoid=to_regprocedure(f.signature)
                 AND t.tgrelid=to_regclass(f.relation) AND t.tgname=f.trigger_name
                 AND t.tgtype=f.trigger_type AND t.tgenabled='O'
                 AND NOT t.tgisinternal AND t.tgnargs=0
                 AND t.tgqual IS NULL AND t.tgattr::text='')
           OR EXISTS (SELECT 1 FROM pg_roles r
               WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
                 AND has_function_privilege(r.oid,to_regprocedure(f.signature),'EXECUTE'))
        THEN RAISE EXCEPTION 'Unexpected trigger metadata/ACL: %', f.signature; END IF;
    END LOOP;
    RAISE NOTICE 'PASS: five unchanged trigger definitions and restricted ACL';
END
$test$;

-- Aggregate counts only; no existing user/business records are modified.
SELECT jsonb_build_array(
    (SELECT count(*) FROM auth.users),
    (SELECT count(*) FROM public.app_profiles),
    (SELECT count(*) FROM public.app_user_access),
    (SELECT count(*) FROM public.app_access_requests),
    (SELECT count(*) FROM public.workspace_tasks),
    (SELECT count(*) FROM public.marketplace_daily_sync_runs),
    (SELECT count(*) FROM public.app_audit_events),
    (SELECT count(*) FROM public.app_notifications),
    (SELECT count(*) FROM public.workspace_task_events)
)::text AS before_counts \gset

DO $test$
DECLARE
    v_actor uuid;
    v_employee uuid := gen_random_uuid();
    v_email text := 'panda-audit-'||v_employee||'@example.invalid';
    v_request uuid;
BEGIN
    SELECT user_id INTO STRICT v_actor FROM public.app_user_access
    WHERE admin_level='senior_admin' AND is_blocked IS FALSE
    ORDER BY user_id LIMIT 1;

    INSERT INTO auth.users(id,email,aud,role,created_at,updated_at,raw_user_meta_data)
    VALUES(v_employee,v_email,'authenticated','authenticated',now(),now(),
        '{"first_name":"Audit","last_name":"Fixture"}');
    IF NOT EXISTS (SELECT 1 FROM public.app_user_access
        WHERE user_id=v_employee AND admin_level='none' AND is_blocked IS FALSE)
    THEN RAISE EXCEPTION 'Auth lifecycle failed'; END IF;

    PERFORM public.app_submit_access_request('Test','Audit',
        'panda-request-'||v_employee||'@example.invalid',NULL,NULL);
    SELECT id INTO STRICT v_request FROM public.app_access_requests
        WHERE email='panda-request-'||v_employee||'@example.invalid' AND status='pending';

    PERFORM set_config('panda_test.actor',v_actor::text,true);
    PERFORM set_config('panda_test.employee',v_employee::text,true);
    PERFORM set_config('panda_test.request',v_request::text,true);
    PERFORM set_config('panda_test.task',gen_random_uuid()::text,true);
    PERFORM set_config('panda_test.events_before',
        (SELECT coalesce(max(id),0)::text FROM public.workspace_task_events),true);
    RAISE NOTICE 'PASS: synthetic account and access request';
END
$test$;

SET LOCAL ROLE service_role;
DO $test$
DECLARE
    v_actor uuid := current_setting('panda_test.actor')::uuid;
    v_employee uuid := current_setting('panda_test.employee')::uuid;
    v_request uuid := current_setting('panda_test.request')::uuid;
    v_task uuid := current_setting('panda_test.task')::uuid;
    v_sync text;
BEGIN
    UPDATE public.app_user_access SET system_role='procurement' WHERE user_id=v_employee;
    IF NOT FOUND THEN RAISE EXCEPTION 'Fixture access missing'; END IF;
    UPDATE public.app_access_requests
        SET status='approved',assigned_system_role='procurement',
            reviewed_by=v_actor,reviewed_at=now()
        WHERE id=v_request AND status='pending';
    IF NOT FOUND THEN RAISE EXCEPTION 'Fixture request missing'; END IF;

    INSERT INTO public.workspace_tasks(id,title,urgency,created_by,created_department,target_department,status)
    VALUES(v_task,'Synthetic audit task','current',v_actor,'admin','procurement','not_started');
    UPDATE public.workspace_tasks SET title='Synthetic audit task updated' WHERE id=v_task;
    IF NOT FOUND THEN RAISE EXCEPTION 'Fixture task missing'; END IF;
    DELETE FROM public.workspace_tasks WHERE id=v_task;
    IF NOT FOUND THEN RAISE EXCEPTION 'Fixture task deletion failed'; END IF;

    INSERT INTO public.marketplace_daily_sync_runs(marketplace,status,details)
    VALUES('yandex_market','running','{"synthetic_rehearsal":true}'::jsonb)
    RETURNING id::text INTO v_sync;
    UPDATE public.marketplace_daily_sync_runs
        SET status='failed',finished_at=now(),duration_ms=0,failed_step='ci_rehearsal'
        WHERE id::text=v_sync;
    IF NOT FOUND THEN RAISE EXCEPTION 'Fixture sync missing'; END IF;
    PERFORM set_config('panda_test.sync',v_sync,true);
    RAISE NOTICE 'PASS: ordinary service_role DML with restricted trigger EXECUTE';
END
$test$;
RESET ROLE;

DO $test$
DECLARE
    v_actor uuid := current_setting('panda_test.actor')::uuid;
    v_employee uuid := current_setting('panda_test.employee')::uuid;
    v_request uuid := current_setting('panda_test.request')::uuid;
    v_task uuid := current_setting('panda_test.task')::uuid;
    v_sync text := current_setting('panda_test.sync');
BEGIN
    IF (SELECT count(*) FROM public.app_audit_events
        WHERE module='admin' AND object_type='employee' AND object_id=v_employee::text
          AND action IN ('insert','update')) <> 2
       OR (SELECT count(*) FROM public.app_audit_events
        WHERE module='admin' AND object_type='access_request' AND object_id=v_request::text
          AND action IN ('access_request_insert','access_request_update')) <> 2
       OR (SELECT count(*) FROM public.app_audit_events
        WHERE module='tasks' AND object_type='task' AND object_id=v_task::text
          AND action IN ('insert','update','delete')) <> 3
       OR (SELECT count(*) FROM public.app_audit_events
        WHERE module='sync' AND object_type='marketplace_sync' AND object_id=v_sync
          AND action='sync_state') <> 2
       OR NOT EXISTS (SELECT 1 FROM public.app_audit_events
        WHERE module='sync' AND object_type='marketplace_sync' AND object_id=v_sync
          AND result='error' AND new_data->>'status'='failed')
    THEN RAISE EXCEPTION 'Audit events missing or unexpected'; END IF;
    RAISE NOTICE 'PASS: audit events for access, requests, tasks and synchronization';

    IF NOT EXISTS (SELECT 1 FROM public.app_notifications
        WHERE recipient_id=v_employee AND kind='access_changed'
          AND dedupe_key LIKE 'access:'||v_employee::text||':%')
       OR NOT EXISTS (SELECT 1 FROM public.app_notifications
        WHERE recipient_id=v_actor AND kind='access_request'
          AND dedupe_key='access:request:'||v_request::text)
       OR NOT EXISTS (SELECT 1 FROM public.app_notifications
        WHERE recipient_id=v_employee AND kind='task_created'
          AND dedupe_key='task:new:'||v_task::text)
       OR NOT EXISTS (SELECT 1 FROM public.app_notifications
        WHERE recipient_id=v_actor AND kind='sync_failure'
          AND dedupe_key='sync:'||v_sync||':failed')
    THEN RAISE EXCEPTION 'Expected notifications missing'; END IF;
    RAISE NOTICE 'PASS: access, request, task and sync notifications';

    IF (SELECT array_agg(event_type ORDER BY id) FROM public.workspace_task_events
        WHERE id>current_setting('panda_test.events_before')::bigint)
        IS DISTINCT FROM ARRAY['INSERT','UPDATE','DELETE']::text[]
    THEN RAISE EXCEPTION 'Realtime event sequence mismatch'; END IF;
    RAISE NOTICE 'PASS: Realtime event rows INSERT/UPDATE/DELETE';
END
$test$;

ROLLBACK;
BEGIN READ ONLY;
SELECT 1 / (
    jsonb_build_array(
        (SELECT count(*) FROM auth.users),
        (SELECT count(*) FROM public.app_profiles),
        (SELECT count(*) FROM public.app_user_access),
        (SELECT count(*) FROM public.app_access_requests),
        (SELECT count(*) FROM public.workspace_tasks),
        (SELECT count(*) FROM public.marketplace_daily_sync_runs),
        (SELECT count(*) FROM public.app_audit_events),
        (SELECT count(*) FROM public.app_notifications),
        (SELECT count(*) FROM public.workspace_task_events)
    ) = :'before_counts'::jsonb
)::integer AS rollback_verified;
COMMIT;
\echo PASS: audit trigger rehearsal completed and fixtures rolled back
