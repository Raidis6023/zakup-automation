#!/usr/bin/env bash
# PANDA full quiesced backup to an encrypted restic repository. External is the default.
# No working-system commands are executed unless the operator opts in.
set -Eeuo pipefail
umask 077
die() { printf 'BACKUP BLOCKED: %s\n' "$*" >&2; exit 78; }
for tool in docker restic tar sha256sum mktemp find cp tr grep sort cmp; do
  command -v "$tool" >/dev/null 2>&1 || die "Missing dependency: $tool"
done
[[ "$(id -u)" == "0" ]] || die "Root required to read protected server keys"
[[ "${PANDA_WRITES_PAUSED:-}" == "YES" ]] || die "Pause ALL web, storage and scheduled writes before running"
[[ -n "${RESTIC_REPOSITORY:-}" && -n "${RESTIC_PASSWORD_FILE:-}" ]] || die "Configure encrypted restic"
[[ -s "$RESTIC_PASSWORD_FILE" ]] || die "Missing restic encryption password"
backup_scope="${PANDA_BACKUP_MODE:-external}"
case "$backup_scope" in
  external)
    case "$RESTIC_REPOSITORY" in
      sftp:*|s3:*|b2:*|gs:*|azure:*|rest:*|rclone:*) ;;
      *) [[ "${GITHUB_ACTIONS:-}" == "true" && "${PANDA_CI_DISPOSABLE:-}" == "yes" ]] ||
        die "Refusing same-host backup without explicit local mode"
        backup_scope=disposable-ci ;;
    esac ;;
  local) ;;
  *) die "Unknown backup mode" ;;
