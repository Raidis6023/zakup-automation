-- Catalogue-only audit for the imported Ozon replenishment contract.
-- Do not invoke the RPC or select business rows. Redirect to a protected file:
-- function/default/policy definitions may contain literals requiring review.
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
        ('anon','authenticated','authenticator','service_role')) <> 4 THEN
        RAISE EXCEPTION 'Missing expected application roles';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='run_ozon_fbo_replenishment'
          AND p.prokind IN ('f','p')) THEN
        RAISE EXCEPTION 'Replenishment RPC missing';
    END IF;
END
$guard$;

WITH tracked(oid) AS (
    VALUES ('public.products'::regclass::oid),
           ('public.ozon_fbo_replenishment_runs'::regclass::oid),
           ('public.ozon_fbo_replenishment_items'::regclass::oid)
),
roles AS (
    SELECT oid,rolname,rolbypassrls FROM pg_roles
    WHERE rolname IN ('anon','authenticated','authenticator','service_role')
),
rpc AS (
    SELECT p.oid::regprocedure::text AS signature,
           pg_get_userbyid(p.proowner) AS owner,
           p.prosecdef AS security_definer, p.provolatile AS volatility,
           p.prokind AS kind, p.pronargdefaults AS default_argument_count,
           pg_get_function_arguments(p.oid) AS arguments,
           pg_get_function_result(p.oid) AS result_type,
           md5(pg_get_functiondef(p.oid)) AS digest,
           pg_get_functiondef(p.oid) AS definition,
           ARRAY(SELECT cfg FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%') AS search_path,
           (SELECT jsonb_agg(jsonb_build_object(
               'grantee',coalesce(grantee.rolname,'PUBLIC'),
               'grantor',pg_get_userbyid(a.grantor),
               'privilege',a.privilege_type,'grantable',a.is_grantable)
               ORDER BY a.grantee,a.grantor,a.privilege_type)
            FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            LEFT JOIN pg_roles grantee ON grantee.oid=a.grantee) AS acl,
           (SELECT jsonb_object_agg(r.rolname,jsonb_build_object(
              'execute',has_function_privilege(r.oid,p.oid,'EXECUTE'),
              'schema_usage',has_schema_privilege(r.oid,p.pronamespace,'USAGE')))
            FROM roles r) AS rights
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='run_ozon_fbo_replenishment'
      AND p.prokind IN ('f','p')
),
relations AS (
    SELECT c.oid::regclass::text AS relation,
           pg_get_userbyid(c.relowner) AS owner,
           c.relkind AS kind,c.relrowsecurity AS rls,c.relforcerowsecurity AS force_rls
    FROM pg_class c JOIN tracked t ON t.oid=c.oid
),
columns AS (
    SELECT a.attrelid::regclass::text AS relation,a.attname AS name,
           a.attnum AS position,format_type(a.atttypid,a.atttypmod) AS type,
           a.attnotnull AS not_null,a.attidentity AS identity,
           a.attgenerated AS generated,pg_get_expr(d.adbin,d.adrelid) AS default_expression
    FROM pg_attribute a JOIN tracked t ON t.oid=a.attrelid
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attnum>0 AND NOT a.attisdropped
),
table_rights AS (
    SELECT t.oid::regclass::text AS relation,r.rolname AS role,
           r.rolbypassrls AS bypass_rls,
           has_schema_privilege(r.oid,c.relnamespace,'USAGE') AS schema_usage,
           ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE',
                 'TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) privilege
                 WHERE has_table_privilege(r.oid,t.oid,privilege)) AS privileges,
           ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
                 WHERE has_any_column_privilege(r.oid,t.oid,privilege)) AS any_column_privileges
    FROM tracked t JOIN pg_class c ON c.oid=t.oid CROSS JOIN roles r
),
column_rights AS (
    SELECT a.attrelid::regclass::text AS relation,a.attname AS name,r.rolname AS role,
           ARRAY(SELECT privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
                 WHERE has_column_privilege(r.oid,a.attrelid,a.attnum,privilege)
                   AND NOT has_table_privilege(r.oid,a.attrelid,privilege)) AS column_only_privileges
    FROM pg_attribute a JOIN tracked t ON t.oid=a.attrelid CROSS JOIN roles r
    WHERE a.attnum>0 AND NOT a.attisdropped
),
constraints AS (
    SELECT c.conrelid::regclass::text AS relation,c.conname AS name,c.contype AS type,
           CASE WHEN c.contype='f' THEN c.confrelid::regclass::text END AS referenced,
           pg_get_constraintdef(c.oid) AS definition,c.convalidated AS validated,
           c.condeferrable AS deferrable,c.condeferred AS initially_deferred
    FROM pg_constraint c
    WHERE c.conrelid IN (SELECT oid FROM tracked)
       OR (c.contype='f' AND c.confrelid IN (SELECT oid FROM tracked))
),
policies AS (
    SELECT t.oid::regclass::text AS relation,p.policyname AS name,
           p.permissive,p.roles,p.cmd,p.qual,p.with_check
    FROM tracked t JOIN pg_class c ON c.oid=t.oid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_policies p ON p.schemaname=n.nspname AND p.tablename=c.relname
),
triggers AS (
    SELECT g.tgrelid::regclass::text AS relation,g.tgname AS name,g.tgenabled AS enabled,
           g.tgfoid::regprocedure::text AS function,
           pg_get_triggerdef(g.oid) AS definition,
           md5(pg_get_functiondef(p.oid)) AS function_digest
    FROM pg_trigger g JOIN tracked t ON t.oid=g.tgrelid JOIN pg_proc p ON p.oid=g.tgfoid
    WHERE NOT g.tgisinternal
),
candidates AS (
    -- Lexical hints, not a complete dependency graph or evidence of mutation.
    SELECT p.oid::regprocedure::text AS signature,p.prosecdef AS security_definer,
           md5(pg_get_functiondef(p.oid)) AS digest,
           p.prosrc ~* '\m(insert|update|delete|truncate|merge|execute|call)\M' AS possible_write,
           (SELECT jsonb_object_agg(r.rolname,has_function_privilege(r.oid,p.oid,'EXECUTE'))
              FROM roles r) AS execute
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prokind IN ('f','p')
      AND (p.prosrc ILIKE '%ozon_fbo_replenishment_runs%'
        OR p.prosrc ILIKE '%ozon_fbo_replenishment_items%'
        OR p.prosrc ILIKE '%run_ozon_fbo_replenishment%')
)
SELECT jsonb_build_object(
    'rpc', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.signature) FROM rpc x),
    'relations', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation) FROM relations x),
    'columns', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation,x.position) FROM columns x),
    'constraints', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation,x.name) FROM constraints x),'[]'::jsonb),
    'policies', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation,x.name) FROM policies x),'[]'::jsonb),
    'triggers', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation,x.name) FROM triggers x),'[]'::jsonb),
    'table_rights', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation,x.role) FROM table_rights x),
    'column_only_rights', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation,x.name,x.role)
        FROM column_rights x WHERE cardinality(x.column_only_privileges)>0),'[]'::jsonb),
    'routine_candidates', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.signature) FROM candidates x),'[]'::jsonb)
);
COMMIT;
