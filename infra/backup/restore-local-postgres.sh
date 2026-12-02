#!/usr/bin/env bash
# Rehearse a trusted local format-3 snapshot, never restore onto an existing DB.
set -Eeuo pipefail
umask 077
ROOT=/srv/panda/backup-local/restore
WORK=/tmp/panda-rehearsal
BIN=/nix/var/nix/profiles/default/bin
PRELOAD=pg_stat_statements,pgaudit,plpgsql,plpgsql_check,pg_cron,pg_net,pgsodium,auto_explain,pg_tle,plan_filter,supabase_vault
die() { echo "RESTORE BLOCKED: $*" >&2; exit 78; }
docker_local() { env -u DOCKER_CONTEXT docker --host unix:///var/run/docker.sock "$@"; }
pg() { docker_local exec -u postgres "$id" "$BIN/$1" "${@:2}" </dev/null; }
pg_input() { docker_local exec -i -u postgres "$id" "$BIN/$1" "${@:2}"; }
sql() {
  local db="$1"; shift
  pg psql -X -w -qAt -h "$WORK" -p 55432 -U supabase_admin -d "$db" -v ON_ERROR_STOP=1 "$@"
}
sql_input() {
  pg_input psql -X -w -h "$WORK" -p 55432 -U supabase_admin -d "$1" -v ON_ERROR_STOP=1 -f -
}
restore_db() {
  local db="$1" dump="$2" acl="$3"
  # --create restores the archived database properties and ACL as well as objects.
  # No --clean and no --single-transaction: the database must not exist yet.
  [[ $(sql template1 -c "SELECT count(*) FROM pg_database WHERE datname='$db';") == 0 ]] || die "Database already exists: $db"
  pg_input pg_restore -w -h "$WORK" -p 55432 -U supabase_admin \
    --dbname=template1 --create --exit-on-error < "$dump" > "$log/$db.log" 2>&1
  sql_input "$db" < "$acl" > "$log/$db-acl.log" 2>&1
}
check_isolation() {
  [[ $(docker_local inspect -f '{{.HostConfig.NetworkMode}}|{{len .Mounts}}|{{len .HostConfig.PortBindings}}|{{.HostConfig.Privileged}}' "$id") == 'none|0|0|false' ]] || die 'Container is not isolated'
}
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ ${success:-0} != 1 && ${id:-} =~ ^[0-9a-f]{64}$ ]]; then
    docker_local cp "$id:$WORK/postgresql.log" "$log/postgresql.log" >/dev/null 2>&1 || true
    docker_local rm -f -v "$id" >/dev/null 2>&1 || echo "WARNING: clean up failed rehearsal $id manually" >&2
  fi
  if (( rc != 0 )); then echo "Protected logs: ${log:-not created}" >&2; fi
  exit "$rc"
}
# Root-private tree, no symlinks/traversal, all required inputs checksummed.
validate_bundle() {
  local bundle="$1" script_dir="$2"
  python3 -B -I - "$ROOT" "$bundle" "$script_dir" <<'PY'
import importlib.util
import re
import sys
from pathlib import Path
root, bundle, scripts = map(Path, sys.argv[1:])
spec = importlib.util.spec_from_file_location('admin', scripts.parent / 'release/migrations/admin-files.py')
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)
admin.private_directory(root)
admin.require(bundle.is_absolute() and root in bundle.parents and '..' not in bundle.parts, 'bundle must be beneath restore root')
with admin.directory_fd(bundle, {0}):
    pass