esac
for var in PANDA_SUPABASE_DIR PANDA_APP_DIR PANDA_SECRETS_DIR; do
  value="${!var:-}"
  [[ "$value" == /* && -d "$value" && ! -L "$value" ]] ||
    die "$var must point to a real absolute directory"
done
root="$PANDA_SUPABASE_DIR"
[[ -s "$root/.env" ]] || die "Supabase .env missing"
[[ -s "$PANDA_APP_DIR/.env.docker" ]] || die "Panda .env.docker missing"
[[ -d "$root/volumes/storage" ]] || die "Local Storage directory missing"
[[ -s "$PANDA_SECRETS_DIR/supabase-secret-key" ]] || die "Panda Supabase key missing"
[[ -s "$PANDA_SECRETS_DIR/cron-secret" ]] || die "Panda cron key missing"
temp_root="${PANDA_BACKUP_STAGE_DIR:-/var/tmp}"
[[ "$temp_root" == /* && -d "$temp_root" && ! -L "$temp_root" ]] ||
  die "Staging path must be an existing local directory"
[[ "$temp_root" != "$RESTIC_REPOSITORY" ]] || die "Staging equals backup target"
if [[ "$backup_scope" == local ]]; then
  command -v python3 >/dev/null 2>&1 || die "Missing dependency: python3"
  python3 -I "$(dirname -- "${BASH_SOURCE[0]}")/local-backup-policy.py" \
    "$RESTIC_REPOSITORY" "$temp_root" "$RESTIC_PASSWORD_FILE" \
    "$PANDA_SUPABASE_DIR" "$PANDA_APP_DIR" "$PANDA_SECRETS_DIR" ||
    die "Unsafe local backup configuration"
fi
stage="$(mktemp -d "$temp_root/panda-backup.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
chmod 700 "$stage"
backup_format=2
# Optional migration context comes from the protected administrative directory.
# Never source it; include exact bytes in the encrypted bundle and tag.
migration_tags=()
if [[ -n "${PANDA_MIGRATION_CONTEXT:-}" ]]; then
  command -v python3 >/dev/null 2>&1 || die "Missing dependency: python3"
  policy_dir="$(dirname -- "${BASH_SOURCE[0]}")/../release/migrations"
  python3 -I "$policy_dir/admin-files.py" "$PANDA_MIGRATION_CONTEXT" > "$stage/migration-context.json" ||
    die "Invalid protected migration context"
  context_hash="$(sha256sum "$stage/migration-context.json")"
  migration_tags=(--tag "migration-${context_hash%% *}")
fi

compose() {
  (cd "$root"; docker compose -f docker-compose.yml -f docker-compose.panda.yml --env-file .env "$@")
}
db_id=supabase-db
dump_role=postgres
if [[ "$backup_scope" == local ]]; then
  db_id=
  storage_id=
  caddy_id=
  source "$(dirname -- "${BASH_SOURCE[0]}")/mpvm-source.sh"
  panda_source
  dump_role=supabase_admin
fi
# Only explicit dump/SQL streams may consume stdin. In particular, a caller
# running bash -s must not lose the rest of its maintenance script.
db_exec() {
  if [[ "$backup_scope" == local ]]; then
    docker exec "$db_id" "$@" </dev/null
  else
    compose exec -T db "$@" </dev/null
  fi
}
db_exec_input() {
  if [[ "$backup_scope" == local ]]; then
    docker exec -i "$db_id" "$@"
  else
    compose exec -T db "$@"
  fi
}
version="$(db_exec psql -w -U postgres -d postgres -At -v ON_ERROR_STOP=1 -c 'SHOW server_version_num;' | tr -d '\r\n')"
[[ "$version" =~ ^17[0-9]{4}$ ]] || die "Unexpected PostgreSQL version"
if [[ "$backup_scope" == local ]]; then
  [[ $(db_exec psql -w -X -U supabase_admin -d postgres -At -v ON_ERROR_STOP=1 -c "SELECT rolsuper AND NOT pg_is_in_recovery() FROM pg_roles WHERE rolname=current_user AND current_user='supabase_admin';") == t ]] ||
    die "Administrative dump role unavailable"
  [[ $(db_exec psql -w -X -U supabase_admin -d postgres -At -v ON_ERROR_STOP=1 -c "SELECT string_agg(datname, ',' ORDER BY datname COLLATE \"C\") FROM pg_database WHERE NOT datistemplate;") == _supabase,postgres ]] ||
    die "Unexpected database inventory; review full backup coverage"
fi
# Full dump includes Auth, Storage metadata, Vault ciphertext and database functions.
# Do NOT suppress owner/grants: Panda uses explicit database permissions.
# The full backup must preserve role-specific privileges on restored data.
if [[ -n "${PANDA_MIGRATION_CONTEXT:-}" ]]; then
  db_exec_input psql -w -X -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 \
    < "$policy_dir/read-identity.sql" > "$stage/database-identity.json"
  python3 -I "$policy_dir/database-identity.py" "$stage/migration-context.json" "$stage/database-identity.json" ||
    die "Backup source identity does not match approved database"
fi
# Capture the same versioned report before and after the entire quiesced backup.
# This detects drift in the covered state, not arbitrary concurrent writes.
if [[ "$backup_scope" == local ]]; then
  source "$(dirname -- "${BASH_SOURCE[0]}")/restore-state-report.sh"
  state_image=$(docker inspect -f '{{.Image}}' "$db_id")
  [[ "$state_image" =~ ^sha256:[0-9a-f]{64}$ ]] || die "Invalid PostgreSQL image ID"
  capture_reference "$state_image" "$stage/postgres-state-reference.json" db_exec_input psql
fi
db_exec pg_dump -w -U "$dump_role" -d postgres --format=custom \
  > "$stage/postgres.dump"
[[ -s "$stage/postgres.dump" ]] || die "Postgres dump is empty"
db_exec_input pg_restore --list < "$stage/postgres.dump" > "$stage/postgres-objects.txt"
[[ -s "$stage/postgres-objects.txt" ]] || die "Postgres dump cannot be inspected"
db_exec pg_dumpall -w -U "$dump_role" --globals-only > "$stage/postgres-globals.sql"
[[ -s "$stage/postgres-globals.sql" ]] || die "Roles dump is empty"

# pg_dump stores only the delta from pg_init_privs for extension ACLs. Preserve
# orphaned extension-initial schema ACLs separately because no extension will
# recreate those privileges during a normal restore.
acl_export="$(dirname -- "${BASH_SOURCE[0]}")/export-orphaned-extension-acls.sql"
[[ -f "$acl_export" && ! -L "$acl_export" ]] || die "Missing trusted orphaned ACL export policy"
db_exec_input psql -w -X -qAt -U "$dump_role" -d postgres -v ON_ERROR_STOP=1 \
  < "$acl_export" > "$stage/orphaned-extension-acls.sql"
[[ -s "$stage/orphaned-extension-acls.sql" ]] || die "Orphaned ACL export is empty"
if [[ "$backup_scope" == local ]]; then
  db_exec pg_dump -w -U "$dump_role" -d _supabase --format=custom > "$stage/supabase-internal.dump"
  db_exec_input pg_restore --list < "$stage/supabase-internal.dump" > "$stage/supabase-internal-objects.txt"
  [[ -s "$stage/supabase-internal.dump" && -s "$stage/supabase-internal-objects.txt" ]] ||
    die "Internal database dump is incomplete"
  db_exec_input psql -w -X -qAt -U "$dump_role" -d _supabase -v ON_ERROR_STOP=1 \
    < "$acl_export" > "$stage/supabase-internal-orphaned-extension-acls.sql"
  [[ -s "$stage/supabase-internal-orphaned-extension-acls.sql" ]] ||
    die "Internal orphaned ACL export is empty"
fi
if [[ -n "${PANDA_MIGRATION_CONTEXT:-}" ]]; then
  db_exec_input psql -w -X -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 \
    < "$policy_dir/read-identity.sql" > "$stage/database-identity-after.json"
  python3 -I "$policy_dir/database-identity.py" "$stage/migration-context.json" "$stage/database-identity-after.json" ||
    die "Backup source identity changed"
  rm -- "$stage/database-identity-after.json"
fi

tar --create --file="$stage/storage.tar" -C "$root/volumes/storage" .
mkdir -m 700 "$stage/db-config"
docker cp "$db_id:/etc/postgresql-custom/." "$stage/db-config/" >/dev/null
[[ -s "$stage/db-config/pgsodium_root.key" ]] ||
  die "CRITICAL: pgsodium root encryption key missing from db-config!"
mkdir -m 700 "$stage/host-config" "$stage/panda-secrets"
cp -- "$root/.env" "$stage/host-config/supabase.env"
cp -- "$PANDA_APP_DIR/.env.docker" "$stage/host-config/panda.env"
cp -a -- "$PANDA_SECRETS_DIR/." "$stage/panda-secrets/"

if [[ "$backup_scope" == local ]]; then
  # The LAN CA private key is essential: replacing it would invalidate trust on
  # every employee workstation. Caddy is stopped and its volumes are pinned.
  [[ -s "$PANDA_APP_DIR/infra/lan/Caddyfile" && ! -L "$PANDA_APP_DIR/infra/lan/Caddyfile" &&
     -s "$PANDA_APP_DIR/compose.lan.yaml" && ! -L "$PANDA_APP_DIR/compose.lan.yaml" ]] ||
    die "Caddy source configuration is missing or symlinked"
  tar --create --file="$stage/caddy-certs.tar" --numeric-owner --acls --xattrs \
    -C "$caddy_certs_mountpoint" .
  tar --create --file="$stage/caddy-config.tar" --numeric-owner --acls --xattrs \
    -C "$caddy_config_mountpoint" .
  docker image save --output "$stage/caddy-image.tar" "$caddy_image_ref"
  [[ -s "$stage/caddy-certs.tar" && -s "$stage/caddy-config.tar" &&
     -s "$stage/caddy-image.tar" ]] || die "Caddy backup component is empty"
  cp -a -- "$PANDA_APP_DIR/infra/lan/Caddyfile" "$stage/host-config/Caddyfile"
  cp -a -- "$PANDA_APP_DIR/compose.lan.yaml" "$stage/host-config/compose.lan.yaml"
  printf 'CADDY_CONTAINER_ID=%s\nCADDY_IMAGE_REF=%s\nCADDY_IMAGE_ID=%s\nCADDY_REPO_DIGEST=%s\nPANDA_LAN_IP=%s\n' \
    "$caddy_id" "$caddy_image_ref" "$caddy_image_id" "$caddy_repo_digest" "$panda_lan_ip" \
    > "$stage/caddy-image.txt"
  backup_format=3
fi

printf 'PANDA_BACKUP_FORMAT=%s\nUTC=%s\nPOSTGRES=%s\nBACKUP_SCOPE=%s\n' \
  "$backup_format" "$(date -u +%FT%TZ)" "$version" "$backup_scope" > "$stage/manifest.txt"
if [[ "$backup_scope" == local ]]; then
  panda_source
  [[ $(docker inspect -f '{{.Image}}' "$db_id") == "$state_image" ]] || die "PostgreSQL image changed"
  capture_reference "$state_image" "$stage/postgres-state-after.json" db_exec_input psql
  cmp -s "$stage/postgres-state-reference.json" "$stage/postgres-state-after.json" ||
    die "Covered PostgreSQL state changed during backup"
  rm -- "$stage/postgres-state-after.json"
  panda_source
  [[ $(docker inspect -f '{{.Image}}' "$db_id") == "$state_image" ]] || die "PostgreSQL image changed"
  printf 'POSTGRES_STATE_FORMAT=1\n' >> "$stage/manifest.txt"
fi
(cd "$stage"; find . -type f ! -path ./SHA256SUMS -print0 | LC_ALL=C sort -z |
  xargs -0 -r sha256sum > SHA256SUMS)
# Never publish a locally generated bundle rejected by its own verifier.
if [[ "$backup_scope" == local ]]; then
  bash "$(dirname -- "${BASH_SOURCE[0]}")/verify-bundle.sh" "$stage" >/dev/null ||
    die "Local backup bundle verification failed"
fi
restic --repo "$RESTIC_REPOSITORY" --password-file "$RESTIC_PASSWORD_FILE" backup --tag panda --tag full-quiesced --tag "scope-$backup_scope" "${migration_tags[@]}" "$stage" >/dev/null
printf 'PASS: encrypted bundle saved to the configured restic repository (scope=%s, format=%s)\n' "$backup_scope" "$backup_format"
if [[ "$backup_scope" == local ]]; then
  printf 'WARNING: same-host recovery only; loss of this server may destroy this backup\n'
fi
printf 'NOTE: Restic snapshot still requires a separate full restore rehearsal\n'
