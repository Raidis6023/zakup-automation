-- Administrative ACL correction, not a historical migration.
-- Apply only after successful isolated rehearsal and operator approval.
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
LOCK TABLE public.ozon_fbo_replenishment_runs,
    public.ozon_fbo_replenishment_items IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE panda_reviewed_ozon_triggers (
    signature text PRIMARY KEY, digest text NOT NULL,
    relation text NOT NULL, trigger_name text NOT NULL,
    trigger_type integer NOT NULL, trigger_definition text NOT NULL
) ON COMMIT DROP;
INSERT INTO pg_temp.panda_reviewed_ozon_triggers VALUES
    ('public.ozon_fbo_replenishment_item_before_write()', '81feb9246caa3c7711a00a99096d8fdf', 'public.ozon_fbo_replenishment_items', 'ozon_fbo_replenishment_item_before_write_trg', 23, 'CREATE TRIGGER ozon_fbo_replenishment_item_before_write_trg BEFORE INSERT OR UPDATE OF calculated_need, product_id ON public.ozon_fbo_replenishment_items FOR EACH ROW EXECUTE FUNCTION public.ozon_fbo_replenishment_item_before_write()'),
    ('public.ozon_fbo_replenishment_run_before_finish()', '713e724c8bee4be6efda6ca23493b24d', 'public.ozon_fbo_replenishment_runs', 'ozon_fbo_replenishment_run_before_finish_trg', 19, 'CREATE TRIGGER ozon_fbo_replenishment_run_before_finish_trg BEFORE UPDATE OF status ON public.ozon_fbo_replenishment_runs FOR EACH ROW EXECUTE FUNCTION public.ozon_fbo_replenishment_run_before_finish()');

DO $guard$
DECLARE f record; v_oid oid;
BEGIN
    FOR f IN SELECT * FROM pg_temp.panda_reviewed_ozon_triggers LOOP
        v_oid := to_regprocedure(f.signature);
        IF NOT EXISTS (SELECT 1 FROM pg_proc p
            WHERE p.oid=v_oid AND p.prosecdef AND p.provolatile='v'
              AND p.prorettype='trigger'::regtype
              AND pg_get_userbyid(p.proowner)='postgres'
              AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
              AND p.proconfig=ARRAY['search_path=public']
              AND md5(pg_get_functiondef(p.oid))=f.digest)
        THEN RAISE EXCEPTION 'Unexpected function: %', f.signature; END IF;
        IF (SELECT count(*) FROM pg_trigger WHERE tgfoid=v_oid) <> 1
           OR NOT EXISTS (SELECT 1 FROM pg_trigger t
               WHERE t.tgfoid=v_oid AND t.tgrelid=to_regclass(f.relation)
                 AND t.tgname=f.trigger_name AND t.tgtype=f.trigger_type
                 AND NOT t.tgisinternal AND t.tgenabled='O'
                 AND pg_get_triggerdef(t.oid,true)=f.trigger_definition)
        THEN RAISE EXCEPTION 'Unexpected trigger binding: %', f.signature; END IF;
        IF (SELECT array_agg(coalesce(r.rolname::text,'PUBLIC') ORDER BY coalesce(r.rolname::text,'PUBLIC') COLLATE "C")
            FROM pg_proc p
            CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            LEFT JOIN pg_roles r ON r.oid=a.grantee
            WHERE p.oid=v_oid AND a.grantor=p.proowner
              AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
           IS DISTINCT FROM ARRAY['PUBLIC','anon','authenticated','postgres','service_role']::text[]
           OR (SELECT count(*) FROM pg_proc p
               CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
               WHERE p.oid=v_oid) <> 5
           OR EXISTS (SELECT 1 FROM pg_roles r
               WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
                 AND NOT has_function_privilege(r.oid,v_oid,'EXECUTE'))
        THEN RAISE EXCEPTION 'Unexpected original ACL: %', f.signature; END IF;
    END LOOP;
END
$guard$;

REVOKE ALL ON FUNCTION
    public.ozon_fbo_replenishment_item_before_write(),
    public.ozon_fbo_replenishment_run_before_finish()
FROM PUBLIC, anon, authenticated, authenticator, service_role;

DO $guard$
DECLARE f record; v_oid oid;
BEGIN
    FOR f IN SELECT * FROM pg_temp.panda_reviewed_ozon_triggers LOOP
        v_oid := to_regprocedure(f.signature);
        IF md5(pg_get_functiondef(v_oid)) IS DISTINCT FROM f.digest
           OR (SELECT count(*) FROM pg_trigger WHERE tgfoid=v_oid) <> 1
           OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgfoid=v_oid
               AND t.tgenabled='O' AND pg_get_triggerdef(t.oid,true)=f.trigger_definition)
           OR EXISTS (SELECT 1 FROM pg_proc p
               CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
               WHERE p.oid=v_oid AND a.grantee<>p.proowner)
           OR EXISTS (SELECT 1 FROM pg_roles r
               WHERE r.rolname IN ('anon','authenticated','authenticator','service_role')
                 AND has_function_privilege(r.oid,v_oid,'EXECUTE'))
        THEN RAISE EXCEPTION 'Postcondition failed: %', f.signature; END IF;
        RAISE NOTICE 'PASS: owner-only trigger function %', f.signature;
    END LOOP;
END
$guard$;
COMMIT;
