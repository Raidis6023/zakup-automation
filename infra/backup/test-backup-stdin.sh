#!/usr/bin/env bash
# Unit test: Docker/Compose command dispatch must preserve the caller's stdin.
set -Eeuo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# Load just the dispatch functions; never execute backup.sh's operational body.
helpers=$(sed -n '/^db_exec() {$/,/^}$/p; /^db_exec_input() {$/,/^}$/p' "$script_dir/backup.sh")
[[ -n "$helpers" ]]
eval "$helpers"
declare -F db_exec db_exec_input >/dev/null

docker() { printf '%s\n' "$*"; cat; }
compose() { printf '%s\n' "$*"; cat; }
db_id=fixture-db
for backup_scope in local external disposable-ci; do
  if [[ "$backup_scope" == local ]]; then
    normal='exec fixture-db psql -c SELECT'
    streamed='exec -i fixture-db psql'
  else
    normal='exec -T db psql -c SELECT'
    streamed='exec -T db psql'
  fi
  result=$(printf 'caller continuation\n' | (
    db_exec psql -c SELECT
    cat
  ))
  [[ "$result" == "$normal"$'\ncaller continuation' ]]
  result=$(printf 'SQL payload\n' | db_exec_input psql)
  [[ "$result" == "$streamed"$'\nSQL payload' ]]
  echo "PASS: $backup_scope stdin dispatch"
done
