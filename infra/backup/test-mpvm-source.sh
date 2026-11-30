#!/usr/bin/env bash
# Synthetic Docker inspect responses; no Docker daemon or server access.
set -Eeuo pipefail
source "$(dirname "$0")/mpvm-source.sh"
die() { echo "$*" >&2; exit 1; }

PANDA_APP_DIR=/mpvmproj
PANDA_SUPABASE_DIR=/mpvmproj/.panda-local/supabase
PANDA_SECRETS_DIR=/mpvmproj/.panda-local/secrets

tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/certs" "$tmp/config"
printf -v MOCK_DB_ID '%064d' 1
printf -v MOCK_STORAGE_ID '%064d' 2
printf -v MOCK_CADDY_ID '%064d' 3
printf -v MOCK_IMAGE_HEX '%064d' 4
MOCK_IMAGE_ID="sha256:$MOCK_IMAGE_HEX"
MOCK_REPO_DIGEST="caddy@sha256:$MOCK_IMAGE_HEX"
MOCK_CADDY_STATE='exited|0'
MOCK_CADDY_PROJECT='panda-lan'
MOCK_CADDY_SERVICE='panda-lan'
MOCK_CADDY_WORKDIR='/mpvmproj'
MOCK_CADDY_COMPOSE='/mpvmproj/compose.lan.yaml'
MOCK_CADDY_CERT_VOLUME='panda-lan_panda_lan_certs'
MOCK_CADDY_CONFIG_VOLUME='panda-lan_panda_lan_config'
MOCK_CERT_MOUNTPOINT="$tmp/certs"
MOCK_CONFIG_MOUNTPOINT="$tmp/config"
MOCK_CADDYFILE_SOURCE='/mpvmproj/infra/lan/Caddyfile'
MOCK_LAN_IP='10.24.13.231'
MOCK_CADDY_IMAGE_REF='caddy:2.10-alpine'
MOCK_TAG_IMAGE_ID="$MOCK_IMAGE_ID"
MOCK_RUNNING_VOLUME=''

docker() {
  local sub="$1"
  shift
  case "$sub" in
    inspect)
      if [[ "$1" == --type ]]; then shift 2; fi
      [[ "$1" == -f ]] || return 1
      local fmt="$2" target="$3"
      case "$fmt" in
        '{{.Id}}')
          case "$target" in
            supabase-db) printf '%s\n' "$MOCK_DB_ID" ;;
            supabase-storage) printf '%s\n' "$MOCK_STORAGE_ID" ;;
            panda-lan-panda-lan-1) printf '%s\n' "$MOCK_CADDY_ID" ;;
            *) return 1 ;;
          esac
          ;;
        *'.State.Running'*)
          printf 'panda-local/db/true\n'
          ;;
        *'.State.Status'*)
          printf '%s\n' "$MOCK_CADDY_STATE"
          ;;
        *'project.working_dir'*)
          printf '%s|%s|%s|%s\n' "$MOCK_CADDY_PROJECT" "$MOCK_CADDY_SERVICE" "$MOCK_CADDY_WORKDIR" "$MOCK_CADDY_COMPOSE"
          ;;
        *'.Config.Labels'*)
          if [[ "$target" == "$MOCK_STORAGE_ID" ]]; then
            printf 'panda-local/storage\n'
          else
            printf '%s/%s\n' "$MOCK_CADDY_PROJECT" "$MOCK_CADDY_SERVICE"
          fi
          ;;
        *'"/var/lib/postgresql/data"'*)
          printf 'bind /mpvmproj/.panda-local/supabase/volumes/db/data\n'
          ;;
        *'"/var/lib/storage"'*)
          printf 'bind /mpvmproj/.panda-local/supabase/volumes/storage\n'
          ;;
        *'"/etc/postgresql-custom"'*)
          printf 'volume panda-local_db-config\n'
          ;;
        *'"/data"'*)
          printf 'volume|%s|%s\n' "$MOCK_CADDY_CERT_VOLUME" "$MOCK_CERT_MOUNTPOINT"
          ;;
        *'"/config"'*)
          printf 'volume|%s|%s\n' "$MOCK_CADDY_CONFIG_VOLUME" "$MOCK_CONFIG_MOUNTPOINT"
          ;;
        *'"/etc/caddy/Caddyfile"'*)
          printf 'bind||%s\n' "$MOCK_CADDYFILE_SOURCE"
          ;;
        *'.Config.Image'*)
          printf '%s\n' "$MOCK_CADDY_IMAGE_REF"
          ;;
        *'{{.Image}}'*)
          printf '%s\n' "$MOCK_IMAGE_ID"
          ;;
        *'.Config.Env'*)
          printf 'PANDA_LAN_IP=%s\n' "$MOCK_LAN_IP"
          ;;
        *) echo "Unexpected inspect format: $fmt" >&2; return 1 ;;
      esac
      ;;
    volume)
      [[ "$1" == inspect && "$2" == -f ]] || return 1
      local name="$4"
      case "$name" in
        panda-lan_panda_lan_certs)
          printf 'local|panda-lan|panda_lan_certs|%s\n' "$MOCK_CERT_MOUNTPOINT"
          ;;
        panda-lan_panda_lan_config)
          printf 'local|panda-lan|panda_lan_config|%s\n' "$MOCK_CONFIG_MOUNTPOINT"
          ;;
        *) return 1 ;;
      esac
      ;;
    image)
      [[ "$1" == inspect && "$2" == -f ]] || return 1
      local fmt="$3"
      case "$fmt" in
        '{{.Id}}') printf '%s\n' "$MOCK_TAG_IMAGE_ID" ;;
        *'RepoDigests'* ) [[ -z "$MOCK_REPO_DIGEST" ]] || printf '%s\n' "$MOCK_REPO_DIGEST" ;;
        *) return 1 ;;
      esac
      ;;
    ps)
      [[ "$1" == -q ]] || return 1
      [[ -z "$MOCK_RUNNING_VOLUME" ]] || printf '%s\n' "$MOCK_RUNNING_VOLUME"
      ;;
    *) echo "Unexpected Docker subcommand: $sub" >&2; return 1 ;;
  esac
}

