#!/usr/bin/env bash
# Independent file extraction and TLS rehearsal, never replace working files.
set -Eeuo pipefail
umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/restore-local-postgres.sh"

file_cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ ${caddy_id:-} =~ ^[0-9a-f]{64}$ ]]; then
    docker_local logs "$caddy_id" > "$out/caddy.log" 2>&1 || true
    docker_local rm -f -v "$caddy_id" >/dev/null 2>&1 || rc=1
  fi
  echo "Protected rehearsal files: $out"
  exit "$rc"
}

check_caddy() {
  local expected actual
  [[ $(docker_local inspect -f '{{.HostConfig.NetworkMode}}|{{len .HostConfig.PortBindings}}|{{.HostConfig.Privileged}}' "$caddy_id") == 'none|0|false' ]] || die 'Caddy isolation mismatch'
  expected=$(printf '%s\n' "bind|$out/data|/data|true" "bind|$out/config|/config|true" \
    "bind|$out/Caddyfile|/etc/caddy/Caddyfile|false" | LC_ALL=C sort)
  actual=$(docker_local inspect -f '{{range .Mounts}}{{printf "%s|%s|%s|%t\n" .Type .Source .Destination .RW}}{{end}}' "$caddy_id" | sed '/^$/d' | LC_ALL=C sort)
  [[ "$actual" == "$expected" ]] || die 'Caddy mount mismatch'
  [[ $(docker_local inspect -f '{{.Image}}' "$caddy_id") == "$image" ]] || die 'Caddy image mismatch'
}

probe_tls() {
  local host="$1" attempt pid status
  for attempt in $(seq 1 15); do
    check_caddy
    pid=$(docker_local inspect -f '{{.State.Pid}}' "$caddy_id")
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || die 'Caddy stopped'
    if status=$(nsenter --target "$pid" --net -- curl --disable --noproxy '*' \
        --silent --show-error --connect-timeout 2 --max-time 8 \
        --cacert "$out/original-ca/root.crt" \
        --connect-to "$host:8443:127.0.0.1:8443" \
        --output /dev/null --write-out '%{http_code}' \
        "https://$host:8443/" 2> "$out/tls-$host.log"); then
      [[ "$status" == 502 ]] || die 'Unexpected response from isolated upstream'
      check_caddy
      echo "PASS: $host TLS verified (isolated upstream returned 502)"
      return
    fi
    sleep 2
  done
  die "TLS verification failed: $host"
}

files_main() {
  [[ $# == 1 && $(id -u) == 0 ]] || die 'Usage (root): restore-local-files.sh ABSOLUTE_BUNDLE'
  local bundle="$1" plan lan size available docker_root archive dest
  validate_bundle "$bundle" "$script_dir"
  out=$(mktemp -d "$ROOT/files-rehearsal.XXXXXXXX")
  caddy_id=
  trap file_cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  bash "$script_dir/verify-bundle.sh" "$bundle" > "$out/verify.log" 2>&1
  [[ $(grep '^PANDA_BACKUP_FORMAT=' "$bundle/manifest.txt") == PANDA_BACKUP_FORMAT=3 ]] || die 'Format 3 required'
  [[ $(grep '^BACKUP_SCOPE=' "$bundle/manifest.txt") == BACKUP_SCOPE=local ]] || die 'Local scope required'
  plan=$(python3 -B -I "$script_dir/restore-file-policy.py" plan "$bundle")
  read -r image lan size <<< "$plan"
  [[ "$image" =~ ^sha256:[0-9a-f]{64}$ && "$size" =~ ^[0-9]{1,15}$ ]] || die 'Invalid restore plan'
  available=$(df -B1 --output=avail "$ROOT" | tail -1)
  (( available >= 50 * 1024 * 1024 * 1024 + size )) || die 'Insufficient restore disk space'
  docker_root=$(docker_local info -f '{{.DockerRootDir}}')
  [[ "$docker_root" == /* && -d "$docker_root" ]] || die 'Invalid Docker root'
  available=$(df -B1 --output=avail "$docker_root" | tail -1)
  (( available >= 50 * 1024 * 1024 * 1024 )) || die 'Insufficient Docker disk space'
  [[ $(docker_local image inspect -f '{{.Id}}' "$image") == "$image" ]] || die 'Archived image ID not installed locally'
  # Export by immutable ID, without changing tags or loading images into Docker.
  docker_local image save --output "$out/local-image.tar" "$image"
  python3 -B -I "$script_dir/restore-file-policy.py" compare-images \
    "$bundle/caddy-image.tar" "$out/local-image.tar"
  rm -- "$out/local-image.tar"
  for archive in storage caddy-certs caddy-config; do
    case "$archive" in storage) dest=storage;; caddy-certs) dest=data;; caddy-config) dest=config;; esac
    mkdir -m 700 "$out/$dest"
    tar --extract --file="$bundle/$archive.tar" --directory="$out/$dest" \
      --numeric-owner --same-owner --same-permissions --acls --xattrs --delay-directory-restore
    tar --compare --file="$bundle/$archive.tar" --directory="$out/$dest" --numeric-owner
    echo "PASS: $archive extracted and compared"
  done
  mkdir -m 700 "$out/original-ca"
  for file in root.crt root.key; do
    install -m 600 "$out/data/caddy/pki/authorities/local/$file" "$out/original-ca/$file"
  done
  install -m 600 "$bundle/host-config/Caddyfile" "$out/Caddyfile"
  caddy_id=$(docker_local create --name "panda-restore-caddy-${out##*.}" --pull=never \
    --network none --restart no --no-healthcheck --memory 256m --cpus 1 \
    --security-opt no-new-privileges --env "PANDA_LAN_IP=$lan" \
    --mount "type=bind,src=$out/data,dst=/data" \
    --mount "type=bind,src=$out/config,dst=/config" \
    --mount "type=bind,src=$out/Caddyfile,dst=/etc/caddy/Caddyfile,readonly" \
    --entrypoint caddy "$image" run --config /etc/caddy/Caddyfile --adapter caddyfile)
  [[ "$caddy_id" =~ ^[0-9a-f]{64}$ ]] || die 'Invalid created Caddy ID'
  check_caddy
  docker_local start "$caddy_id" >/dev/null
  probe_tls mpvm.gctitan.net
  probe_tls "$lan"
  docker_local stop --time 30 "$caddy_id" >/dev/null
  [[ $(docker_local inspect -f '{{.State.Status}}|{{.State.ExitCode}}|{{.State.OOMKilled}}' "$caddy_id") == 'exited|0|false' ]] || die 'Abnormal Caddy shutdown'
  for file in root.crt root.key; do
    cmp -s "$out/original-ca/$file" "$out/data/caddy/pki/authorities/local/$file" || die 'Original CA changed'
  done
  docker_local logs "$caddy_id" > "$out/caddy.log" 2>&1
  docker_local rm -v "$caddy_id" >/dev/null
  caddy_id=
  echo 'PASS: Storage files, isolated Caddy TLS and original CA verified'
  echo 'Storage API, offline image import and application availability still require separate tests.'
}
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then files_main "$@"; fi
