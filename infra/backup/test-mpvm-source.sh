#!/usr/bin/env bash
# Synthetic Docker inspect responses; no Docker daemon or server access.
set -Eeuo pipefail
source "$(dirname "$0")/mpvm-source.sh"
die() { echo "$*" >&2; exit 78; }
PANDA_APP_DIR=/mpvmproj
PANDA_SUPABASE_DIR=/mpvmproj/.panda-local/supabase
PANDA_SECRETS_DIR=/mpvmproj/.panda-local/secrets
printf -v a '%064d' 1
printf -v b '%064d' 2
printf -v c '%064d' 3
docker() {
  [[ $1 == inspect ]] || return 1
  case "$*" in
    *'{{.Id}} supabase-db') printf '%s\n' "${replacement:-$a}" ;;
    *'{{.Id}} supabase-storage') printf '%s\n' "$b" ;;
    *'.State.Running}}'*) printf '%s\n' "${project:-panda-local}/db/true" ;;
    *'com.docker.compose.service'* ) printf '%s\n' panda-local/storage ;;
    *'/var/lib/postgresql/data'*) printf '%s\n' 'bind /mpvmproj/.panda-local/supabase/volumes/db/data' ;;
    *'/var/lib/storage'*) printf '%s\n' "bind ${storage_path:-/mpvmproj/.panda-local/supabase/volumes/storage}" ;;
    *'/etc/postgresql-custom'*) printf '%s\n' 'volume panda-local_db-config' ;;
    *) return 1 ;;
  esac
}
panda_source
[[ $db_id == "$a" && $storage_id == "$b" ]]
panda_source
if (replacement=$c; panda_source); then die 'Replaced database accepted'; fi
if (project=other; panda_source); then die 'Wrong project accepted'; fi
if (storage_path=/other; panda_source); then die 'Wrong mount accepted'; fi
if (PANDA_APP_DIR=/other; panda_source); then die 'Wrong source path accepted'; fi
printf 'PASS: source pinning and negative scenarios\n'
