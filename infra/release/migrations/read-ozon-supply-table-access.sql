-- Catalogue-only audit: no application rows, routine bodies or policy literals.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() OR current_setting('server_version_num')::int < 170000
    THEN RAISE EXCEPTION 'Unexpected database context'; END IF;
    IF (SELECT count(*) FROM pg_roles WHERE rolname IN
        ('anon','authenticated','authenticator','service_role')) <> 4
    THEN RAISE EXCEPTION 'Missing expected roles'; END IF;
    IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r'
          AND c.relname IN ('ozon_fbo_supply_runs','ozon_fbo_supply_requests')) <> 2
    THEN RAISE EXCEPTION 'Unexpected supply tables'; END IF;
END
$guard$;

WITH RECURSIVE targets(oid) AS (
    VALUES ('public.ozon_fbo_supply_runs'::regclass::oid),
           ('public.ozon_fbo_supply_requests'::regclass::oid)
), roles AS (
    SELECT oid,rolname,rolbypassrls FROM pg_roles
    WHERE rolname IN ('anon','authenticated','authenticator','service_role')
), view_edges AS (
    SELECT DISTINCT d.refobjid AS source, w.ev_class AS dependent
    FROM pg_depend d JOIN pg_rewrite w ON w.oid=d.objid
    JOIN pg_class c ON c.oid=w.ev_class
    WHERE d.classid='pg_rewrite'::regclass
      AND d.refclassid='pg_class'::regclass
      AND c.relkind IN ('v','m') AND w.ev_class<>d.refobjid
), closure(oid) AS (
    SELECT oid FROM targets
    UNION
    SELECT e.dependent FROM view_edges e JOIN closure c ON c.oid=e.source
), relations AS (
    SELECT c.oid,c.oid::regclass::text AS relation,c.relkind,
           pg_get_userbyid(c.relowner) AS owner,c.relowner,
           c.relrowsecurity AS rls,c.relforcerowsecurity AS force_rls,
           c.reloptions,c.relacl,
           (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid) AS policy_count
    FROM pg_class c JOIN closure t ON t.oid=c.oid
), table_acl AS (
    SELECT t.relation,coalesce(g.rolname::text,'PUBLIC') AS grantee,
           pg_get_userbyid(a.grantor) AS grantor,a.privilege_type,a.is_grantable
    FROM relations t CROSS JOIN LATERAL
        aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) a
    LEFT JOIN pg_roles g ON g.oid=a.grantee
), column_acl AS (
    SELECT t.relation,c.attname AS column_name,coalesce(g.rolname::text,'PUBLIC') AS grantee,
           pg_get_userbyid(a.grantor) AS grantor,a.privilege_type,a.is_grantable
    FROM relations t JOIN pg_attribute c ON c.attrelid=t.oid
    CROSS JOIN LATERAL aclexplode(c.attacl) a
    LEFT JOIN pg_roles g ON g.oid=a.grantee
    WHERE c.attnum>0 AND NOT c.attisdropped
), rights AS (
    SELECT t.relation,r.rolname AS role,
        ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
              WHERE has_table_privilege(r.oid,t.oid,p)) AS privileges,
        has_schema_privilege(r.oid,c.relnamespace,'USAGE') AS schema_usage,
        r.rolbypassrls AS bypass_rls,
        ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p
              WHERE has_any_column_privilege(r.oid,t.oid,p)) AS any_column_privileges
    FROM relations t JOIN pg_class c ON c.oid=t.oid CROSS JOIN roles r
), grant_sources AS (
    SELECT DISTINCT r.rolname AS role,g.rolname AS granted_role,
           pg_has_role(r.oid,g.oid,'USAGE') AS inherits,
           pg_has_role(r.oid,g.oid,'SET') AS can_set_role
    FROM roles r CROSS JOIN pg_roles g
    WHERE r.oid<>g.oid AND (pg_has_role(r.oid,g.oid,'USAGE') OR pg_has_role(r.oid,g.oid,'SET'))
), sequences AS (
    SELECT DISTINCT s.oid,s.oid::regclass::text AS sequence,
           d.refobjid::regclass::text AS relation,c.attname AS column_name,
           s.relowner,s.relacl,pg_get_userbyid(s.relowner) AS owner
    FROM pg_depend d JOIN pg_class s ON s.oid=d.objid
    JOIN targets t ON t.oid=d.refobjid
    JOIN pg_attribute c ON c.attrelid=t.oid AND c.attnum=d.refobjsubid
    WHERE d.classid='pg_class'::regclass AND d.refclassid='pg_class'::regclass
      AND d.deptype IN ('a','i') AND s.relkind='S'
), sequence_acl AS (
    SELECT s.sequence,coalesce(g.rolname::text,'PUBLIC') AS grantee,
           pg_get_userbyid(a.grantor) AS grantor,a.privilege_type,a.is_grantable
    FROM sequences s CROSS JOIN LATERAL aclexplode(coalesce(s.relacl,acldefault('s',s.relowner))) a
    LEFT JOIN pg_roles g ON g.oid=a.grantee
), sequence_rights AS (
    SELECT s.sequence,s.relation,s.column_name,s.owner,r.rolname AS role,
           ARRAY(SELECT p FROM unnest(ARRAY['USAGE','SELECT','UPDATE']) p
                 WHERE has_sequence_privilege(r.oid,s.oid,p)) AS privileges
    FROM sequences s CROSS JOIN roles r
), publications AS (
    SELECT p.pubname,p.schemaname,p.tablename
    FROM pg_publication_tables p JOIN pg_namespace n ON n.nspname=p.schemaname
    JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=p.tablename
    JOIN targets t ON t.oid=c.oid
), foreign_keys AS (
    SELECT c.conname,c.conrelid::regclass::text AS relation,
           c.confrelid::regclass::text AS referenced,
           pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c
    WHERE c.contype='f' AND (c.conrelid IN (SELECT oid FROM targets)
                             OR c.confrelid IN (SELECT oid FROM targets))
), columns AS (
    SELECT t.relation,a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,
           a.attnotnull AS not_null,a.attidentity AS identity,a.attgenerated AS generated,
           a.atthasdef AS has_default
    FROM relations t JOIN pg_attribute a ON a.attrelid=t.oid
    WHERE a.attnum>0 AND NOT a.attisdropped
), triggers AS (
    SELECT t.relation,tr.tgname AS name,tr.tgenabled AS enabled,tr.tgisinternal AS internal,
           tr.tgfoid::regprocedure::text AS function,
           md5(pg_get_triggerdef(tr.oid)) AS digest
    FROM relations t JOIN pg_trigger tr ON tr.tgrelid=t.oid
), routine_candidates AS (
    SELECT p.oid::regprocedure::text AS signature,p.prosecdef AS security_definer,
           pg_get_userbyid(p.proowner) AS owner,
           md5(pg_get_functiondef(p.oid)) AS digest,
           (SELECT jsonb_object_agg(r.rolname,has_function_privilege(r.oid,p.oid,'EXECUTE'))
              FROM roles r) AS rights
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema')
      AND p.prokind IN ('f','p')
      AND (p.prosrc ILIKE '%ozon_fbo_supply_runs%'
        OR p.prosrc ILIKE '%ozon_fbo_supply_requests%'
        OR p.prosrc ILIKE '%create_ozon_fbo_supply_run%'
        OR p.prosrc ILIKE '%claim_next_ozon_fbo_supply_request%'
        OR EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass
            AND d.objid=p.oid AND d.refclassid='pg_class'::regclass
            AND d.refobjid IN (SELECT oid FROM closure))
        OR p.prorettype IN (SELECT c.reltype FROM pg_class c JOIN closure t ON t.oid=c.oid)
        OR EXISTS (SELECT 1 FROM pg_trigger tr WHERE tr.tgfoid=p.oid
            AND tr.tgrelid IN (SELECT oid FROM closure)))
)
SELECT jsonb_build_object(
    'relations', (SELECT jsonb_agg(to_jsonb(t)-'oid'-'relowner'-'relacl' ORDER BY relation) FROM relations t),
    'table_acl', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY relation,grantee,privilege_type,grantor) FROM table_acl t),'[]'::jsonb),
    'column_acl', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY relation,column_name,grantee,privilege_type,grantor) FROM column_acl t),'[]'::jsonb),
    'rights', (SELECT jsonb_agg(to_jsonb(t) ORDER BY relation,role) FROM rights t),
    'grant_sources', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY role,granted_role) FROM grant_sources t),'[]'::jsonb),
    'sequence_acl', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY sequence,grantee,privilege_type,grantor) FROM sequence_acl t),'[]'::jsonb),
    'sequence_rights', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY sequence,role) FROM sequence_rights t),'[]'::jsonb),
    'publications', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY pubname,schemaname,tablename) FROM publications t),'[]'::jsonb),
    'foreign_keys', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY relation,conname) FROM foreign_keys t),'[]'::jsonb),
    'columns', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY relation,name) FROM columns t),'[]'::jsonb),
    'triggers', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY relation,name) FROM triggers t),'[]'::jsonb),
    'routine_candidates', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY signature) FROM routine_candidates t),'[]'::jsonb)
);
COMMIT;
