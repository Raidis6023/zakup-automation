-- Read-only inventory of user lifecycle constraints and privileges.
-- Run on the approved postgres database as postgres. No user identifiers,
-- credential values, function bodies or full Auth rows are emitted.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
    IF current_user <> 'postgres'
       OR current_database() <> 'postgres'
       OR pg_is_in_recovery()
    THEN
        RAISE EXCEPTION 'Unexpected database context';
    END IF;
END
$guard$;

WITH tracked(oid) AS (
    VALUES ('auth.users'::regclass::oid),
           ('public.app_profiles'::regclass::oid),
           ('public.app_user_access'::regclass::oid)
),
relations AS (
    SELECT c.oid::regclass::text AS relation,
           pg_get_userbyid(c.relowner) AS owner,
           c.relrowsecurity AS rls,
           c.relforcerowsecurity AS force_rls
    FROM pg_class c JOIN tracked t ON t.oid = c.oid
),
columns AS (
    SELECT a.attrelid::regclass::text AS relation,
           a.attname AS name,
           format_type(a.atttypid, a.atttypmod) AS type,
           a.attnotnull AS not_null,
           a.atthasdef AS has_default
    FROM pg_attribute a JOIN tracked t ON t.oid = a.attrelid
    WHERE a.attnum > 0 AND NOT a.attisdropped
),
constraints AS (
    SELECT c.conrelid::regclass::text AS relation,
           c.conname AS name, c.contype AS type,
           CASE WHEN c.contype = 'f'
                THEN c.confrelid::regclass::text END AS referenced,
           pg_get_constraintdef(c.oid) AS definition,
           c.convalidated AS validated,
           c.condeferrable AS deferrable,
           c.condeferred AS initially_deferred
    FROM pg_constraint c
    WHERE c.conrelid IN (SELECT oid FROM tracked)
       OR (c.contype = 'f' AND c.confrelid IN (SELECT oid FROM tracked))
),
triggers AS (
    SELECT g.tgrelid::regclass::text AS relation,
           g.tgname AS name, g.tgenabled AS enabled,
           g.tgfoid::regprocedure::text AS function,
           pg_get_userbyid(p.proowner) AS function_owner,
           p.prosecdef AS security_definer,
           md5(pg_get_triggerdef(g.oid)) AS trigger_digest,
           md5(pg_get_functiondef(p.oid)) AS function_digest
    FROM pg_trigger g JOIN tracked t ON t.oid = g.tgrelid
    JOIN pg_proc p ON p.oid = g.tgfoid
    WHERE NOT g.tgisinternal
),
candidate_writers AS (
    -- Textual discovery only: indirect/dynamic SQL, triggers and external
    -- callers require separate review. A match does not prove a write.
    SELECT p.oid::regprocedure::text AS function,
           pg_get_userbyid(p.proowner) AS owner,
           p.prosecdef AS security_definer,
           md5(pg_get_functiondef(p.oid)) AS definition_digest
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'auth')
      AND p.prokind IN ('f', 'p')
      AND (position('app_user_access' IN lower(p.prosrc)) > 0
           OR position('app_profiles' IN lower(p.prosrc)) > 0
           OR position('auth.users' IN lower(p.prosrc)) > 0)
      AND lower(p.prosrc) ~ '(insert|update|delete|truncate|merge)'
),
privileges AS (
    SELECT t.oid::regclass::text AS relation, r.rolname AS role,
           has_table_privilege(r.oid, t.oid, 'INSERT') AS insert_table,
           has_table_privilege(r.oid, t.oid, 'UPDATE') AS update_table,
           has_any_column_privilege(r.oid, t.oid, 'UPDATE') AS update_any_column,
           has_table_privilege(r.oid, t.oid, 'DELETE') AS delete_table,
           has_table_privilege(r.oid, t.oid, 'TRUNCATE') AS truncate_table,
           has_table_privilege(r.oid, t.oid, 'TRIGGER') AS trigger_table
    FROM tracked t CROSS JOIN pg_roles r
    WHERE r.rolname IN ('anon', 'authenticated', 'authenticator',
                        'service_role', 'supabase_auth_admin', 'postgres')
)
SELECT jsonb_pretty(jsonb_build_object(
    'relations', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation) FROM relations x),
    'columns', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation, x.name) FROM columns x),
    'constraints', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation, x.name) FROM constraints x), '[]'::jsonb),
    'triggers', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation, x.name) FROM triggers x), '[]'::jsonb),
    'candidate_writers', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.function) FROM candidate_writers x), '[]'::jsonb),
    'privileges', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.relation, x.role) FROM privileges x),
    'counts', jsonb_build_object(
        'auth_users', (SELECT count(*) FROM auth.users),
        'profiles', (SELECT count(*) FROM public.app_profiles),
        'access_rows', (SELECT count(*) FROM public.app_user_access),
        'active_seniors', (SELECT count(*) FROM public.app_user_access
            WHERE admin_level = 'senior_admin' AND is_blocked IS FALSE),
        'blocked_seniors', (SELECT count(*) FROM public.app_user_access
            WHERE admin_level = 'senior_admin' AND is_blocked IS TRUE),
        'unknown_blocking_state', (SELECT count(*) FROM public.app_user_access WHERE is_blocked IS NULL),
        'unknown_admin_level', (SELECT count(*) FROM public.app_user_access WHERE admin_level IS NULL),
        'access_without_auth', (SELECT count(*) FROM public.app_user_access a
            WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = a.user_id)),
        'profile_without_auth', (SELECT count(*) FROM public.app_profiles p
            WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p.id)),
        'auth_without_access', (SELECT count(*) FROM auth.users u
            WHERE NOT EXISTS (SELECT 1 FROM public.app_user_access a WHERE a.user_id = u.id)),
        'active_senior_without_auth', (SELECT count(*) FROM public.app_user_access a
            WHERE a.admin_level = 'senior_admin' AND a.is_blocked IS FALSE
              AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = a.user_id)),
        'active_senior_without_profile', (SELECT count(*) FROM public.app_user_access a
            WHERE a.admin_level = 'senior_admin' AND a.is_blocked IS FALSE
              AND NOT EXISTS (SELECT 1 FROM public.app_profiles p WHERE p.id = a.user_id))
    )
));
COMMIT;
