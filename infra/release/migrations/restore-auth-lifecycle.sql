-- Administrative correction candidate; not a historical migration.
-- Apply only to an approved target after isolated rehearsal.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() THEN
        RAISE EXCEPTION 'Unexpected database context';
    END IF;
END
$guard$;
LOCK TABLE auth.users, public.app_profiles, public.app_user_access
    IN SHARE ROW EXCLUSIVE MODE;

DO $guard$
DECLARE
    v_item record;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_trigger
        WHERE tgrelid = 'auth.users'::regclass AND NOT tgisinternal)
    THEN
        RAISE EXCEPTION 'Unexpected existing Auth triggers';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_class
        WHERE oid = 'auth.users'::regclass
          AND pg_get_userbyid(relowner) = 'supabase_auth_admin')
    THEN
        RAISE EXCEPTION 'Unexpected Auth owner';
    END IF;
    IF EXISTS (
        SELECT 1 FROM auth.users u
        WHERE NOT EXISTS (SELECT 1 FROM public.app_profiles p WHERE p.id=u.id)
           OR NOT EXISTS (SELECT 1 FROM public.app_user_access a WHERE a.user_id=u.id)
    ) THEN
        RAISE EXCEPTION 'Existing Auth accounts require reconciliation first';
    END IF;
    FOR v_item IN SELECT * FROM (VALUES
        ('public.app_handle_new_auth_user()', 'bcf404998cd705b21c1663b42d9ad51c'),
        ('public.app_sync_auth_email()', '42bd4ea70686b961c4e0e38dae0dab94')
    ) AS f(signature, digest)
    LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_proc p
            WHERE p.oid = to_regprocedure(v_item.signature)
              AND p.prorettype = 'trigger'::regtype
              AND p.prosecdef AND p.provolatile = 'v'
              AND pg_get_userbyid(p.proowner) = 'postgres'
              AND p.proconfig = ARRAY['search_path=""']
              AND md5(pg_get_functiondef(p.oid)) = v_item.digest)
        THEN
            RAISE EXCEPTION 'Unexpected lifecycle function: %', v_item.signature;
        END IF;
    END LOOP;
END
$guard$;

REVOKE ALL ON FUNCTION public.app_handle_new_auth_user(),
    public.app_sync_auth_email()
FROM PUBLIC, anon, authenticated, authenticator, service_role, supabase_auth_admin;

CREATE TRIGGER panda_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.app_handle_new_auth_user();

CREATE TRIGGER panda_auth_email_changed
AFTER UPDATE OF email ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.app_sync_auth_email();

DO $guard$
DECLARE
    v_item record;
BEGIN
    FOR v_item IN SELECT * FROM (VALUES
        ('public.app_handle_new_auth_user()', 'bcf404998cd705b21c1663b42d9ad51c'),
        ('public.app_sync_auth_email()', '42bd4ea70686b961c4e0e38dae0dab94')
    ) AS f(signature, digest)
    LOOP
        IF md5(pg_get_functiondef(to_regprocedure(v_item.signature)))
            IS DISTINCT FROM v_item.digest
        THEN
            RAISE EXCEPTION 'Lifecycle definition changed';
        END IF;
        IF EXISTS (
            SELECT 1 FROM pg_proc p
            CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
            WHERE p.oid = to_regprocedure(v_item.signature) AND a.grantee <> p.proowner
        ) OR EXISTS (
            SELECT 1 FROM pg_roles r
            WHERE rolname IN ('anon','authenticated','authenticator','service_role','supabase_auth_admin')
              AND has_function_privilege(r.oid,to_regprocedure(v_item.signature),'EXECUTE')
        ) THEN
            RAISE EXCEPTION 'Unexpected lifecycle function ACL: %', v_item.signature;
        END IF;
    END LOOP;
    IF (SELECT count(*) FROM pg_trigger
        WHERE tgrelid='auth.users'::regclass AND NOT tgisinternal AND tgenabled='O'
          AND ((tgname='panda_auth_user_created' AND tgtype=5
                AND tgfoid='public.app_handle_new_auth_user()'::regprocedure)
            OR (tgname='panda_auth_email_changed' AND tgtype=17
                AND tgfoid='public.app_sync_auth_email()'::regprocedure))
    ) <> 2 THEN
        RAISE EXCEPTION 'Unexpected lifecycle triggers';
    END IF;
    RAISE NOTICE 'PASS: lifecycle triggers and ACL verified before COMMIT';
END
$guard$;
COMMIT;
