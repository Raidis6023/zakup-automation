-- Only for an independently verified isolated database, after installation.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $test$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() THEN
        RAISE EXCEPTION 'Unexpected database context';
    END IF;
    IF (SELECT count(*) FROM pg_trigger
        WHERE tgrelid='auth.users'::regclass AND NOT tgisinternal AND tgenabled='O'
          AND ((tgname='panda_auth_user_created' AND tgtype=5
                AND tgfoid='public.app_handle_new_auth_user()'::regprocedure)
            OR (tgname='panda_auth_email_changed' AND tgtype=17
                AND tgfoid='public.app_sync_auth_email()'::regprocedure))
    ) <> 2 OR (SELECT count(*) FROM pg_trigger
        WHERE tgrelid='auth.users'::regclass AND NOT tgisinternal) <> 2
    THEN RAISE EXCEPTION 'Unexpected triggers';
    END IF;
    IF md5(pg_get_functiondef('public.app_handle_new_auth_user()'::regprocedure))
        <> 'bcf404998cd705b21c1663b42d9ad51c'
       OR md5(pg_get_functiondef('public.app_sync_auth_email()'::regprocedure))
        <> '42bd4ea70686b961c4e0e38dae0dab94'
    THEN RAISE EXCEPTION 'Unexpected function definition';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_roles r
        CROSS JOIN (VALUES ('public.app_handle_new_auth_user()'::regprocedure),
                           ('public.app_sync_auth_email()'::regprocedure)) f(oid)
        WHERE r.rolname IN ('anon','authenticated','authenticator','service_role','supabase_auth_admin')
          AND has_function_privilege(r.oid,f.oid,'EXECUTE')
    ) THEN RAISE EXCEPTION 'Unexpected EXECUTE';
    END IF;
    RAISE NOTICE 'PASS: lifecycle definitions, triggers and ACL';
END
$test$;

SELECT count(*) AS before_auth FROM auth.users \gset
SELECT md5(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id)::text,'[]'))
       AS before_profiles FROM public.app_profiles p \gset
SELECT md5(coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.user_id)::text,'[]'))
       AS before_access FROM public.app_user_access a \gset

SELECT set_config('panda_test.new_user',gen_random_uuid()::text,true) IS NOT NULL AS fixture \gset
SELECT set_config('panda_test.empty_user',gen_random_uuid()::text,true) IS NOT NULL AS fixture \gset
SELECT pg_has_role(current_user,'supabase_auth_admin','SET') AS can_set_auth_role \gset

\if :can_set_auth_role
    SET LOCAL ROLE supabase_auth_admin;
    \echo Testing as supabase_auth_admin
\else
    \echo Testing as postgres; Auth role covered by CI
\endif
DO $test$
DECLARE
    v_id uuid := current_setting('panda_test.new_user')::uuid;
    v_empty uuid := current_setting('panda_test.empty_user')::uuid;
BEGIN
    INSERT INTO auth.users (id,email,aud,role,created_at,updated_at,raw_user_meta_data)
    VALUES (v_id,'panda-'||v_id||'@example.invalid','authenticated','authenticated',
        now(),now(),'{"first_name":"  Test  ","last_name":" User ","admin_level":"senior_admin","system_role":"manager","category_marketplace":"ozon"}'::jsonb);
    INSERT INTO auth.users (id,email,aud,role,created_at,updated_at)
    VALUES (v_empty,'panda-'||v_empty||'@example.invalid','authenticated','authenticated',now(),now());
    RAISE NOTICE 'PASS: Auth insert succeeded';
END
$test$;
RESET ROLE;

DO $test$
DECLARE
    v_id uuid := current_setting('panda_test.new_user')::uuid;
    v_empty uuid := current_setting('panda_test.empty_user')::uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.app_profiles
        WHERE id=v_id AND email='panda-'||v_id||'@example.invalid'
          AND first_name='Test' AND last_name='User')
       OR NOT EXISTS (SELECT 1 FROM public.app_profiles
        WHERE id=v_empty AND first_name IS NULL AND last_name IS NULL)
    THEN RAISE EXCEPTION 'Profile creation mismatch';
    END IF;
    IF (SELECT count(*) FROM public.app_user_access
        WHERE user_id IN (v_id,v_empty)
          AND admin_level='none' AND system_role IS NULL
          AND category_marketplace IS NULL) <> 2
    THEN RAISE EXCEPTION 'Unsafe default privileges';
    END IF;
    RAISE NOTICE 'PASS: profiles created, untrusted role metadata ignored';
