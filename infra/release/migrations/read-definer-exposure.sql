-- Read-only catalogue inventory. Never executes an inventoried function.
-- No function bodies, argument defaults, trigger arguments or data rows emitted.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() THEN
        RAISE EXCEPTION 'Unexpected database context';
    END IF;
    IF (SELECT count(*) FROM pg_roles WHERE rolname IN
        ('anon','authenticated','authenticator','service_role')) <> 4
    THEN RAISE EXCEPTION 'Missing expected application roles'; END IF;
END
$guard$;

WITH app_roles AS (
    SELECT oid, rolname, rolbypassrls,
           has_database_privilege(oid, current_database(), 'TEMP') AS temp,
           has_database_privilege(oid, current_database(), 'CREATE') AS create_schema
    FROM pg_roles
    WHERE rolname IN ('anon','authenticated','authenticator','service_role')
),
fn AS MATERIALIZED (
    SELECT p.oid, p.pronamespace, p.proowner, p.proacl,
           n.nspname AS schema, p.oid::regprocedure::text AS signature,
           owner.rolname AS owner, owner.rolsuper AS owner_superuser,
           owner.rolbypassrls AS owner_bypassrls,
           p.prokind AS kind, p.provolatile AS volatility,
           format_type(p.prorettype,NULL) AS result_type,
           p.prorettype = 'trigger'::regtype AS is_trigger,
           p.prorettype = 'event_trigger'::regtype AS is_event_trigger,
           ARRAY(SELECT cfg FROM unnest(p.proconfig) cfg
                 WHERE cfg LIKE 'search_path=%') AS search_path,
           md5(pg_get_functiondef(p.oid)) AS definition_digest,
           -- Lexical hints, not proof of authorization or mutation.
           p.prosrc ~* '\m(insert|update|delete|truncate|merge|execute|call|grant|revoke|alter|drop|create)\M'
               AS possible_write,
           p.prosrc ~* '\mauth\s*\.\s*uid\s*\(' AS mentions_auth_uid,
           p.prosrc ~* '\mis_blocked\M' AS mentions_blocking,
           p.prosrc ~* '\m(admin_level|system_role|category_marketplace)\M' AS mentions_access_role,
           p.prosrc ~* '\m(vault|decrypted_secrets)\M' AS mentions_vault
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles owner ON owner.oid=p.proowner
    WHERE p.prosecdef AND p.prokind IN ('f','p')
      AND n.nspname NOT IN ('pg_catalog','information_schema')
      AND n.nspname !~ '^pg_'
),
exposure AS (
    SELECT f.oid, r.rolname AS role,
           has_function_privilege(r.oid,f.oid,'EXECUTE') AS execute,
           has_schema_privilege(r.oid,f.pronamespace,'USAGE') AS schema_usage,
           has_schema_privilege(r.oid,f.pronamespace,'CREATE') AS schema_create,
           f.is_trigger AND r.temp
             AND has_schema_privilege(r.oid,f.pronamespace,'USAGE')
             AND has_function_privilege(r.oid,f.oid,'EXECUTE')
             AS temp_trigger_candidate
    FROM fn f CROSS JOIN app_roles r
),
inventory AS (
    SELECT f.signature, f.schema, f.owner, f.owner_superuser, f.owner_bypassrls,
           f.kind, f.volatility, f.result_type, f.is_trigger, f.is_event_trigger,
           f.search_path, f.definition_digest, f.possible_write,
           f.mentions_auth_uid, f.mentions_blocking, f.mentions_access_role, f.mentions_vault,
           EXISTS (SELECT 1 FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
                   WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute,
           (SELECT jsonb_object_agg(e.role,to_jsonb(e)-'oid'-'role')
            FROM exposure e WHERE e.oid=f.oid) AS roles,
           coalesce((SELECT jsonb_agg(jsonb_build_object(
               'relation', t.tgrelid::regclass::text,
               'name', t.tgname, 'enabled', t.tgenabled,
               'internal', t.tgisinternal, 'digest', md5(pg_get_triggerdef(t.oid)),
               'table_trigger_roles', ARRAY(SELECT r.rolname FROM app_roles r
                   WHERE has_table_privilege(r.oid,t.tgrelid,'TRIGGER')
                   ORDER BY r.rolname)
           ) ORDER BY t.tgrelid::regclass::text,t.tgname)
           FROM pg_trigger t WHERE t.tgfoid=f.oid), '[]'::jsonb) AS triggers,
           coalesce((SELECT jsonb_agg(jsonb_build_object(
               'name', e.evtname, 'event', e.evtevent, 'enabled', e.evtenabled
           ) ORDER BY e.evtname)
           FROM pg_event_trigger e WHERE e.evtfoid=f.oid), '[]'::jsonb) AS event_triggers
    FROM fn f
)
SELECT jsonb_build_object(
    'application_roles', (SELECT jsonb_agg(to_jsonb(r)-'oid' ORDER BY r.rolname)
                          FROM app_roles r),
    'counts', (SELECT jsonb_build_object(
        'definers',count(*),
        'public_definers',count(*) FILTER (WHERE schema='public'),
        'anon_executable',count(*) FILTER (WHERE (roles->'anon'->>'execute')::boolean),
        'anon_public_executable',count(*) FILTER (WHERE schema='public'
            AND (roles->'anon'->>'execute')::boolean),
        'anon_public_write_candidates',count(*) FILTER (WHERE schema IN ('public','graphql_public')
            AND NOT is_trigger AND NOT is_event_trigger AND possible_write
            AND (roles->'anon'->>'execute')::boolean
            AND (roles->'anon'->>'schema_usage')::boolean),
        'anon_temp_trigger_candidates',count(*) FILTER (WHERE (roles->'anon'->>'temp_trigger_candidate')::boolean),
        'authenticated_temp_trigger_candidates',count(*) FILTER (WHERE (roles->'authenticated'->>'temp_trigger_candidate')::boolean)
    ) FROM inventory),
    'functions', coalesce((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.schema,i.signature)
                           FROM inventory i),'[]'::jsonb)
);
COMMIT;
