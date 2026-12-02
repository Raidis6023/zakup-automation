#!/usr/bin/env bash
# No real Docker or database access.
set -Eeuo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/restore-local-postgres.sh"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
id=$(printf '%064d' 1)
log="$tmp"
docker_local() { printf '%s\n' "$*"; cat; }
result=$(printf 'continuation\n' | (pg psql -c SELECT; cat))
[[ "$result" == "exec -u postgres $id $BIN/psql -c SELECT"$'\ncontinuation' ]]
result=$(printf 'dump\n' | pg_input pg_restore)
[[ "$result" == "exec -i -u postgres $id $BIN/pg_restore"$'\ndump' ]]
echo 'PASS: stdin dispatch'

sql() { printf '%s\n' "${exists:-0}"; }
pg_input() { printf '%s\n' "$*" >> "$tmp/commands"; cat; return "${fail_restore:-0}"; }
sql_input() { echo "acl $1" >> "$tmp/commands"; cat; }
printf 'dump fixture\n' > "$tmp/dump"
printf 'acl fixture\n' > "$tmp/acl"
for db in postgres _supabase; do
  restore_db "$db" "$tmp/dump" "$tmp/acl"
  grep -Fxq 'dump fixture' "$tmp/$db.log"
  grep -Fxq 'acl fixture' "$tmp/$db-acl.log"
  grep -Fxq "acl $db" "$tmp/commands"
done
[[ $(grep -c -- '--dbname=template1 --create --exit-on-error$' "$tmp/commands") == 2 ]]
if grep -Eq -- '--clean|--single-transaction|--no-acl|--no-owner' "$tmp/commands"; then exit 1; fi
echo 'PASS: both archives use create and correct ACL sidecar'

: > "$tmp/commands"
set +e
(exists=1; restore_db postgres "$tmp/dump" "$tmp/acl")
rc=$?
set -e
[[ "$rc" == 78 && ! -s "$tmp/commands" ]]
echo 'PASS: existing DB rejected before restore'

set +e
(set -e; fail_restore=1; restore_db postgres "$tmp/dump" "$tmp/acl")
rc=$?
set -e
[[ "$rc" != 0 ]]
if grep -q '^acl ' "$tmp/commands"; then exit 1; fi
echo 'PASS: failed dump does not apply sidecar'

docker_local() { printf '%s\n' "$state"; }
state='none|0|0|false'
check_isolation
for state in 'bridge|0|0|false' 'none|1|0|false' 'none|0|1|false' 'none|0|0|true'; do
  set +e
  (check_isolation)
  rc=$?
  set -e
  [[ "$rc" == 78 ]]
done
echo 'PASS: isolation rejection'

# The cleanup path may remove only the fresh ID, never a container name.
docker_local() { printf '%s\n' "$*" >> "$tmp/cleanup"; }
: > "$tmp/cleanup"
(success=0; cleanup)
grep -Fxq "rm -f -v $id" "$tmp/cleanup"
: > "$tmp/cleanup"
(success=1; cleanup)
(id=production; success=0; cleanup)
[[ ! -s "$tmp/cleanup" ]]
echo 'PASS: cleanup scoped to fresh ID and failure'

# Exercise the real administrative path guard on a root-private fixture.
if [[ $(id -u) != 0 ]]; then
  echo 'SKIP: root-private path tests require root'
  exit 0
fi
ROOT=$(mktemp -d /root/panda-restore-test.XXXXXXXX)
trap 'rm -rf -- "$tmp" "$ROOT"' EXIT
bundle="$ROOT/bundle"
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
mkdir -p "$bundle"/{db-config,host-config,panda-secrets}
for file in manifest.txt postgres.dump postgres-globals.sql postgres-objects.txt \
  supabase-internal.dump supabase-internal-objects.txt orphaned-extension-acls.sql \
  supabase-internal-orphaned-extension-acls.sql db-config/pgsodium_root.key storage.tar \
  host-config/supabase.env host-config/panda.env panda-secrets/supabase-secret-key \
  panda-secrets/cron-secret caddy-certs.tar caddy-config.tar caddy-image.tar caddy-image.txt \
  host-config/Caddyfile host-config/compose.lan.yaml; do
  printf 'fixture\n' > "$bundle/$file"
done
(cd "$bundle"; find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) > "$tmp/checksums"
cp "$tmp/checksums" "$bundle/SHA256SUMS"
validate_bundle "$bundle" "$script_dir"
reject_bundle() {
  if validate_bundle "$bundle" "$script_dir" > "$tmp/reject.log" 2>&1; then
    echo 'Unsafe bundle accepted' >&2; exit 1
  fi
  cp "$tmp/checksums" "$bundle/SHA256SUMS"
}
# Missing required checksum, duplicate entry, traversal, symlink, writable root.
sed -i '/  \.\/postgres.dump$/d' "$bundle/SHA256SUMS"
reject_bundle
head -n 1 "$tmp/checksums" >> "$bundle/SHA256SUMS"
reject_bundle
printf '%064d  ./../../etc/passwd\n' 0 >> "$bundle/SHA256SUMS"
reject_bundle
mv "$bundle/postgres.dump" "$ROOT/dump"
ln -s "$ROOT/dump" "$bundle/postgres.dump"
reject_bundle
rm "$bundle/postgres.dump"
mv "$ROOT/dump" "$bundle/postgres.dump"
chmod 0777 "$ROOT"
reject_bundle
chmod 0700 "$ROOT"
validate_bundle "$bundle" "$script_dir"
echo 'PASS: checksum path and private directory guards'
