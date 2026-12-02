-- Run only against an independently verified isolated database.
-- Auth INSERT models the DB operation of createUser, not the GoTrue HTTP API.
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
    IF md5(pg_get_functiondef('public.app_finalize_self_registration(uuid,uuid,text)'::regprocedure))
        IS DISTINCT FROM '25b67d7a0b4f43f2ea1068f870698920'
       OR md5(pg_get_functiondef('public.app_handle_new_auth_user()'::regprocedure))
        IS DISTINCT FROM 'bcf404998cd705b21c1663b42d9ad51c'
       OR md5(pg_get_functiondef('public.app_sync_auth_email()'::regprocedure))
        IS DISTINCT FROM '42bd4ea70686b961c4e0e38dae0dab94'
    THEN RAISE EXCEPTION 'Unexpected registration definitions';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_roles r
        WHERE r.rolname IN ('anon','authenticated','authenticator')
          AND has_function_privilege(r.oid,
            'public.app_finalize_self_registration(uuid,uuid,text)','EXECUTE')
    ) OR NOT has_function_privilege('service_role',
            'public.app_finalize_self_registration(uuid,uuid,text)','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected registration ACL';
    END IF;
    RAISE NOTICE 'PASS: reviewed function definitions and ACL';
END
$test$;

SELECT count(*) AS before_auth FROM auth.users \gset
SELECT md5(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id)::text,'[]'))
       AS before_profiles FROM public.app_profiles p \gset
SELECT md5(coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.user_id)::text,'[]'))
       AS before_access FROM public.app_user_access a \gset
SELECT md5(coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id)::text,'[]'))
       AS before_requests FROM public.app_access_requests r \gset
SELECT md5(coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.request_id)::text,'[]'))
       AS before_sessions FROM public.app_registration_sessions s \gset

DO $test$
DECLARE
    v_user uuid := gen_random_uuid();
    v_email text := 'panda-register-' || v_user || '@example.invalid';
    v_request uuid;
    v_reviewer uuid;
    v_token text := md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text);
BEGIN
    SELECT user_id INTO STRICT v_reviewer FROM public.app_user_access
    WHERE admin_level='senior_admin' AND is_blocked IS FALSE
    ORDER BY user_id LIMIT 1;

    PERFORM public.app_submit_access_request('Test','Registration',v_email,NULL,NULL);
    SELECT id INTO STRICT v_request FROM public.app_access_requests
    WHERE email=v_email AND status='pending';

    UPDATE public.app_access_requests
    SET status='approved', assigned_system_role='procurement',
        assigned_category_marketplace=NULL, reviewed_by=v_reviewer,
        reviewed_at=now(), approved_user_id=NULL
    WHERE id=v_request AND status='pending';
    IF NOT FOUND THEN RAISE EXCEPTION 'Fixture approval failed'; END IF;

    INSERT INTO public.app_registration_sessions(request_id,token_hash,expires_at)
    VALUES(v_request,v_token,now()+interval '1 hour')
    ON CONFLICT(request_id) DO UPDATE
    SET token_hash=excluded.token_hash, expires_at=excluded.expires_at, consumed_at=NULL;

    PERFORM set_config('panda_test.registration_user',v_user::text,true);
    PERFORM set_config('panda_test.registration_email',v_email,true);
    PERFORM set_config('panda_test.registration_request',v_request::text,true);
    PERFORM set_config('panda_test.registration_token',v_token,true);
    RAISE NOTICE 'PASS: synthetic approved request and registration session';
END
$test$;

SELECT pg_has_role(current_user,'supabase_auth_admin','SET') AS can_set_auth_role \gset
\if :can_set_auth_role
    SET LOCAL ROLE supabase_auth_admin;
    \echo Auth INSERT as supabase_auth_admin
\else
    \echo Auth INSERT as postgres; Auth role covered by CI
\endif
DO $test$
BEGIN
    INSERT INTO auth.users(id,email,aud,role,created_at,updated_at,raw_user_meta_data)
    VALUES(current_setting('panda_test.registration_user')::uuid,
           current_setting('panda_test.registration_email'),
           'authenticated','authenticated',now(),now(),
           '{"first_name":"Initial","last_name":"Metadata","admin_level":"senior_admin"}');
    RAISE NOTICE 'PASS: new Auth user created';
END
$test$;
RESET ROLE;

