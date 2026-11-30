\set ON_ERROR_STOP on
SET search_path = pg_catalog;

-- pg_dump treats pg_init_privs as the baseline for extension-created ACLs.
-- If the extension dependency is gone, no extension script will recreate
-- those privileges on restore. Export the current schema ACL explicitly.
DO $check$
DECLARE
    unsupported text;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_roles
        WHERE rolname = current_user
          AND rolsuper
    ) THEN
        RAISE EXCEPTION 'superuser required to export orphaned extension ACLs';
    END IF;

    SELECT string_agg(
        format('%s/%s/%s', p.classoid::regclass, p.objoid, p.objsubid),
        E'\n' ORDER BY p.classoid, p.objoid, p.objsubid
    )
    INTO unsupported
    FROM pg_catalog.pg_init_privs p
    WHERE p.privtype = 'e'
      AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_depend d
          WHERE d.classid = p.classoid
            AND d.objid = p.objoid
            AND d.objsubid = p.objsubid
            AND d.refclassid = 'pg_catalog.pg_extension'::regclass
            AND d.deptype = 'e'
      )
      AND NOT (
          p.classoid = 'pg_catalog.pg_namespace'::regclass
          AND p.objsubid = 0
      );

    IF unsupported IS NOT NULL THEN
        RAISE EXCEPTION 'unsupported orphaned extension ACL objects: %', unsupported;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_init_privs p
        WHERE p.classoid = 'pg_catalog.pg_namespace'::regclass
          AND p.objsubid = 0
          AND p.privtype = 'e'
          AND NOT EXISTS (
              SELECT 1
              FROM pg_catalog.pg_depend d
              WHERE d.classid = p.classoid
                AND d.objid = p.objoid
                AND d.objsubid = p.objsubid
                AND d.refclassid = 'pg_catalog.pg_extension'::regclass
                AND d.deptype = 'e'
          )
          AND NOT EXISTS (
              SELECT 1
              FROM pg_catalog.pg_namespace n
              WHERE n.oid = p.objoid
          )
    ) THEN
        RAISE EXCEPTION 'orphaned extension ACL references a missing schema';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_init_privs p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.objoid
        WHERE p.classoid = 'pg_catalog.pg_namespace'::regclass
          AND p.objsubid = 0
          AND p.privtype = 'e'
          AND n.nspname <> 'public'
          AND NOT EXISTS (
              SELECT 1
              FROM pg_catalog.pg_depend d
              WHERE d.classid = p.classoid
                AND d.objid = p.objoid
                AND d.objsubid = p.objsubid
                AND d.refclassid = 'pg_catalog.pg_extension'::regclass
                AND d.deptype = 'e'
          )
          AND EXISTS (
              SELECT 1
              FROM pg_catalog.aclexplode(
                  COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))
              ) a
              WHERE a.grantor <> n.nspowner
          )
    ) THEN
        RAISE EXCEPTION 'orphaned schema ACL contains a non-owner grantor; refusing lossy export';
    END IF;
END
$check$;

SELECT '-- Generated from orphaned pg_init_privs extension schema ACLs.';
SELECT 'SET search_path = pg_catalog;';
SELECT 'BEGIN;';

WITH affected AS (
    SELECT n.oid, n.nspname, n.nspowner, n.nspacl,
           owner.rolname AS owner_name
    FROM pg_catalog.pg_init_privs p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.objoid
    JOIN pg_catalog.pg_roles owner ON owner.oid = n.nspowner
    WHERE p.classoid = 'pg_catalog.pg_namespace'::regclass
      AND p.objsubid = 0
      AND p.privtype = 'e'
      AND n.nspname <> 'public'
      AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_depend d
          WHERE d.classid = p.classoid
            AND d.objid = p.objoid
            AND d.objsubid = p.objsubid
            AND d.refclassid = 'pg_catalog.pg_extension'::regclass
            AND d.deptype = 'e'
      )
),
commands AS (
    SELECT nspname, 0 AS ord,
           pg_catalog.format('SET ROLE %I;', owner_name) AS command
    FROM affected
    UNION ALL
    SELECT a.nspname, 1,
           pg_catalog.format('REVOKE ALL PRIVILEGES ON SCHEMA %I FROM PUBLIC;', a.nspname)
    FROM affected a
    UNION ALL
    SELECT a.nspname, 2,
           pg_catalog.format('REVOKE ALL PRIVILEGES ON SCHEMA %I FROM %I;', a.nspname, r.rolname)
    FROM affected a
    CROSS JOIN pg_catalog.pg_roles r
    WHERE r.oid <> a.nspowner
    UNION ALL
    SELECT a.nspname, 3,
           pg_catalog.format(
               'GRANT %s ON SCHEMA %I TO %s%s;',
               string_agg(x.privilege_type, ', ' ORDER BY x.privilege_type),
               a.nspname,
               CASE WHEN x.grantee = 0 THEN 'PUBLIC'
                    ELSE pg_catalog.format('%I', grantee.rolname) END,
               CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
           )
    FROM affected a
    CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(a.nspacl, pg_catalog.acldefault('n', a.nspowner))
    ) x
    LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid = x.grantee
    WHERE x.grantee <> a.nspowner
    GROUP BY a.nspname, x.grantee, grantee.rolname, x.is_grantable
    UNION ALL
    SELECT nspname, 4, 'RESET ROLE;'
    FROM affected
)
SELECT command
FROM commands
ORDER BY nspname COLLATE "C", ord, command;

SELECT 'COMMIT;';
