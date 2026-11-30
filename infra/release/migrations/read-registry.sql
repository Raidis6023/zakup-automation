-- Run with psql -X -qAt -v ON_ERROR_STOP=1 as postgres.
-- Read-only capture: no application records or SQL bodies.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
SELECT jsonb_build_object(
    'state', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'singleton', singleton, 'format_version', format_version,
        'baseline_commit', baseline_commit))
        FROM panda_migrations.registry_state), '[]'::jsonb),
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'name', name, 'git_blob', git_blob, 'sha256', sha256, 'kind', kind,
        'release_commit', release_commit, 'has_applied_at', applied_at IS NOT NULL)
        ORDER BY name) FROM panda_migrations.migration_registry), '[]'::jsonb),
    'protected', current_user = 'postgres'
        AND (SELECT pg_get_userbyid(nspowner) = 'postgres' FROM pg_namespace
             WHERE nspname = 'panda_migrations')
        AND (SELECT count(*) = 2 AND bool_and(pg_get_userbyid(c.relowner) = 'postgres')
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'panda_migrations' AND c.relkind = 'r'
               AND c.relname IN ('registry_state', 'migration_registry'))
        AND (SELECT count(*) = 3 AND bool_and(
            NOT pg_has_role(oid, 'postgres', 'SET')
            AND NOT has_schema_privilege(oid, 'panda_migrations', 'USAGE,CREATE')
            AND NOT has_table_privilege(oid, 'panda_migrations.registry_state',
                'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
            AND NOT has_table_privilege(oid, 'panda_migrations.migration_registry',
                'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
            AND NOT has_any_column_privilege(oid, 'panda_migrations.registry_state',
                'SELECT,INSERT,UPDATE,REFERENCES')
            AND NOT has_any_column_privilege(oid, 'panda_migrations.migration_registry',
                'SELECT,INSERT,UPDATE,REFERENCES'))
            FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role'))
        AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator' AND (
            pg_has_role(oid, 'postgres', 'SET')
            OR has_schema_privilege(oid, 'panda_migrations', 'USAGE,CREATE')
            OR has_table_privilege(oid, 'panda_migrations.registry_state',
                'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
            OR has_table_privilege(oid, 'panda_migrations.migration_registry',
                'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
            OR has_any_column_privilege(oid, 'panda_migrations.registry_state', 'SELECT,INSERT,UPDATE,REFERENCES')
            OR has_any_column_privilege(oid, 'panda_migrations.migration_registry', 'SELECT,INSERT,UPDATE,REFERENCES')))
);
COMMIT;
