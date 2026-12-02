#!/usr/bin/env bash
# Read-only comparison against archived reference or (explicit legacy mode) live state.
set -Eeuo pipefail
umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/restore-local-postgres.sh"

source "$script_dir/restore-state-report.sh"

compare_reports() {
  local source="$1" restored="$2"
  if cmp -s "$source" "$restored"; then
    echo "MATCH: $(basename "$source") ($(wc -l < "$source") records)"
  else
    echo "DIFFERENT: $(basename "$source"); protected reports require review"
    return 1
  fi
}
check_restore_target() {
  [[ $(docker_local inspect --type container -f '{{.State.Running}}' "$id") == true ]] || die 'Restore container not running'
  [[ $(docker_local inspect --type container -f '{{.Name}}' "$id") == /panda-restore-* ]] || die 'Not a rehearsal container'
  check_isolation
  restored_image=$(docker_local inspect --type container -f '{{.Image}}' "$id")
  [[ "$restored_image" =~ ^sha256:[0-9a-f]{64}$ ]] || die 'Invalid restore image ID'
}
check_targets() {
  [[ $(docker_local inspect --type container -f '{{.Id}}' supabase-db) == "$source_id" ]] || die 'Source container changed'
  [[ $(docker_local inspect --type container -f '{{.State.Running}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}' "$source_id") == 'true|panda-local|db' ]] || die 'Unexpected source container'
  [[ "$source_id" != "$id" ]] || die 'Source equals restore'
  check_restore_target
  local source_image
  source_image=$(docker_local inspect --type container -f '{{.Image}}' "$source_id")
  [[ "$source_image" == "$restored_image" ]] || die 'Image mismatch'
}
compare_archive() {
  local bundle="$1" reports="$2" expected_image db
  validate_bundle "$bundle" "$script_dir"
  bash "$script_dir/verify-bundle.sh" "$bundle" > "$reports/verify.log" 2>&1
  expected_image=$(python3 -B -I "$script_dir/restore-state-reference.py" image \
    "$bundle" "$script_dir/read-restore-state.sql")
  check_restore_target
  [[ "$restored_image" == "$expected_image" ]] || die 'Archived PostgreSQL image mismatch'
  echo 'ARCHIVED REFERENCE COMPARISON: no connection to working database'
  for db in postgres _supabase; do
    capture_state "$db" "$reports/$db.state" pg_input psql -h "$WORK" -p 55432
  done
  check_restore_target
  [[ "$restored_image" == "$expected_image" ]] || die 'Archived PostgreSQL image mismatch'
  python3 -B -I "$script_dir/restore-state-reference.py" compare \
    "$bundle" "$script_dir/read-restore-state.sql" "$restored_image" "$reports"
  echo 'Selected state matches the archived reference; not full restore acceptance.'
}
compare_main() {
  [[ $(id -u) == 0 ]] || die 'Root required'
  [[ $# == 1 || ( $# == 3 && "$2" == --bundle ) ]] ||
    die 'Usage (root): compare-local-postgres.sh RESTORE_CONTAINER_ID [--bundle ABSOLUTE_BUNDLE]'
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
  local reports db failed=0
  reports=$(mktemp -d "$ROOT/postgres-compare.XXXXXXXX")
  echo "Protected reports: $reports"
  if [[ $# == 3 ]]; then
    compare_archive "$3" "$reports"
    return
  fi
  source_id=$(docker_local inspect --type container -f '{{.Id}}' supabase-db)
  [[ "$source_id" =~ ^[0-9a-f]{64}$ ]] || die 'Invalid source container ID'
  check_targets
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
