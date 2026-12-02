-- Run only against an isolated rehearsal database with the guard installed.
-- The operator must independently verify container isolation. No COMMIT.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $test$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() THEN
        RAISE EXCEPTION 'Unexpected database context';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc p
        WHERE p.oid = 'public.panda_guard_active_senior()'::regprocedure
          AND p.prosecdef AND p.provolatile = 'v'
          AND pg_get_userbyid(p.proowner) = 'postgres'
          AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']
    ) THEN
        RAISE EXCEPTION 'Unexpected guard function metadata';
    END IF;
    IF (
        SELECT count(*) FROM pg_trigger
        WHERE tgrelid = 'public.app_user_access'::regclass
          AND tgfoid = 'public.panda_guard_active_senior()'::regprocedure
          AND tgenabled = 'O'
          AND ((tgname = 'panda_preserve_active_senior_row' AND tgtype = 27)
            OR (tgname = 'panda_preserve_active_senior_truncate' AND tgtype = 34))
    ) <> 2 THEN
        RAISE EXCEPTION 'Guard triggers missing or changed';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_roles
        WHERE rolname IN ('anon','authenticated','authenticator',
                          'service_role','supabase_auth_admin')
          AND has_function_privilege(
              oid, 'public.panda_guard_active_senior()', 'EXECUTE')
    ) THEN
        RAISE EXCEPTION 'Unexpected guard EXECUTE privilege';
    END IF;
    IF (SELECT count(*) FROM public.app_user_access
        WHERE admin_level = 'senior_admin' AND is_blocked IS FALSE) <> 1
    THEN
        RAISE EXCEPTION 'Expected exactly one active senior before rehearsal';
    END IF;
    RAISE NOTICE 'PASS: guard metadata and initial invariant';
END
$test$;

SELECT count(*) AS before_auth_count FROM auth.users \gset
SELECT count(*) AS before_profile_count FROM public.app_profiles \gset
SELECT md5(coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.user_id)::text,'[]'))
       AS before_access_digest FROM public.app_user_access a \gset

DO $test$
DECLARE
    v_original uuid;
    v_senior uuid := gen_random_uuid();
    v_employee uuid := gen_random_uuid();
    v_id uuid;
    v_email text;
BEGIN
    SELECT user_id INTO STRICT v_original FROM public.app_user_access
    WHERE admin_level = 'senior_admin' AND is_blocked IS FALSE;

    PERFORM set_config('panda_test.original', v_original::text, true);
    PERFORM set_config('panda_test.senior', v_senior::text, true);
    PERFORM set_config('panda_test.employee', v_employee::text, true);

    FOREACH v_id IN ARRAY ARRAY[v_senior, v_employee]
    LOOP
        v_email := 'panda-test-' || v_id::text || '@example.invalid';
        INSERT INTO auth.users (id, email, aud, role, created_at, updated_at)
        VALUES (v_id, v_email, 'authenticated', 'authenticated', now(), now());

        RAISE NOTICE 'Auth INSERT created profile: %, access: %',
            EXISTS (SELECT 1 FROM public.app_profiles WHERE id = v_id),
            EXISTS (SELECT 1 FROM public.app_user_access WHERE user_id = v_id);

        INSERT INTO public.app_profiles (id, email, first_name, last_name)
        VALUES (v_id, v_email, 'Synthetic', 'Test')
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.app_user_access (
            user_id, admin_level, system_role, is_blocked, must_change_password
        ) VALUES (v_id, 'none', 'analyst', false, false)
        ON CONFLICT (user_id) DO NOTHING;
    END LOOP;

    UPDATE public.app_user_access
    SET admin_level = 'senior_admin', is_blocked = false
    WHERE user_id = v_senior;
    UPDATE public.app_user_access SET admin_level = 'none'
    WHERE user_id = v_original;

    IF (SELECT count(*) FROM public.app_user_access
        WHERE admin_level = 'senior_admin' AND is_blocked IS FALSE) <> 1
    THEN
        RAISE EXCEPTION 'Fixture invariant mismatch';
    END IF;
    RAISE NOTICE 'PASS: synthetic fixtures prepared';
END
$test$;

SET LOCAL ROLE service_role;
DO $test$
DECLARE
    v_target uuid := current_setting('panda_test.senior')::uuid;
    v_operation text;
    v_expected text;
    v_denied boolean;
BEGIN
    FOREACH v_operation IN ARRAY ARRAY['demotion','blocking','deletion','truncate']
    LOOP
        v_denied := false;
        v_expected := CASE WHEN v_operation = 'truncate'
            THEN 'Truncating user access is not allowed'
            ELSE 'Cannot remove the last active senior administrator' END;
        BEGIN
            CASE v_operation
                WHEN 'demotion' THEN
                    UPDATE public.app_user_access SET admin_level = 'none'
                    WHERE user_id = v_target;
                WHEN 'blocking' THEN
                    UPDATE public.app_user_access SET is_blocked = true
                    WHERE user_id = v_target;
                WHEN 'deletion' THEN
                    DELETE FROM public.app_user_access WHERE user_id = v_target;
                WHEN 'truncate' THEN
                    TRUNCATE public.app_user_access;
            END CASE;
        EXCEPTION WHEN check_violation THEN
            IF SQLERRM IS DISTINCT FROM v_expected THEN
                RAISE;
            END IF;
            v_denied := true;
        END;
        IF NOT v_denied THEN
            RAISE EXCEPTION 'Unsafe mutation accepted: %', v_operation;
        END IF;
        RAISE NOTICE 'PASS: rejected %', v_operation;
    END LOOP;
