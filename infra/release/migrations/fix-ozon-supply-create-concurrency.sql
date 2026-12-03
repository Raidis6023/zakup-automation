-- Administrative candidate. Rehearse on isolated database before production.
-- Preserve the actual reviewed routine, ACL and OID; replace only the race-prone insert.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $guard$
DECLARE
    f_oid oid := 'public.create_ozon_fbo_supply_run(uuid,bigint,bigint,text,text,text,date,date,date,date,jsonb)'::regprocedure;
    before_meta jsonb;
    before_def text;
    after_def text;
    needle constant text := E'  returning id into v_run_id;\n';
    replacement constant text := $patch$  on conflict (calculation_run_id) do nothing
  returning id into v_run_id;

  -- A competing transaction may have created the same run after our first SELECT.
  -- At READ COMMITTED this next statement sees the committed winner.
  if v_run_id is null then
    select id into strict v_run_id
    from public.ozon_fbo_supply_runs
    where calculation_run_id = p_calculation_run_id;
    return v_run_id;
  end if;
$patch$;
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() OR current_setting('server_version_num')::int < 170000
    THEN RAISE EXCEPTION 'Unexpected database context'; END IF;

    LOCK TABLE public.ozon_fbo_supply_runs, public.ozon_fbo_supply_requests
        IN SHARE ROW EXCLUSIVE MODE;

    IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='create_ozon_fbo_supply_run') <> 1
       OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=f_oid
          AND p.prosecdef AND p.provolatile='v' AND p.prokind='f'
          AND pg_get_userbyid(p.proowner)='postgres'
          AND p.proconfig=ARRAY['search_path=public']
          AND p.prorettype='uuid'::regtype
          AND md5(pg_get_functiondef(p.oid))='34e4c5225c0780602eb8794c5688fda3')
    THEN RAISE EXCEPTION 'Unexpected supply create definition'; END IF;

    IF (SELECT count(*) FROM pg_proc p CROSS JOIN LATERAL
        aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE p.oid=f_oid) <> 2
       OR (SELECT array_agg(r.rolname::text ORDER BY r.rolname::text COLLATE "C")
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        JOIN pg_roles r ON r.oid=a.grantee
        WHERE p.oid=f_oid AND a.grantor=p.proowner
          AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
        IS DISTINCT FROM ARRAY['postgres','service_role']
       OR NOT has_function_privilege('service_role',f_oid,'EXECUTE')
       OR has_function_privilege('anon',f_oid,'EXECUTE')
       OR has_function_privilege('authenticated',f_oid,'EXECUTE')
       OR has_function_privilege('authenticator',f_oid,'EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected supply create ACL'; END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_index i ON i.indexrelid=c.conindid
        JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='calculation_run_id'
        WHERE c.conrelid='public.ozon_fbo_supply_runs'::regclass
          AND c.contype='u' AND NOT c.condeferrable AND c.convalidated
          AND c.conkey=ARRAY[a.attnum] AND a.attnotnull AND NOT a.attisdropped
          AND i.indisunique AND i.indisvalid AND i.indisready AND i.indimmediate
          AND i.indpred IS NULL AND i.indexprs IS NULL
    ) THEN RAISE EXCEPTION 'Missing immediate unique calculation constraint'; END IF;

    SELECT to_jsonb(p)-'prosrc', pg_get_functiondef(p.oid)
      INTO STRICT before_meta,before_def FROM pg_proc p WHERE p.oid=f_oid;
    IF length(before_def)-length(replace(before_def,needle,'')) <> length(needle)
    THEN RAISE EXCEPTION 'Unexpected supply create patch anchor'; END IF;
    after_def := replace(before_def,needle,replacement);
    EXECUTE after_def;

    IF NOT EXISTS (
        SELECT 1 FROM pg_proc p WHERE p.oid=f_oid
        AND to_jsonb(p)-'prosrc'=before_meta
        AND pg_get_functiondef(p.oid)=after_def
    ) THEN RAISE EXCEPTION 'Unexpected supply create metadata or definition change'; END IF;
    RAISE NOTICE 'PASS: supply create conflict recovery installed, digest %',md5(after_def);
END
$guard$;
COMMIT;
