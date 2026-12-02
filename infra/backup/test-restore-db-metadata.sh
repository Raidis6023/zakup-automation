#!/usr/bin/env bash
# Real PostgreSQL 17 regression for restore_db, on a disposable CI container only.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || {
  echo 'Use only a disposable GitHub-hosted CI runner' >&2; exit 78;
}
source "$(dirname -- "${BASH_SOURCE[0]}")/compare-local-postgres.sh"
log=$(mktemp -d)
id=
trap 'if [[ $id =~ ^[0-9a-f]{64}$ ]]; then docker_local rm -f -v "$id" >/dev/null; fi; rm -rf -- "$log"' EXIT
id=$(docker_local run -d --network none --restart no \
  -e POSTGRES_USER=supabase_admin -e POSTGRES_PASSWORD=synthetic-ci-only \
  -e PGPORT=55432 postgres:17 -p 55432)
[[ $id =~ ^[0-9a-f]{64}$ ]]
WORK=/var/run/postgresql
BIN=$(docker_local exec "$id" sh -c 'dirname "$(command -v psql)"')
ready=0
for _ in $(seq 1 60); do
  if pg pg_isready -h 127.0.0.1 -p 55432 -U supabase_admin -d postgres >/dev/null; then
    ready=1; break
  fi
  sleep 1
done
[[ $ready == 1 ]]
sql template1 -c 'CREATE ROLE fixture_reader;'
sql template1 -c 'CREATE DATABASE _supabase;'
# Synthetic only: exercise selected data hashes and the Vault completeness check
# without the Supabase extension. Real decryption is tested separately on mpvm.
sql postgres -c "CREATE SCHEMA auth; CREATE TABLE auth.users (id integer PRIMARY KEY, label text); INSERT INTO auth.users VALUES (1,'synthetic');" \
  -c "CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY); INSERT INTO storage.buckets VALUES ('synthetic'); CREATE TABLE storage.objects (id integer PRIMARY KEY); INSERT INTO storage.objects VALUES (1);" \
  -c "CREATE SCHEMA vault; CREATE TABLE vault.secrets (id integer PRIMARY KEY, secret text); INSERT INTO vault.secrets VALUES (1,'synthetic-only'); CREATE VIEW vault.decrypted_secrets AS SELECT id, secret AS decrypted_secret FROM vault.secrets;"
for db in postgres _supabase; do
  sql "$db" -c "GRANT CREATE ON DATABASE $db TO fixture_reader;" \
    -c "ALTER DATABASE $db SET \"app.settings.jwt_exp\" TO '3600';" \
    -c "ALTER ROLE fixture_reader IN DATABASE $db SET search_path TO public;" \
    -c "COMMENT ON DATABASE $db IS 'synthetic database comment';" \
    -c 'CREATE TABLE public.probe (id integer); INSERT INTO public.probe VALUES (42);' \
    -c 'GRANT SELECT ON public.probe TO fixture_reader;' \
    -c 'CREATE SCHEMA acl_fixture;'
  pg pg_dump -w -h "$WORK" -p 55432 -U supabase_admin -d "$db" --format=custom > "$log/$db.dump"
  printf 'BEGIN;\nGRANT USAGE ON SCHEMA acl_fixture TO fixture_reader;\nCOMMIT;\n' > "$log/$db.sql"
done
# Add the intended sidecar privilege to the reference after dump creation.
for db in postgres _supabase; do
  sql "$db" -c 'GRANT USAGE ON SCHEMA acl_fixture TO fixture_reader;'
  capture_state "$db" "$log/$db.source" pg_input psql -h "$WORK" -p 55432
done
# Capture an archived fingerprint using the actual PostgreSQL report query.
reference_image=$(docker_local inspect -f '{{.Image}}' "$id")
capture_reference "$reference_image" "$log/reference-before.json" pg_input psql -h "$WORK" -p 55432
for db in postgres _supabase; do
  sql template1 -c "DROP DATABASE $db;"
  restore_db "$db" "$log/$db.dump" "$log/$db.sql"
  [[ $(sql "$db" -c "SELECT has_database_privilege('fixture_reader', current_database(), 'CREATE');") == t ]]
  [[ $(sql "$db" -c 'SHOW app.settings.jwt_exp;') == 3600 ]]
  [[ $(sql "$db" -c "SELECT 'search_path=public' = ANY(setconfig) FROM pg_db_role_setting WHERE setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database()) AND setrole='fixture_reader'::regrole;") == t ]]
  [[ $(sql "$db" -c "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database();") == 'synthetic database comment' ]]
  [[ $(sql "$db" -c "SELECT has_table_privilege('fixture_reader', 'public.probe', 'SELECT') AND has_schema_privilege('fixture_reader', 'acl_fixture', 'USAGE');") == t ]]
  [[ $(sql "$db" -c 'SELECT id FROM public.probe;') == 42 ]]
  capture_state "$db" "$log/$db.restored" pg_input psql -h "$WORK" -p 55432
  compare_reports "$log/$db.source" "$log/$db.restored"
  echo "PASS: $db database metadata, table and sidecar restored"
done
capture_reference "$reference_image" "$log/reference-after.json" pg_input psql -h "$WORK" -p 55432
cmp "$log/reference-before.json" "$log/reference-after.json"
echo 'PASS: archived fingerprint matches after both database restores'
sql postgres -c 'REVOKE CREATE ON DATABASE postgres FROM fixture_reader;'
capture_state postgres "$log/acl-drift" pg_input psql -h "$WORK" -p 55432
if compare_reports "$log/postgres.source" "$log/acl-drift"; then exit 1; fi
capture_reference "$reference_image" "$log/reference-drift.json" pg_input psql -h "$WORK" -p 55432
if cmp -s "$log/reference-before.json" "$log/reference-drift.json"; then exit 1; fi
sql postgres -c 'GRANT CREATE ON DATABASE postgres TO fixture_reader;'
sql postgres -c "UPDATE auth.users SET label='changed';"
capture_state postgres "$log/data-drift" pg_input psql -h "$WORK" -p 55432
if compare_reports "$log/postgres.source" "$log/data-drift"; then exit 1; fi
sql postgres -c 'CREATE OR REPLACE VIEW vault.decrypted_secrets AS SELECT id, NULL::text AS decrypted_secret FROM vault.secrets;'
set +e
(set -e; capture_state postgres "$log/bad-vault" pg_input psql -h "$WORK" -p 55432)
rc=$?
set -e
[[ "$rc" == 78 ]]
echo 'PASS: ACL drift, data drift and incomplete Vault rejected'

