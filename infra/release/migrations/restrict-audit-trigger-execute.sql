-- Administrative ACL correction, not an historical migration.
-- Existing trigger definitions and routines are preserved. Apply only after
-- isolated rehearsal under the operator's shared deployment lock.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() THEN
        RAISE EXCEPTION 'Unexpected database context';
    END IF;
END
$guard$;

LOCK TABLE public.app_access_requests, public.app_user_access,
    public.marketplace_daily_sync_runs, public.workspace_tasks
    IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE panda_reviewed_audit_triggers (
    signature text PRIMARY KEY, digest text NOT NULL,
    relation text NOT NULL, trigger_name text NOT NULL,
    trigger_type integer NOT NULL, public_execute boolean NOT NULL
) ON COMMIT DROP;

INSERT INTO pg_temp.panda_reviewed_audit_triggers VALUES
        ('public.app_track_access_request()', '0171896147074689afa33b650ba86826', 'public.app_access_requests', 'app_audit_access_request_trigger', 21, false),
        ('public.app_track_sync()', '84d589f9014e0f95b019a84a499b2ff2', 'public.marketplace_daily_sync_runs', 'app_audit_marketplace_sync_trigger', 21, false),
        ('public.app_track_task()', 'b79f6d815f68e2a20b8d777a70a42e99', 'public.workspace_tasks', 'app_audit_task_trigger', 29, false),
        ('public.app_track_user_access()', 'f3ccc5a16254d46f01abad0805916a06', 'public.app_user_access', 'app_audit_user_access_trigger', 29, false),
        ('public.workspace_emit_task_realtime_event()', 'f1856f09be26706282f9e25c59d35cce', 'public.workspace_tasks', 'workspace_tasks_emit_realtime_event', 29, true);

DO $guard$
DECLARE
    f record;
    v_oid oid;
BEGIN
    FOR f IN SELECT * FROM pg_temp.panda_reviewed_audit_triggers
    LOOP
        v_oid := to_regprocedure(f.signature);
        IF NOT EXISTS (
            SELECT 1 FROM pg_proc p
            WHERE p.oid=v_oid AND p.prosecdef AND p.provolatile='v'
              AND p.prorettype='trigger'::regtype
              AND pg_get_userbyid(p.proowner)='postgres'
              AND p.proconfig=ARRAY['search_path=""']
              AND md5(pg_get_functiondef(p.oid))=f.digest
        ) THEN RAISE EXCEPTION 'Unexpected function: %', f.signature; END IF;
        IF (SELECT count(*) FROM pg_trigger WHERE tgfoid=v_oid) <> 1
           OR NOT EXISTS (
                SELECT 1 FROM pg_trigger t
                WHERE t.tgfoid=v_oid AND NOT t.tgisinternal
                  AND t.tgrelid=to_regclass(f.relation)
                  AND t.tgname=f.trigger_name AND t.tgtype=f.trigger_type
                  AND t.tgenabled='O' AND t.tgnargs=0
                  AND t.tgqual IS NULL AND t.tgattr::text=''
           ) THEN RAISE EXCEPTION 'Unexpected trigger binding: %', f.signature; END IF;

        IF EXISTS (
            SELECT 1 FROM pg_proc p
            CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE p.oid=v_oid AND a.grantee<>p.proowner
              AND (a.grantor<>p.proowner OR a.is_grantable
                OR (a.grantee<>0 AND NOT EXISTS (
                    SELECT 1 FROM pg_roles r WHERE r.oid=a.grantee
                    AND r.rolname IN ('anon','authenticated','authenticator','service_role')
                )))
        ) THEN RAISE EXCEPTION 'Unexpected ACL grant: %', f.signature; END IF;
        IF f.public_execute IS DISTINCT FROM EXISTS (
            SELECT 1 FROM pg_proc p
            CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE p.oid=v_oid AND a.grantee=0 AND a.privilege_type='EXECUTE'
        ) OR NOT has_function_privilege('anon',v_oid,'EXECUTE')
          OR NOT has_function_privilege('authenticated',v_oid,'EXECUTE')
          OR NOT has_function_privilege('service_role',v_oid,'EXECUTE')
          OR has_function_privilege('authenticator',v_oid,'EXECUTE') IS DISTINCT FROM f.public_execute
        THEN RAISE EXCEPTION 'Unexpected effective ACL: %', f.signature; END IF;
    END LOOP;
END
$guard$;

REVOKE ALL ON FUNCTION
    public.app_track_access_request(),
    public.app_track_sync(),
    public.app_track_task(),
    public.app_track_user_access(),
    public.workspace_emit_task_realtime_event()
FROM PUBLIC, anon, authenticated, authenticator, service_role;

DO $guard$
DECLARE f record;
BEGIN
    FOR f IN SELECT * FROM pg_temp.panda_reviewed_audit_triggers
    LOOP
        IF md5(pg_get_functiondef(to_regprocedure(f.signature))) IS DISTINCT FROM f.digest
           OR EXISTS (
               SELECT 1 FROM pg_proc p
               CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
               WHERE p.oid=to_regprocedure(f.signature) AND a.grantee<>p.proowner
           ) OR EXISTS (
               SELECT 1 FROM pg_roles r
               WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
                 AND has_function_privilege(r.oid,to_regprocedure(f.signature),'EXECUTE')
           )
        THEN RAISE EXCEPTION 'Postcondition failed: %', f.signature; END IF;
        RAISE NOTICE 'PASS: owner-only trigger function %', f.signature;
    END LOOP;
END
$guard$;
COMMIT;
