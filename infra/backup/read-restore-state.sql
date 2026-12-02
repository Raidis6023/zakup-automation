-- Versioned, read-only catalogue and selected data report for PostgreSQL 17.
-- Run with psql -X -qAt -v ON_ERROR_STOP=1 -v panda_data=true|false -f -.
-- Do not print or publish the report; configuration/data values are hashed.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';
SET LOCAL TIME ZONE 'UTC';
SET LOCAL datestyle = 'ISO, YMD';
SET LOCAL intervalstyle = 'postgres';
SET LOCAL extra_float_digits = 3;
SET LOCAL bytea_output = 'hex';

DO $guard$
BEGIN
    IF current_setting('server_version_num')::integer / 10000 <> 17
       OR current_user <> 'supabase_admin'
       OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
       OR current_database() NOT IN ('postgres', '_supabase') THEN
        RAISE EXCEPTION 'Unexpected report database or administrative role';
    END IF;
END
$guard$;

SELECT jsonb_build_array('format', 1, current_database())::text;

WITH objects AS (
    SELECT 'schema' AS kind, nspname::text AS name, nspowner AS owner,
           coalesce(nspacl, acldefault('n', nspowner)) AS acl
    FROM pg_namespace
    WHERE nspname !~ '^pg_(temp|toast_temp)_'
    UNION ALL
    SELECT 'relation', format('%I.%I', n.nspname, c.relname), c.relowner,
           coalesce(c.relacl, acldefault(
             CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p','v','m','S','f') AND n.nspname !~ '^pg_(temp|toast_temp)_'
    UNION ALL
    SELECT 'function', format('%I.%I(%s)', n.nspname, p.proname,
                               pg_get_function_identity_arguments(p.oid)), p.proowner,
           coalesce(p.proacl, acldefault('f', p.proowner))
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname !~ '^pg_(temp|toast_temp)_'
    UNION ALL
    SELECT 'type', format('%I.%I', n.nspname, t.typname), t.typowner,
           coalesce(t.typacl, acldefault('T', t.typowner))
    FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname !~ '^pg_(temp|toast_temp)_'
    UNION ALL
    SELECT 'column', format('%I.%I.%I', n.nspname, c.relname, a.attname), c.relowner, a.attacl
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
      AND n.nspname !~ '^pg_(temp|toast_temp)_'
    UNION ALL
    SELECT 'database', datname::text, datdba, coalesce(datacl, acldefault('d', datdba))
    FROM pg_database WHERE datname=current_database()
    UNION ALL
    SELECT 'default_acl', format('%I:%I:%s', pg_get_userbyid(d.defaclrole),
                                coalesce(n.nspname, '<global>'), d.defaclobjtype),
           d.defaclrole, d.defaclacl
    FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
)
SELECT jsonb_build_array(kind, name, pg_get_userbyid(owner),
    ARRAY(SELECT item::text FROM unnest(acl) AS item ORDER BY item::text COLLATE "C"))::text
FROM objects;

SELECT jsonb_build_array('role', rolname, rolsuper, rolinherit, rolcreaterole,
    rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconnlimit, rolvaliduntil)::text
FROM pg_roles;
SELECT jsonb_build_array('membership', pg_get_userbyid(roleid), pg_get_userbyid(member),
    pg_get_userbyid(grantor), admin_option, inherit_option, set_option)::text
FROM pg_auth_members;

SELECT jsonb_build_array('database_properties', datname, pg_encoding_to_char(encoding),
    datcollate, datctype, datlocprovider, datlocale, datcollversion, datconnlimit,
    datallowconn, datistemplate, encode(sha256(convert_to(
        coalesce(shobj_description(oid, 'pg_database'), ''), 'UTF8')), 'hex'))::text
FROM pg_database WHERE datname=current_database();

SELECT jsonb_build_array('setting', coalesce(d.datname, '<all databases>'),
    coalesce(r.rolname, '<all roles>'), split_part(s.value, '=', 1),
    encode(sha256(convert_to(s.value, 'UTF8')), 'hex'))::text
FROM pg_db_role_setting c
LEFT JOIN pg_database d ON d.oid=c.setdatabase
LEFT JOIN pg_roles r ON r.oid=c.setrole
CROSS JOIN LATERAL unnest(c.setconfig) AS s(value)
WHERE c.setdatabase=0 OR d.datname=current_database();

SELECT jsonb_build_array('extension', e.extname, e.extversion, n.nspname,
    pg_get_userbyid(e.extowner), e.extrelocatable)::text
FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace;

SELECT jsonb_build_array('rls', format('%I.%I', n.nspname, c.relname),
    c.relrowsecurity, c.relforcerowsecurity)::text
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('r','p') AND n.nspname !~ '^pg_(temp|toast_temp)_';

SELECT jsonb_build_array('policy', format('%I.%I', n.nspname, c.relname),
    p.polname, p.polcmd, p.polpermissive,
    ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END
          FROM unnest(p.polroles) AS r
          ORDER BY (CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END) COLLATE "C"),
    encode(sha256(convert_to(jsonb_build_array(pg_get_expr(p.polqual, p.polrelid),
        pg_get_expr(p.polwithcheck, p.polrelid))::text, 'UTF8')), 'hex'))::text
FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
JOIN pg_namespace n ON n.oid=c.relnamespace;

\if :panda_data
-- Only selected tables: compare canonical row fingerprints, not raw records.
-- Count and digest both matter, including empty tables.
SELECT jsonb_build_array('data', 'auth.users', count(*),
    encode(sha256(convert_to(coalesce(string_agg(
        encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex'), ''
        ORDER BY id::text COLLATE "C"), ''), 'UTF8')), 'hex'))::text
FROM auth.users t;
SELECT jsonb_build_array('data', 'storage.buckets', count(*),
    encode(sha256(convert_to(coalesce(string_agg(
        encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex'), ''
        ORDER BY id::text COLLATE "C"), ''), 'UTF8')), 'hex'))::text
FROM storage.buckets t;
SELECT jsonb_build_array('data', 'storage.objects', count(*),
    encode(sha256(convert_to(coalesce(string_agg(
        encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex'), ''
        ORDER BY id::text COLLATE "C"), ''), 'UTF8')), 'hex'))::text
FROM storage.objects t;
SELECT jsonb_build_array('data', 'vault.secrets', count(*),
    encode(sha256(convert_to(coalesce(string_agg(
        encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex'), ''
        ORDER BY id::text COLLATE "C"), ''), 'UTF8')), 'hex'))::text
FROM vault.secrets t;

DO $vault$
BEGIN
    IF (SELECT count(*) FROM vault.secrets) <>
       (SELECT count(decrypted_secret) FROM vault.decrypted_secrets) THEN
        RAISE EXCEPTION 'Incomplete Vault decryption';
    END IF;
END
$vault$;
SELECT jsonb_build_array('vault_decryption', 'complete')::text;
\endif

SELECT jsonb_build_array('complete', 1, current_database())::text;
COMMIT;
