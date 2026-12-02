#!/usr/bin/env bash
# Read-only live comparison; not an attestation of the archived point in time.
set -Eeuo pipefail
umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/restore-local-postgres.sh"

capture_state() {
  local db="$1" output="$2"; shift 2
  local data=false
  [[ "$db" == postgres || "$db" == _supabase ]] || die 'Unexpected database'
  [[ "$db" != postgres ]] || data=true
  if ! "$@" -X -w -qAt -U supabase_admin -d "$db" \
      -v ON_ERROR_STOP=1 -v panda_data="$data" -f - \
      < "$script_dir/read-restore-state.sql" 2> "$output.errors" |
      LC_ALL=C sort > "$output"; then
    die "State capture failed: $db (see protected reports)"
  fi
  [[ $(grep -Fxc "[\"format\", 1, \"$db\"]" "$output") == 1 &&
     $(grep -Fxc "[\"complete\", 1, \"$db\"]" "$output") == 1 ]] || die 'Incomplete state report'
  if [[ "$data" == true ]]; then
    local table
    [[ $(grep -c '^\["data", ' "$output") == 4 ]] || die 'Incomplete selected data report'
    for table in auth.users storage.buckets storage.objects vault.secrets; do
      [[ $(grep -Fc "[\"data\", \"$table\", " "$output") == 1 ]] || die 'Missing or duplicate selected table'
    done
    [[ $(grep -Fxc '["vault_decryption", "complete"]' "$output") == 1 ]] || die 'Missing or duplicate Vault check'
  fi
}
compare_reports() {
  local source="$1" restored="$2"
  if cmp -s "$source" "$restored"; then
    echo "MATCH: $(basename "$source") ($(wc -l < "$source") records)"
  else
    echo "DIFFERENT: $(basename "$source"); protected reports require review"
    return 1
  fi
}
check_targets() {
  [[ $(docker_local inspect --type container -f '{{.Id}}' supabase-db) == "$source_id" ]] || die 'Source container changed'
  [[ $(docker_local inspect --type container -f '{{.State.Running}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}' "$source_id") == 'true|panda-local|db' ]] || die 'Unexpected source container'
  [[ $(docker_local inspect --type container -f '{{.State.Running}}' "$id") == true ]] || die 'Restore container not running'
  [[ $(docker_local inspect --type container -f '{{.Name}}' "$id") == /panda-restore-* ]] || die 'Not a rehearsal container'
  [[ "$source_id" != "$id" ]] || die 'Source equals restore'
  check_isolation
  local source_image restored_image
  source_image=$(docker_local inspect --type container -f '{{.Image}}' "$source_id")
  restored_image=$(docker_local inspect --type container -f '{{.Image}}' "$id")
  [[ "$source_image" =~ ^sha256:[0-9a-f]{64}$ && "$source_image" == "$restored_image" ]] || die 'Image mismatch'
}
compare_main() {
  [[ $# == 1 && $(id -u) == 0 ]] || die 'Usage (root): compare-local-postgres.sh RESTORE_CONTAINER_ID'
  id="$1"
  [[ "$id" =~ ^[0-9a-f]{64}$ ]] || die 'Full rehearsal container ID required'
  python3 -B -I - "$ROOT" "$script_dir" <<'PY'
import importlib.util
import sys
from pathlib import Path
root, scripts = map(Path, sys.argv[1:])
spec = importlib.util.spec_from_file_location('admin', scripts.parent / 'release/migrations/admin-files.py')
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)
admin.private_directory(root)
PY
  source_id=$(docker_local inspect --type container -f '{{.Id}}' supabase-db)
  [[ "$source_id" =~ ^[0-9a-f]{64}$ ]] || die 'Invalid source container ID'
  check_targets
  local reports db failed=0
  reports=$(mktemp -d "$ROOT/postgres-compare.XXXXXXXX")
  echo "Protected reports: $reports"
  echo 'LIVE COMPARISON ONLY: source may have changed since backup'
  for db in postgres _supabase; do
    capture_state "$db" "$reports/$db.source" docker_local exec -i "$source_id" psql
    capture_state "$db" "$reports/$db.restored" pg_input psql -h "$WORK" -p 55432
    compare_reports "$reports/$db.source" "$reports/$db.restored" || failed=1
  done
  check_targets
  (( failed == 0 )) || die 'Live state differs; classify drift before accepting restoration'
  echo 'PASS: compared live catalogue and selected data match; not full restore acceptance'
}
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then compare_main "$@"; fi
