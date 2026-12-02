#!/usr/bin/env bash
# Exercise actual capture/atomic publication with a synthetic psql transport.
set -Eeuo pipefail
umask 077
source "$(dirname -- "${BASH_SOURCE[0]}")/restore-state-report.sh"
die() { echo "BLOCKED: $*" >&2; exit 78; }
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
image=sha256:$(printf '%064d' 1)
fake_psql() {
  local db= kind table
  while (( $# )); do
    if [[ "$1" == -d ]]; then db="$2"; shift; fi
    shift
  done
  cat >/dev/null
  printf '["format", 1, "%s"]\n' "$db"
  printf '["database", "%s"]\n["database_properties", "%s"]\n' "$db" "$db"
  for kind in schema relation function type role extension rls; do
    printf '["%s", "fixture"]\n' "$kind"
  done
  if [[ "$db" == postgres ]]; then
    for table in auth.users storage.buckets storage.objects vault.secrets; do
      printf '["data", "%s", %d, "%064d"]\n' "$table" "${drift:-0}" 1
    done
    printf '["vault_decryption", "complete"]\n'
  fi
  if [[ "${fail_db:-}" == "$db" ]]; then return 3; fi
  printf '["complete", 1, "%s"]\n' "$db"
}
capture_reference "$image" "$root/before.json" fake_psql
capture_reference "$image" "$root/after.json" fake_psql
cmp "$root/before.json" "$root/after.json"
drift=1 capture_reference "$image" "$root/drift.json" fake_psql
if cmp -s "$root/before.json" "$root/drift.json"; then exit 1; fi
for db in postgres _supabase; do
  set +e
  fail_db="$db" capture_reference "$image" "$root/failed.json" fake_psql
  rc=$?
  set -e
  [[ "$rc" != 0 && ! -e "$root/failed.json" ]]
done
[[ -z $(find "$root" -maxdepth 1 -name '.reference.*' -print) ]]
echo 'PASS: both database captures, stable reference, drift detection and atomic failure'
