-- Administrative ACL correction, not a historical migration.
-- Only after isolated rehearsal and operator approval.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
    IF current_user <> 'postgres' OR current_database() <> 'postgres'
       OR pg_is_in_recovery() OR current_setting('server_version_num')::int < 170000
    THEN RAISE EXCEPTION 'Unexpected database context'; END IF;
END
$guard$;
LOCK TABLE public.ozon_fbo_replenishment_runs,
    public.ozon_fbo_replenishment_items IN SHARE ROW EXCLUSIVE MODE;

DO $guard$
DECLARE
    stage integer;
    obj record;
    expected_roles text[];
    expected_privileges text[];
    role_row record;
    privilege text;
    seq_oid oid := 'public.ozon_fbo_replenishment_items_id_seq'::regclass;
    items_oid oid := 'public.ozon_fbo_replenishment_items'::regclass;
    runs_oid oid := 'public.ozon_fbo_replenishment_runs'::regclass;
BEGIN
    IF (SELECT count(*) FROM pg_roles WHERE rolname IN
        ('anon','authenticated','authenticator','service_role')) <> 4
       OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role'
           AND rolbypassrls)
       OR EXISTS (SELECT 1 FROM pg_roles r WHERE rolname IN ('anon','authenticated')
           AND (r.rolsuper OR r.rolcreaterole OR r.rolbypassrls OR EXISTS (
               SELECT 1 FROM pg_roles g WHERE g.oid<>r.oid
                 AND (pg_has_role(r.oid,g.oid,'USAGE') OR pg_has_role(r.oid,g.oid,'SET')))))
    THEN RAISE EXCEPTION 'Unexpected client role attributes or membership'; END IF;
    IF (SELECT count(*) FROM pg_class c WHERE c.oid IN (items_oid,runs_oid)
        AND c.relkind='r' AND pg_get_userbyid(c.relowner)='postgres'
        AND c.relrowsecurity AND NOT c.relforcerowsecurity AND c.reloptions IS NULL) <> 2
       OR EXISTS (SELECT 1 FROM pg_policy WHERE polrelid IN (items_oid,runs_oid))
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid IN (items_oid,runs_oid)
           AND attnum>0 AND NOT attisdropped AND attacl IS NOT NULL)
    THEN RAISE EXCEPTION 'Unexpected table security metadata'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid=seq_oid
        AND c.relkind='S' AND pg_get_userbyid(c.relowner)='postgres')
       OR NOT EXISTS (SELECT 1 FROM pg_depend d JOIN pg_attribute a
          ON a.attrelid=d.refobjid AND a.attnum=d.refobjsubid
          WHERE d.classid='pg_class'::regclass AND d.refclassid='pg_class'::regclass
            AND d.objid=seq_oid AND d.refobjid=items_oid AND d.deptype='i'
            AND a.attname='id' AND a.attidentity='a' AND NOT a.attisdropped)
       OR (SELECT count(*) FROM pg_depend d JOIN pg_class c ON c.oid=d.objid
          WHERE d.classid='pg_class'::regclass AND d.refclassid='pg_class'::regclass
            AND d.refobjid IN (items_oid,runs_oid) AND d.deptype IN ('a','i')
            AND c.relkind='S') <> 1
    THEN RAISE EXCEPTION 'Unexpected identity sequence'; END IF;
    IF EXISTS (SELECT 1 FROM pg_depend d JOIN pg_rewrite w ON w.oid=d.objid
        JOIN pg_class c ON c.oid=w.ev_class
        WHERE d.classid='pg_rewrite'::regclass AND d.refclassid='pg_class'::regclass
          AND d.refobjid IN (items_oid,runs_oid) AND c.relkind IN ('v','m'))
       OR EXISTS (SELECT 1 FROM pg_publication_tables p WHERE p.schemaname='public'
          AND p.tablename IN ('ozon_fbo_replenishment_items','ozon_fbo_replenishment_runs'))
    THEN RAISE EXCEPTION 'Unexpected view or publication'; END IF;

    FOR stage IN 0..1 LOOP
        expected_roles := CASE WHEN stage=0
            THEN ARRAY['anon','authenticated','postgres','service_role']
            ELSE ARRAY['postgres','service_role'] END;
        FOR obj IN SELECT c.oid,c.relkind,c.relowner,c.relacl,
            c.oid::regclass::text AS name
            FROM pg_class c WHERE c.oid IN (items_oid,runs_oid,seq_oid)
        LOOP
            expected_privileges := CASE WHEN obj.relkind='S'
                THEN ARRAY['SELECT','UPDATE','USAGE']
                ELSE ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] END;
            IF (SELECT count(*) FROM aclexplode(obj.relacl)) <>
                 cardinality(expected_roles)*cardinality(expected_privileges)
               OR EXISTS (SELECT 1 FROM aclexplode(obj.relacl) a
                  LEFT JOIN pg_roles g ON g.oid=a.grantee
                  WHERE a.grantor<>obj.relowner OR a.is_grantable
                     OR NOT coalesce(g.rolname::text=ANY(expected_roles),false)
                     OR NOT (a.privilege_type=ANY(expected_privileges)))
               OR EXISTS (SELECT 1 FROM unnest(expected_roles) AS er(name)
                  CROSS JOIN unnest(expected_privileges) AS ep(name)
                  WHERE NOT EXISTS (SELECT 1 FROM aclexplode(obj.relacl) a
                    JOIN pg_roles g ON g.oid=a.grantee
                    WHERE g.rolname=er.name AND a.privilege_type=ep.name))
            THEN RAISE EXCEPTION 'Unexpected ACL at stage %: %',stage,obj.name; END IF;
            FOR role_row IN SELECT oid,rolname FROM pg_roles WHERE rolname IN
                ('anon','authenticated','authenticator','service_role')
            LOOP
                FOREACH privilege IN ARRAY expected_privileges LOOP
                    IF (CASE WHEN obj.relkind='S'
                        THEN has_sequence_privilege(role_row.oid,obj.oid,privilege)
                        ELSE has_table_privilege(role_row.oid,obj.oid,privilege) END)
                        IS DISTINCT FROM (role_row.rolname::text=ANY(expected_roles))
                    THEN RAISE EXCEPTION 'Unexpected effective ACL at stage %: % / % / %',
                        stage,obj.name,role_row.rolname,privilege; END IF;
                END LOOP;
                IF stage=1 AND obj.relkind='r' AND role_row.rolname IN
                    ('anon','authenticated','authenticator') AND
                    has_any_column_privilege(role_row.oid,obj.oid,'SELECT,INSERT,UPDATE,REFERENCES')
                THEN RAISE EXCEPTION 'Unexpected residual column rights: %',obj.name; END IF;
            END LOOP;
        END LOOP;
        IF stage=0 THEN
            REVOKE ALL ON TABLE public.ozon_fbo_replenishment_runs,
                public.ozon_fbo_replenishment_items FROM anon, authenticated;
            REVOKE ALL ON SEQUENCE public.ozon_fbo_replenishment_items_id_seq
                FROM anon, authenticated;
        END IF;
    END LOOP;
    RAISE NOTICE 'PASS: table and identity sequence ACL restricted; owner and service_role unchanged';
END
$guard$;
COMMIT;
