-- One row only for the primary database and administrative session.
SELECT pg_catalog.jsonb_build_object(
    'system_identifier', c.system_identifier::text,
    'database_oid', d.oid::text,
    'database_name', d.datname::text
)
FROM pg_catalog.pg_control_system() c
JOIN pg_catalog.pg_database d ON d.datname = pg_catalog.current_database()
WHERE current_user = 'postgres'
  AND NOT pg_catalog.pg_is_in_recovery();