END
$test$;

\if :can_set_auth_role
    SET LOCAL ROLE supabase_auth_admin;
\endif
DO $test$
DECLARE v_id uuid := current_setting('panda_test.new_user')::uuid;
BEGIN
    UPDATE auth.users SET email='changed-'||v_id||'@example.invalid' WHERE id=v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Auth update failed'; END IF;
    UPDATE auth.users SET email=email WHERE id=v_id;
    UPDATE auth.users SET raw_user_meta_data='{"admin_level":"senior_admin"}' WHERE id=v_id;

    -- The imported contract is email-only: app_profiles.email is NOT NULL.
    BEGIN
        UPDATE auth.users SET email=NULL WHERE id=v_id;
        RAISE EXCEPTION 'Unexpected NULL email accepted';
    EXCEPTION WHEN not_null_violation THEN
        RAISE NOTICE 'PASS: invalid NULL email rolled back';
    END;
END
$test$;
RESET ROLE;

DO $test$
DECLARE v_id uuid := current_setting('panda_test.new_user')::uuid;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM auth.users u JOIN public.app_profiles p ON p.id=u.id
        JOIN public.app_user_access a ON a.user_id=u.id
        WHERE u.id=v_id AND u.email='changed-'||v_id||'@example.invalid'
          AND p.email=u.email AND p.first_name='Test'
          AND a.admin_level='none' AND a.system_role IS NULL
    ) THEN RAISE EXCEPTION 'Email synchronization or access mismatch';
    END IF;
    RAISE NOTICE 'PASS: email synchronized without privilege changes';
END
$test$;

-- A trigger-returning SECURITY DEFINER function must not be attachable
-- to an application role's temporary table.
SET LOCAL ROLE anon;
CREATE TEMP TABLE panda_lifecycle_fake (id uuid, email text);
DO $test$
DECLARE v_fn text;
BEGIN
    FOREACH v_fn IN ARRAY ARRAY['app_handle_new_auth_user','app_sync_auth_email']
    LOOP
        BEGIN
            EXECUTE format('CREATE TRIGGER panda_fake AFTER INSERT ON pg_temp.panda_lifecycle_fake FOR EACH ROW EXECUTE FUNCTION public.%I()',v_fn);
            RAISE EXCEPTION 'Application role attached lifecycle trigger';
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE NOTICE 'PASS: temporary trigger attachment denied: %',v_fn;
        END;
    END LOOP;
END
$test$;
RESET ROLE;

\if :can_set_auth_role
    SET LOCAL ROLE supabase_auth_admin;
\endif
DELETE FROM auth.users WHERE id IN (current_setting('panda_test.new_user')::uuid,
                                   current_setting('panda_test.empty_user')::uuid);
RESET ROLE;

DO $test$
DECLARE
    v_ids uuid[] := ARRAY[current_setting('panda_test.new_user')::uuid,
                          current_setting('panda_test.empty_user')::uuid];
BEGIN
    IF EXISTS (SELECT 1 FROM auth.users WHERE id=ANY(v_ids))
       OR EXISTS (SELECT 1 FROM public.app_profiles WHERE id=ANY(v_ids))
       OR EXISTS (SELECT 1 FROM public.app_user_access WHERE user_id=ANY(v_ids))
    THEN RAISE EXCEPTION 'Lifecycle cascade incomplete';
    END IF;
    RAISE NOTICE 'PASS: synthetic accounts deleted with cascades';
END
$test$;
ROLLBACK;

BEGIN READ ONLY;
SELECT 1 / (
    ((SELECT count(*) FROM auth.users) = :'before_auth'::bigint)
    AND ((SELECT md5(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id)::text,'[]'))
           FROM public.app_profiles p) = :'before_profiles')
    AND ((SELECT md5(coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.user_id)::text,'[]'))
           FROM public.app_user_access a) = :'before_access')
)::integer AS rollback_verified;
COMMIT;
\echo PASS: lifecycle rehearsal completed and fixtures rolled back
