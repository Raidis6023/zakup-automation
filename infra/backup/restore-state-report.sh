#!/usr/bin/env bash
# Shared read-only state capture. Caller provides die() and the psql transport.
state_report_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

capture_state() {
  local db="$1" output="$2"; shift 2
  local data=false
  [[ "$db" == postgres || "$db" == _supabase ]] || die 'Unexpected database'
  [[ "$db" != postgres ]] || data=true
  if ! "$@" -X -w -qAt -U supabase_admin -d "$db" \
      -v ON_ERROR_STOP=1 -v panda_data="$data" -f - \
      < "$state_report_dir/read-restore-state.sql" 2> "$output.errors" |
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

# A failed or partial capture never publishes the reference. Scratch reports
# are removed from the bundle before it is checksummed.
capture_reference() (
  set -Eeuo pipefail
  umask 077
  local image="$1" target="$2" scratch db; shift 2
  scratch=$(mktemp -d "$(dirname -- "$target")/.reference.XXXXXXXX")
  trap 'rm -rf -- "$scratch"' EXIT
  for db in postgres _supabase; do
    capture_state "$db" "$scratch/$db.state" "$@"
  done
  python3 -B -I "$state_report_dir/restore-state-reference.py" create \
    "$state_report_dir/read-restore-state.sql" "$image" "$scratch" > "$scratch/reference.json"
  mv -- "$scratch/reference.json" "$target"
)