END
$test$;
RESET ROLE;

SELECT pg_has_role(current_user, 'supabase_auth_admin', 'SET')
       AS can_set_auth_role \gset
\if :can_set_auth_role
    SET LOCAL ROLE supabase_auth_admin;
    \echo Testing cascade as supabase_auth_admin
\else
    \echo Testing cascade as postgres; Auth role covered by CI
\endif
DO $test$
DECLARE
    v_target uuid := current_setting('panda_test.senior')::uuid;
    v_employee uuid := current_setting('panda_test.employee')::uuid;
    v_denied boolean := false;
BEGIN
    BEGIN
        DELETE FROM auth.users WHERE id = v_target;
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM <> 'Cannot remove the last active senior administrator' THEN
            RAISE;
        END IF;
        v_denied := true;
    END;
    IF NOT v_denied THEN
        RAISE EXCEPTION 'Last senior Auth deletion accepted';
    END IF;
    RAISE NOTICE 'PASS: last senior Auth deletion rejected';

    DELETE FROM auth.users WHERE id = v_employee;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Ordinary Auth user deletion failed';
    END IF;
    RAISE NOTICE 'PASS: ordinary Auth user deleted';
END
$test$;
RESET ROLE;

DO $test$
DECLARE
    v_target uuid := current_setting('panda_test.senior')::uuid;
    v_employee uuid := current_setting('panda_test.employee')::uuid;
    v_original uuid := current_setting('panda_test.original')::uuid;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM auth.users u
        JOIN public.app_profiles p ON p.id = u.id
        JOIN public.app_user_access a ON a.user_id = u.id
        WHERE u.id = v_target AND a.admin_level = 'senior_admin'
          AND a.is_blocked IS FALSE
    ) THEN
        RAISE EXCEPTION 'Protected senior state changed';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_employee)
       OR EXISTS (SELECT 1 FROM public.app_profiles WHERE id = v_employee)
       OR EXISTS (SELECT 1 FROM public.app_user_access WHERE user_id = v_employee)
    THEN
        RAISE EXCEPTION 'Ordinary user cascade incomplete';
    END IF;
    RAISE NOTICE 'PASS: rejected and allowed cascades verified';

    UPDATE public.app_user_access SET admin_level = 'senior_admin'
    WHERE user_id = v_original;

    IF (SELECT count(*) FROM public.app_user_access
        WHERE admin_level = 'senior_admin' AND is_blocked IS FALSE) <> 2
    THEN
        RAISE EXCEPTION 'Expected two active seniors';
    END IF;
END
$test$;

\if :can_set_auth_role
    SET LOCAL ROLE supabase_auth_admin;
\endif
DO $test$
BEGIN
    DELETE FROM auth.users WHERE id = current_setting('panda_test.senior')::uuid;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Allowed senior deletion failed';
    END IF;
    RAISE NOTICE 'PASS: senior deletion with replacement';
END
$test$;
RESET ROLE;

DO $test$
DECLARE
    v_target uuid := current_setting('panda_test.senior')::uuid;
    v_original uuid := current_setting('panda_test.original')::uuid;
BEGIN
    IF (SELECT count(*) FROM public.app_user_access
        WHERE admin_level = 'senior_admin' AND is_blocked IS FALSE) <> 1
       OR NOT EXISTS (SELECT 1 FROM public.app_user_access
           WHERE user_id = v_original AND admin_level = 'senior_admin'
             AND is_blocked IS FALSE)
    THEN
        RAISE EXCEPTION 'Final senior invariant violated';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_target)
       OR EXISTS (SELECT 1 FROM public.app_profiles WHERE id = v_target)
       OR EXISTS (SELECT 1 FROM public.app_user_access WHERE user_id = v_target)
    THEN
        RAISE EXCEPTION 'Senior cascade incomplete';
    END IF;
    RAISE NOTICE 'PASS: final state verified';
END
$test$;

ROLLBACK;

-- A separate read-only transaction confirms restoration without printing IDs,
-- hashes of Auth records or other user data. Division by zero fails closed.
BEGIN READ ONLY;
SELECT 1 / (
    ((SELECT count(*) FROM auth.users) = :'before_auth_count'::bigint)
    AND ((SELECT count(*) FROM public.app_profiles) = :'before_profile_count'::bigint)
    AND ((SELECT md5(coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.user_id)::text,'[]'))
          FROM public.app_user_access a) = :'before_access_digest')
)::integer AS rollback_verified;
SELECT md5(pg_get_functiondef('public.panda_guard_active_senior()'::regprocedure))
    AS guard_digest;
COMMIT;
\echo PASS: isolated guard rehearsal completed and fixtures rolled back
