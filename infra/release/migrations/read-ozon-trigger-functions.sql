-- Read-only catalogue export of application triggers related to Ozon.
-- Match is based on relation name, trigger name, function name or function source.
-- Includes function definitions because the Ozon routines are not tracked in Git.
-- Does not invoke functions or read application table rows. Redirect stdout to a root-only file:
-- function bodies may contain literals that require review before sharing.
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
    IF (SELECT count(*) FROM pg_roles
        WHERE rolname IN ('anon','authenticated','authenticator','service_role')) <> 4 THEN
        RAISE EXCEPTION 'Missing expected application roles';
    END IF;
END
$guard$;

WITH app_relations AS MATERIALIZED (
    SELECT c.oid, n.nspname, c.relname, c.relkind,
           pg_get_userbyid(c.relowner) AS owner,
           c.relrowsecurity AS row_security,
           c.relforcerowsecurity AS force_row_security
    FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema')
      AND n.nspname !~ '^pg_'
      AND c.relkind IN ('r','p','v','m','f')
),
trigger_rows AS MATERIALIZED (
    SELECT r.oid AS relation_oid, r.nspname, r.relname,
           t.oid AS trigger_oid, t.tgname, t.tgenabled, t.tgisinternal,
           pg_get_triggerdef(t.oid,true) AS trigger_definition,
           p.oid AS function_oid,
           array_remove(ARRAY[
               CASE WHEN r.relname ILIKE '%ozon%' THEN 'relation_name' END,
               CASE WHEN t.tgname ILIKE '%ozon%' THEN 'trigger_name' END,
               CASE WHEN p.proname ILIKE '%ozon%' THEN 'function_name' END,
               CASE WHEN p.prosrc ILIKE '%ozon%' THEN 'function_source' END
           ],NULL) AS match_reasons
    FROM app_relations r
    JOIN pg_trigger t ON t.tgrelid=r.oid
    JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE NOT t.tgisinternal
      AND (r.relname ILIKE '%ozon%'
        OR t.tgname ILIKE '%ozon%'
        OR p.proname ILIKE '%ozon%'
        OR p.prosrc ILIKE '%ozon%')
),
reported_relations AS MATERIALIZED (
    SELECT r.oid,r.nspname,r.relname,r.relkind,r.owner,
           r.row_security,r.force_row_security
    FROM app_relations r
    WHERE r.relname ILIKE '%ozon%'
    UNION
    SELECT r.oid,r.nspname,r.relname,r.relkind,r.owner,
           r.row_security,r.force_row_security
    FROM app_relations r
    JOIN trigger_rows t ON t.relation_oid=r.oid
),
trigger_functions AS MATERIALIZED (
    SELECT DISTINCT p.oid
    FROM trigger_rows t
    JOIN pg_proc p ON p.oid=t.function_oid
)
SELECT jsonb_build_object(
    'relations',
    coalesce((
        SELECT jsonb_agg(jsonb_build_object(
            'schema',r.nspname,
            'name',r.relname,
            'kind',r.relkind,
            'owner',r.owner,
            'row_security',r.row_security,
            'force_row_security',r.force_row_security
        ) ORDER BY r.nspname,r.relname)
        FROM reported_relations r
    ),'[]'::jsonb),
    'trigger_count',
    (SELECT count(*) FROM trigger_rows),
    'functions',
    coalesce((
        SELECT jsonb_agg(jsonb_build_object(
            'schema',n.nspname,
            'signature',p.oid::regprocedure::text,
            'definition_digest',md5(pg_get_functiondef(p.oid)),
            'definition',pg_get_functiondef(p.oid),
            'owner',pg_get_userbyid(p.proowner),
            'security_definer',p.prosecdef,
            'language',l.lanname,
            'volatility',p.provolatile,
            'return_type',format_type(p.prorettype,NULL),
            'config',coalesce(to_jsonb(p.proconfig),'[]'::jsonb),
            'acl',coalesce((
                SELECT jsonb_agg(jsonb_build_object(
                    'grantee',coalesce(grantee.rolname,'PUBLIC'),
                    'grantor',grantor.rolname,
                    'privilege',a.privilege_type,
                    'grantable',a.is_grantable
                ) ORDER BY coalesce(grantee.rolname,'PUBLIC'),a.privilege_type)
                FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                LEFT JOIN pg_roles grantee ON grantee.oid=a.grantee
                LEFT JOIN pg_roles grantor ON grantor.oid=a.grantor
            ),'[]'::jsonb),
            'effective_execute',(
                SELECT jsonb_object_agg(r.rolname,
                    has_function_privilege(r.oid,p.oid,'EXECUTE'))
                FROM pg_roles r
                WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
            ),
            'triggers',(
                SELECT jsonb_agg(jsonb_build_object(
                    'relation',t.nspname||'.'||t.relname,
                    'name',t.tgname,
                    'enabled',t.tgenabled,
                    'definition',t.trigger_definition,
                    'match_reasons',t.match_reasons,
                    'table_trigger_roles',(
                        SELECT coalesce(array_agg(role.rolname ORDER BY role.rolname),'{}'::name[])
                        FROM pg_roles role
                        WHERE role.rolname IN ('anon','authenticated','authenticator','service_role')
                          AND has_table_privilege(role.oid,t.relation_oid,'TRIGGER')
                    )
                ) ORDER BY t.nspname,t.relname,t.tgname)
                FROM trigger_rows t
                WHERE t.function_oid=p.oid
            )
        ) ORDER BY p.oid::regprocedure::text)
        FROM trigger_functions f
        JOIN pg_proc p ON p.oid=f.oid
        JOIN pg_namespace n ON n.oid=p.pronamespace
        JOIN pg_language l ON l.oid=p.prolang
    ),'[]'::jsonb)
);
COMMIT;
