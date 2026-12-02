-- Administrative correction candidate; not an historical migration.
-- Install only after review and isolated rehearsal, under the deploy lock.
-- This protects the application access-row invariant, including hard-delete
-- cascades from auth.users. It does NOT prove that a remaining user can log in.
BEGIN;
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
    IF NOT EXISTS (
        SELECT 1 FROM pg_class c
        WHERE c.oid = 'public.app_user_access'::regclass
          AND c.relkind = 'r'
          AND pg_get_userbyid(c.relowner) = 'postgres'
    ) THEN
        RAISE EXCEPTION 'Unexpected access table ownership or type';
    END IF;
END
$guard$;

LOCK TABLE public.app_user_access IN SHARE ROW EXCLUSIVE MODE;

DO $guard$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        WHERE c.conrelid = 'public.app_user_access'::regclass
          AND c.confrelid = 'auth.users'::regclass
          AND c.contype = 'f'
          AND c.confdeltype = 'c'
          AND c.convalidated
          AND NOT c.condeferrable
          AND c.conkey = ARRAY[(SELECT attnum FROM pg_attribute
              WHERE attrelid = c.conrelid AND attname = 'user_id'
                AND NOT attisdropped)]
          AND c.confkey = ARRAY[(SELECT attnum FROM pg_attribute
              WHERE attrelid = c.confrelid AND attname = 'id'
                AND NOT attisdropped)]
    ) THEN
        RAISE EXCEPTION 'Expected validated Auth deletion cascade not found';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.app_user_access
        WHERE admin_level = 'senior_admin' AND is_blocked IS FALSE
    ) THEN
        RAISE EXCEPTION 'No active senior administrator before installation';
    END IF;
END
$guard$;

CREATE FUNCTION public.panda_guard_active_senior()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $guard$
BEGIN
    IF TG_RELID <> 'public.app_user_access'::regclass THEN
        RAISE EXCEPTION 'Unexpected guard target';
    END IF;

    IF TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'Truncating user access is not allowed'
            USING ERRCODE = '23514';
    END IF;

    IF TG_OP NOT IN ('UPDATE', 'DELETE') THEN
        RAISE EXCEPTION 'Unexpected guard operation';
    END IF;

    IF OLD.admin_level = 'senior_admin' AND OLD.is_blocked IS FALSE THEN
        IF TG_OP = 'UPDATE' THEN
            IF NEW.admin_level = 'senior_admin' AND NEW.is_blocked IS FALSE THEN
                RETURN NEW;
            END IF;
        END IF;

        -- The existing administrative RPCs acquire the same table lock.
        -- Direct/cascading writes already hold ROW EXCLUSIVE. NOWAIT prevents
        -- a blocking lock-upgrade cycle between competing writers. A conflict
        -- aborts this operation; callers must retry from authorization.
        IF current_setting('transaction_isolation') <> 'read committed' THEN
            RAISE EXCEPTION 'Unsupported transaction isolation for senior access removal'
                USING ERRCODE = '0A000';
        END IF;
        LOCK TABLE public.app_user_access
            IN SHARE ROW EXCLUSIVE MODE NOWAIT;

        -- VOLATILE function under READ COMMITTED reads fresh state after lock.
        -- Exclude the OLD row even in a BEFORE trigger; prior row changes in
        -- the same statement must also be visible.
        IF NOT EXISTS (
            SELECT 1 FROM public.app_user_access a
            WHERE a.user_id <> OLD.user_id
              AND a.admin_level = 'senior_admin'
              AND a.is_blocked IS FALSE
        ) THEN
            RAISE EXCEPTION 'Cannot remove the last active senior administrator'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END
$guard$;

REVOKE ALL ON FUNCTION public.panda_guard_active_senior()
FROM PUBLIC, anon, authenticated, authenticator, service_role;

-- The trigger is invoked by PostgreSQL, not exposed as an application RPC.
-- Reject other grants introduced by schema/default privileges.
DO $guard$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(p.proacl) a
        WHERE p.oid = 'public.panda_guard_active_senior()'::regprocedure
          AND a.grantee <> p.proowner
    ) THEN
        RAISE EXCEPTION 'Unexpected guard function ACL';
    END IF;
END
$guard$;

CREATE TRIGGER panda_preserve_active_senior_row
BEFORE UPDATE OR DELETE ON public.app_user_access
FOR EACH ROW EXECUTE FUNCTION public.panda_guard_active_senior();

CREATE TRIGGER panda_preserve_active_senior_truncate
BEFORE TRUNCATE ON public.app_user_access
FOR EACH STATEMENT EXECUTE FUNCTION public.panda_guard_active_senior();

COMMIT;