DO $test$
DECLARE v_user uuid := current_setting('panda_test.registration_user')::uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.app_profiles
        WHERE id=v_user AND email=current_setting('panda_test.registration_email')
          AND first_name='Initial' AND last_name='Metadata')
       OR NOT EXISTS (SELECT 1 FROM public.app_user_access
        WHERE user_id=v_user AND admin_level='none' AND system_role IS NULL
          AND category_marketplace IS NULL AND is_blocked IS FALSE)
    THEN RAISE EXCEPTION 'Initial user state mismatch'; END IF;
    RAISE NOTICE 'PASS: automatic profile and unprivileged initial access';
END
$test$;

SET LOCAL ROLE service_role;
DO $test$
DECLARE
    v_user uuid := current_setting('panda_test.registration_user')::uuid;
    v_request uuid := current_setting('panda_test.registration_request')::uuid;
BEGIN
    BEGIN
        PERFORM public.app_finalize_self_registration(v_request,v_user,repeat('0',64));
        RAISE EXCEPTION 'Wrong token accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Сессия регистрации недействительна' THEN RAISE; END IF;
        RAISE NOTICE 'PASS: wrong token rejected';
    END;
END
$test$;
RESET ROLE;

DO $test$
DECLARE
    v_user uuid := current_setting('panda_test.registration_user')::uuid;
    v_request uuid := current_setting('panda_test.registration_request')::uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.app_profiles
        WHERE id=v_user AND first_name='Initial' AND last_name='Metadata')
       OR NOT EXISTS (SELECT 1 FROM public.app_user_access
        WHERE user_id=v_user AND admin_level='none' AND system_role IS NULL
          AND category_marketplace IS NULL AND is_blocked IS FALSE)
       OR NOT EXISTS (SELECT 1 FROM public.app_access_requests
        WHERE id=v_request AND status='approved' AND approved_user_id IS NULL)
       OR NOT EXISTS (SELECT 1 FROM public.app_registration_sessions
        WHERE request_id=v_request AND consumed_at IS NULL)
    THEN RAISE EXCEPTION 'Wrong token changed state'; END IF;
    RAISE NOTICE 'PASS: rejected registration did not mutate state';
END
$test$;

SET LOCAL ROLE service_role;
DO $test$
DECLARE
    v_user uuid := current_setting('panda_test.registration_user')::uuid;
    v_request uuid := current_setting('panda_test.registration_request')::uuid;
    v_token text := current_setting('panda_test.registration_token');
BEGIN
    IF public.app_finalize_self_registration(v_request,v_user,v_token) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Registration failed'; END IF;
    RAISE NOTICE 'PASS: new-user registration finalized';
    BEGIN
        PERFORM public.app_finalize_self_registration(v_request,v_user,v_token);
        RAISE EXCEPTION 'Consumed token accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Сессия регистрации недействительна' THEN RAISE; END IF;
        RAISE NOTICE 'PASS: consumed token rejected';
    END;
END
$test$;
RESET ROLE;

DO $test$
DECLARE
    v_user uuid := current_setting('panda_test.registration_user')::uuid;
    v_request uuid := current_setting('panda_test.registration_request')::uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.app_profiles
        WHERE id=v_user AND first_name='Test' AND last_name='Registration'
          AND email=current_setting('panda_test.registration_email'))
       OR NOT EXISTS (SELECT 1 FROM public.app_user_access
        WHERE user_id=v_user AND admin_level='none' AND system_role='procurement'
          AND category_marketplace IS NULL AND is_blocked IS FALSE
          AND must_change_password IS FALSE)
       OR NOT EXISTS (SELECT 1 FROM public.app_access_requests
        WHERE id=v_request AND status='approved' AND approved_user_id=v_user)
       OR NOT EXISTS (SELECT 1 FROM public.app_registration_sessions
        WHERE request_id=v_request AND consumed_at IS NOT NULL)
    THEN RAISE EXCEPTION 'Final registration state mismatch'; END IF;
    RAISE NOTICE 'PASS: profile, assigned role, approved user and consumed session';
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
    AND ((SELECT md5(coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id)::text,'[]'))
           FROM public.app_access_requests r) = :'before_requests')
    AND ((SELECT md5(coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.request_id)::text,'[]'))
           FROM public.app_registration_sessions s) = :'before_sessions')
)::integer AS rollback_verified;
COMMIT;
\echo PASS: new-user registration rehearsal completed and rolled back
