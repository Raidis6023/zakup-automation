#!/usr/bin/env bash
# Test report transport/comparison with no Docker access or real data.
set -Eeuo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/compare-local-postgres.sh"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
fake_psql() {
  local db= data= opt
  while (( $# )); do
    opt="$1"; shift
    case "$opt" in
      -d) db="$1"; shift ;;
      -v) if [[ "$1" == panda_data=* ]]; then data="${1#*=}"; fi; shift ;;
    esac
  done
  [[ -n "$db" && -n "$data" ]]
  cat >/dev/null
  printf '["format", 1, "%s"]\n' "$db"
  if [[ "$data" == true ]]; then
    printf '%s\n' '["data", "auth.users", 0, "fixture"]' \
      '["data", "storage.buckets", 0, "fixture"]' \
      '["data", "storage.objects", 0, "fixture"]'
    if [[ ${mode:-ok} == duplicate ]]; then
      printf '%s\n' '["data", "auth.users", 0, "fixture"]'
    else
      printf '%s\n' '["data", "vault.secrets", 0, "fixture"]'
    fi
    if [[ ${mode:-ok} != no-vault ]]; then
      printf '%s\n' '["vault_decryption", "complete"]'
    fi
  fi
  if [[ ${mode:-ok} != incomplete ]]; then
    printf '["complete", 1, "%s"]\n' "$db"
  fi
  if [[ ${mode:-ok} == sql-error ]]; then return 3; fi
}
for db in postgres _supabase; do
  capture_state "$db" "$tmp/$db.source" fake_psql
  capture_state "$db" "$tmp/$db.restored" fake_psql
  compare_reports "$tmp/$db.source" "$tmp/$db.restored"
done
printf 'changed\n' >> "$tmp/postgres.restored"
if compare_reports "$tmp/postgres.source" "$tmp/postgres.restored"; then
  echo 'Unexpected report match' >&2; exit 1
fi
echo 'PASS: report comparison detects mismatch'
for mode in incomplete duplicate no-vault sql-error; do
  set +e
  (set -e; capture_state postgres "$tmp/$mode" fake_psql)
  rc=$?
  set -e
  [[ "$rc" == 78 ]]
done
echo 'PASS: partial, duplicate, missing Vault and failed SQL reports rejected'
set +e
(set -e; capture_state template1 "$tmp/wrong-db" fake_psql)
rc=$?
set -e
[[ "$rc" == 78 ]]
echo 'PASS: unsupported database rejected'
