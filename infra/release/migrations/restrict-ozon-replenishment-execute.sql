-- Administrative ACL correction. Not a historical migration.
-- Rehearse on the isolated imported database before production approval.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE panda_reviewed_ozon_rpc (oid oid PRIMARY KEY, digest text NOT NULL) ON COMMIT DROP;

DO $guard$
DECLARE v_oid oid := to_regprocedure('public.run_ozon_fbo_replenishment()');
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() OR current_setting('server_version_num')::int < 170000
    THEN RAISE EXCEPTION 'Unexpected database context'; END IF;
    IF (SELECT count(*) FROM pg_roles WHERE rolname IN
        ('anon','authenticated','authenticator','service_role')) <> 4
    THEN RAISE EXCEPTION 'Missing expected roles'; END IF;
    IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='run_ozon_fbo_replenishment') <> 1
    THEN RAISE EXCEPTION 'Unexpected replenishment overloads'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=v_oid
        AND p.prokind='f' AND p.prorettype='uuid'::regtype AND NOT p.proretset
        AND p.prosecdef AND p.provolatile='v' AND pg_get_userbyid(p.proowner)='postgres'
        AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
        AND p.proconfig=ARRAY['search_path=public']
        AND md5(pg_get_functiondef(p.oid))='bb09690ee19a1fb75b017a0000cff625')
    THEN RAISE EXCEPTION 'Unexpected replenishment definition'; END IF;
    IF (SELECT array_agg(coalesce(r.rolname::text,'PUBLIC')
          ORDER BY coalesce(r.rolname::text,'PUBLIC') COLLATE "C")
        FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        LEFT JOIN pg_roles r ON r.oid=a.grantee
        WHERE p.oid=v_oid AND a.grantor=p.proowner
          AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
       IS DISTINCT FROM ARRAY['PUBLIC','anon','authenticated','postgres','service_role']::text[]
       OR (SELECT count(*) FROM pg_proc p
           CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE p.oid=v_oid) <> 5
       OR EXISTS (SELECT 1 FROM pg_roles r
           WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
             AND NOT (has_function_privilege(r.oid,v_oid,'EXECUTE')
                      AND has_schema_privilege(r.oid,'public','USAGE')))
    THEN RAISE EXCEPTION 'Unexpected original replenishment ACL'; END IF;
    INSERT INTO pg_temp.panda_reviewed_ozon_rpc VALUES (v_oid,md5(pg_get_functiondef(v_oid)));
    -- The trusted PostgREST authenticator may SET ROLE service_role by design.
    -- Client roles must not have a SET ROLE path to privileged roles.
    IF EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated')
        AND (r.rolsuper OR r.rolcreaterole OR r.rolbypassrls
             OR pg_has_role(r.oid,'postgres','SET')
             OR pg_has_role(r.oid,'service_role','SET')
             OR pg_has_role(r.oid,'authenticator','SET')
             OR pg_has_role(r.oid,'service_role','USAGE')))
    THEN RAISE EXCEPTION 'Unexpected client role membership or attributes'; END IF;
END
$guard$;

REVOKE ALL ON FUNCTION public.run_ozon_fbo_replenishment()
FROM PUBLIC, anon, authenticated, authenticator;
-- Preserve the existing direct owner and service_role grants.

DO $guard$
DECLARE v_oid oid := to_regprocedure('public.run_ozon_fbo_replenishment()');
BEGIN
    IF (SELECT array_agg(coalesce(r.rolname::text,'PUBLIC')
          ORDER BY coalesce(r.rolname::text,'PUBLIC') COLLATE "C")
        FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        LEFT JOIN pg_roles r ON r.oid=a.grantee
        WHERE p.oid=v_oid AND a.grantor=p.proowner
          AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
       IS DISTINCT FROM ARRAY['postgres','service_role']::text[]
       OR (SELECT count(*) FROM pg_proc p
           CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE p.oid=v_oid) <> 2
       OR EXISTS (SELECT 1 FROM pg_roles r
           WHERE r.rolname IN ('anon','authenticated','authenticator')
             AND has_function_privilege(r.oid,v_oid,'EXECUTE'))
       OR NOT has_function_privilege('service_role',v_oid,'EXECUTE')
       OR NOT has_schema_privilege('service_role','public','USAGE')
       OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=v_oid
           AND p.prosecdef AND pg_get_userbyid(p.proowner)='postgres'
           AND p.proconfig=ARRAY['search_path=public']
           AND md5(pg_get_functiondef(p.oid))=
               (SELECT digest FROM pg_temp.panda_reviewed_ozon_rpc WHERE oid=v_oid)))
    THEN RAISE EXCEPTION 'Replenishment ACL postcondition failed'; END IF;
    RAISE NOTICE 'PASS: replenishment RPC restricted to owner and service_role';
END
$guard$;
COMMIT;