admin.require(not (bundle / 'SHA256SUMS').is_symlink() and (bundle / 'SHA256SUMS').is_file(), 'invalid checksum file')
required = {
    'manifest.txt', 'postgres.dump', 'postgres-globals.sql', 'postgres-objects.txt',
    'supabase-internal.dump', 'supabase-internal-objects.txt',
    'orphaned-extension-acls.sql', 'supabase-internal-orphaned-extension-acls.sql',
    'db-config/pgsodium_root.key', 'storage.tar', 'host-config/supabase.env',
    'host-config/panda.env', 'panda-secrets/supabase-secret-key', 'panda-secrets/cron-secret',
    'caddy-certs.tar', 'caddy-config.tar', 'caddy-image.tar', 'caddy-image.txt',
    'host-config/Caddyfile', 'host-config/compose.lan.yaml',
}
seen = set()
for line in (bundle / 'SHA256SUMS').read_text().splitlines():
    match = re.fullmatch(r'[0-9a-f]{64}  \./([A-Za-z0-9._/-]+)', line)
    admin.require(match is not None, 'invalid checksum entry')
    name = match[1]
    path = Path(name)
    admin.require(not path.is_absolute() and '..' not in path.parts and path.as_posix() == name and name not in seen, 'invalid checksum path')
    for component in (bundle / path, *(bundle / p for p in path.parents)):
        admin.require(not component.is_symlink(), 'symlinked checksum path')
    admin.require((bundle / path).is_file(), 'missing checksum file')
    seen.add(name)
