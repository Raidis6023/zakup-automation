-- Administrative ACL correction, not a historical migration.
-- Rehearse on isolated copy; apply only under operator deployment lock.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL statement_timeout='30s';
SET LOCAL lock_timeout='5s';

DO $guard$
DECLARE
    f record;
    stage integer;
    v_oid oid;
    expected_roles text[];
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() OR current_setting('server_version_num')::int < 170000
    THEN RAISE EXCEPTION 'Unexpected database context'; END IF;
    IF (SELECT count(*) FROM pg_roles WHERE rolname IN
        ('anon','authenticated','authenticator','service_role')) <> 4
       OR EXISTS (SELECT 1 FROM pg_roles r WHERE rolname IN ('anon','authenticated')
          AND (r.rolsuper OR r.rolcreaterole OR r.rolbypassrls
               OR pg_has_role(r.oid,'postgres','SET')
               OR pg_has_role(r.oid,'service_role','SET')
               OR pg_has_role(r.oid,'authenticator','SET')
               OR pg_has_role(r.oid,'service_role','USAGE')))
    THEN RAISE EXCEPTION 'Unexpected client roles'; END IF;
    -- The reviewed production audit found no matching job. Do not silently
    -- disable an existing job or enable the missing schedule.
    IF to_regclass('cron.job') IS NULL THEN
        RAISE EXCEPTION 'Missing cron catalogue';
    END IF;
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='app-personal-notes-v1'
               OR command ILIKE '%app_emit_due_reminders%')
    THEN RAISE EXCEPTION 'Unexpected reminder cron job'; END IF;

    FOR stage IN 0..1 LOOP
        expected_roles := CASE WHEN stage=0
            THEN ARRAY['anon','authenticated','postgres','service_role']
            ELSE ARRAY['postgres','service_role'] END;
        FOR f IN SELECT * FROM (VALUES
            ('app_emit_due_reminders','public.app_emit_due_reminders()','f7ba42a16b35802cb6430f4e55bb7da5','search_path=""'),
            ('claim_next_ozon_fbo_supply_request','public.claim_next_ozon_fbo_supply_request(uuid)','eed4ea13f9ac3d7bab2b0b17d8281282','search_path=public'),
            ('create_ozon_fbo_supply_run','public.create_ozon_fbo_supply_run(uuid,bigint,bigint,text,text,text,date,date,date,date,jsonb)','34e4c5225c0780602eb8794c5688fda3','search_path=public')
        ) x(name,signature,digest,config)
        LOOP
            v_oid := to_regprocedure(f.signature);
            IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                WHERE n.nspname='public' AND p.proname=f.name) <> 1
            THEN RAISE EXCEPTION 'Unexpected RPC overloads: %',f.name; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=v_oid
                AND p.prokind='f' AND p.prosecdef AND p.provolatile='v'
                AND pg_get_userbyid(p.proowner)='postgres'
                AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
                AND p.proconfig=ARRAY[f.config]
                AND md5(pg_get_functiondef(p.oid))=f.digest)
            THEN RAISE EXCEPTION 'Unexpected RPC definition: %',f.name; END IF;
            IF (SELECT count(*) FROM pg_proc p CROSS JOIN LATERAL
                   aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                   WHERE p.oid=v_oid) <> cardinality(expected_roles)
               OR (SELECT array_agg(r.rolname::text ORDER BY r.rolname::text COLLATE "C")
                   FROM pg_proc p CROSS JOIN LATERAL
                       aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                   JOIN pg_roles r ON r.oid=a.grantee
                   WHERE p.oid=v_oid AND a.grantor=p.proowner
                     AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
                   IS DISTINCT FROM expected_roles
               OR EXISTS (SELECT 1 FROM pg_roles r
                   WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
                     AND (has_function_privilege(r.oid,v_oid,'EXECUTE')
                       IS DISTINCT FROM (r.rolname::text=ANY(expected_roles))
                          OR NOT has_schema_privilege(r.oid,'public','USAGE')))
            THEN RAISE EXCEPTION 'Unexpected RPC ACL at stage %: %',stage,f.name; END IF;
        END LOOP;
        IF stage=0 THEN
            REVOKE ALL ON FUNCTION public.app_emit_due_reminders(),
                public.claim_next_ozon_fbo_supply_request(uuid),
                public.create_ozon_fbo_supply_run(uuid,bigint,bigint,text,text,text,date,date,date,date,jsonb)
                FROM PUBLIC,anon,authenticated,authenticator;
        END IF;
    END LOOP;
    RAISE NOTICE 'PASS: three RPCs restricted to postgres and service_role';
END
$guard$;
COMMIT;