db_id=
storage_id=
caddy_id=
panda_source
[[ "$caddy_image_id" == "$MOCK_IMAGE_ID" ]]
[[ "$caddy_repo_digest" == "$MOCK_REPO_DIGEST" ]]
[[ "$panda_lan_ip" == "$MOCK_LAN_IP" ]]
[[ "$caddy_certs_mountpoint" == "$MOCK_CERT_MOUNTPOINT" ]]
[[ "$caddy_config_mountpoint" == "$MOCK_CONFIG_MOUNTPOINT" ]]
panda_source

expect_reject() {
  local description="$1" variable="$2" value="$3"
  if ( export "$variable=$value"; panda_source ) >/dev/null 2>&1; then
    die "Unsafe Caddy source accepted: $description"
  fi
}

expect_reject 'running Caddy' MOCK_CADDY_STATE 'running|0'
expect_reject 'non-zero Caddy exit' MOCK_CADDY_STATE 'exited|137'
expect_reject 'wrong Compose project' MOCK_CADDY_PROJECT 'other'
expect_reject 'wrong Caddyfile source' MOCK_CADDYFILE_SOURCE '/tmp/Caddyfile'
expect_reject 'wrong certificate volume' MOCK_CADDY_CERT_VOLUME 'other-volume'
expect_reject 'wrong configuration volume' MOCK_CADDY_CONFIG_VOLUME 'other-volume'
expect_reject 'invalid LAN address' MOCK_LAN_IP '999.24.13.231'
expect_reject 'unexpected image tag' MOCK_CADDY_IMAGE_REF 'caddy:latest'
expect_reject 'tag points at a different image' MOCK_TAG_IMAGE_ID 'sha256:other'
expect_reject 'missing immutable digest' MOCK_REPO_DIGEST ''
expect_reject 'running container mounts Caddy volume' MOCK_RUNNING_VOLUME 'deadbeef'

if ( PANDA_APP_DIR=/other; panda_source ) >/dev/null 2>&1; then
  die 'Unexpected application source path accepted'
fi
replacement="$(printf '%064d' 9)"
if ( MOCK_CADDY_ID="$replacement"; panda_source ) >/dev/null 2>&1; then
  die 'Replaced Caddy container accepted during pinned backup'
fi

printf 'PASS: mpvm source pinning, Caddy volume checks and negative scenarios\n'