admin.require(required <= seen, 'missing checksummed restore inputs')
PY
}
main() {
  [[ $# == 2 && $(id -u) == 0 ]] || die 'Usage (root): restore-local-postgres.sh ABSOLUTE_BUNDLE sha256:IMAGE_ID'
  local bundle="$1" image="$2" script_dir
  script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
  [[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]] || die 'Explicit trusted local image ID required'
  validate_bundle "$bundle" "$script_dir"
  log=$(mktemp -d "$ROOT/postgres-rehearsal.XXXXXXXX")
  id= success=0
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  bash "$script_dir/verify-bundle.sh" "$bundle" > "$log/verify.log" 2>&1
  [[ $(grep '^PANDA_BACKUP_FORMAT=' "$bundle/manifest.txt") == PANDA_BACKUP_FORMAT=3 ]] || die 'Format 3 required'
  [[ $(grep '^BACKUP_SCOPE=' "$bundle/manifest.txt") == BACKUP_SCOPE=local ]] || die 'Local scope required'
  [[ $(grep '^POSTGRES=' "$bundle/manifest.txt") == POSTGRES=170006 ]] || die 'Only rehearsed PostgreSQL 17.6 supported'
  [[ $(docker_local image inspect -f '{{.Id}}' "$image") == "$image" ]] || die 'Image unavailable'
  local docker_root available path
  docker_root=$(docker_local info -f '{{.DockerRootDir}}')
  for path in "$ROOT" "$docker_root"; do
    [[ "$path" == /* && -d "$path" ]] || die 'Invalid filesystem path'
    available=$(df -B1 --output=avail "$path" | tail -1)
    (( available >= 50 * 1024 * 1024 * 1024 )) || die 'Insufficient free disk space'
  done
  # pg_dumpall includes the bootstrap role; keep its ALTER ROLE statements.
  [[ $(grep -xc 'CREATE ROLE supabase_admin;' "$bundle/postgres-globals.sql" || true) == 1 ]] || die 'Unexpected globals dump'
  sed '/^CREATE ROLE supabase_admin;$/d' "$bundle/postgres-globals.sql" > "$log/globals.sql"
  local name="panda-restore-${log##*.}"
  id=$(docker_local create --name "$name" --pull=never --network none --restart no \
    --no-healthcheck --memory 4g --cpus 2 --user 0:0 --entrypoint /bin/bash "$image" -c 'exec sleep infinity')
  [[ "$id" =~ ^[0-9a-f]{64}$ ]] || die 'Invalid created container ID'
  check_isolation
  docker_local start "$id" >/dev/null
  check_isolation
  [[ $(pg postgres --version) == 'postgres (PostgreSQL) 17.6' ]] || die 'Image PostgreSQL version mismatch'
  local db dump
  for db in postgres _supabase; do
    dump="$bundle/postgres.dump"
    [[ "$db" != _supabase ]] || dump="$bundle/supabase-internal.dump"
    pg_input pg_restore --list < "$dump" > "$log/$db.toc"
    grep -Eq "^;[[:space:]]+dbname: $db\$" "$log/$db.toc" || die "Unexpected database archive: $db"
  done
  docker_local exec "$id" install -d -m 700 -o postgres -g postgres "$WORK"
  docker_local cp "$bundle/db-config/pgsodium_root.key" "$id:$WORK/pgsodium_root.key" >/dev/null
  docker_local exec -i "$id" bash -c "cat > '$WORK/getkey.sh'" <<'KEY'
#!/bin/bash
exec cat /tmp/panda-rehearsal/pgsodium_root.key
KEY
  docker_local exec "$id" chown postgres:postgres "$WORK/pgsodium_root.key" "$WORK/getkey.sh"
  docker_local exec "$id" chmod 600 "$WORK/pgsodium_root.key"
  docker_local exec "$id" chmod 700 "$WORK/getkey.sh"
  pg initdb -D "$WORK/data" -U supabase_admin --encoding=UTF8 --locale-provider=icu \
    --locale=en_US.UTF-8 --icu-locale=en-US --auth-local=trust --auth-host=scram-sha-256 > "$log/initdb.log" 2>&1
  local opts="-p 55432 -c listen_addresses='' -c unix_socket_directories=$WORK -c unix_socket_permissions=0700 -c archive_mode=off -c ssl=off -c wal_level=replica -c cron.launch_active_jobs=off -c cron.database_name=postgres -c pgsodium.getkey_script=$WORK/getkey.sh -c vault.getkey_script=$WORK/getkey.sh"
  # Drop only initdb's empty default database before cron/net workers exist.
  pg pg_ctl -D "$WORK/data" -l "$WORK/postgresql.log" -o "$opts -c shared_preload_libraries=''" -w -t 90 start > "$log/start.log" 2>&1
  sql template1 -c 'DROP DATABASE postgres;' >> "$log/start.log" 2>&1
  pg pg_ctl -D "$WORK/data" -m fast -w -t 90 stop >> "$log/start.log" 2>&1
  pg pg_ctl -D "$WORK/data" -l "$WORK/postgresql.log" -o "$opts -c shared_preload_libraries=$PRELOAD" -w -t 90 start >> "$log/start.log" 2>&1
  [[ $(sql template1 -c 'SHOW cron.launch_active_jobs;') == off ]] || die 'Cron is not disabled'
  [[ -z $(sql template1 -c 'SHOW listen_addresses;') ]] || die 'TCP listener enabled'
  [[ $(sql template1 -c 'SHOW vault.getkey_script;') == "$WORK/getkey.sh" ]] || die 'Vault key setting mismatch'
  [[ $(sql template1 -c 'SHOW pgsodium.getkey_script;') == "$WORK/getkey.sh" ]] || die 'Pgsodium key setting mismatch'
  sql_input template1 < "$log/globals.sql" > "$log/globals.log" 2>&1
  rm -- "$log/globals.sql"
  restore_db postgres "$bundle/postgres.dump" "$bundle/orphaned-extension-acls.sql"
  restore_db _supabase "$bundle/supabase-internal.dump" "$bundle/supabase-internal-orphaned-extension-acls.sql"
  [[ $(sql template1 -c "SELECT string_agg(datname, ',' ORDER BY datname COLLATE \"C\") FROM pg_database WHERE NOT datistemplate;") == _supabase,postgres ]] || die 'Unexpected restored database inventory'
  local vault
  vault=$(sql postgres -c 'SELECT (SELECT count(*) FROM vault.secrets) = (SELECT count(decrypted_secret) FROM vault.decrypted_secrets);' 2> "$log/vault.log")
  [[ "$vault" == t ]] || die 'Vault decryption incomplete'
  [[ $(sql postgres -c 'SHOW cron.launch_active_jobs;') == off ]] || die 'Cron is not disabled'
  check_isolation
  success=1
  echo "PASS: isolated PostgreSQL restore and Vault decryption; container=$id"
  echo "Protected logs: $log"
  echo 'Independent ACL/data comparison and application checks still required.'
}
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
