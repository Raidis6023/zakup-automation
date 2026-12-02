#!/usr/bin/env bash
# Real Docker export test: only on a fresh GitHub-hosted CI runner.
set -Eeuo pipefail
umask 077
die() { echo "IMAGE ARCHIVE TEST BLOCKED: $*" >&2; exit 78; }
[[ "${GITHUB_ACTIONS:-}" == true && "${PANDA_CI_DISPOSABLE:-}" == yes &&
   "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] || die 'Disposable GitHub-hosted CI only'
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
docker_local() { env -u DOCKER_CONTEXT docker --host unix:///var/run/docker.sock "$@"; }
tmp=$(mktemp -d)
cid=
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ "$cid" =~ ^[0-9a-f]{64}$ ]]; then
    docker_local rm -v "$cid" >/dev/null || rc=1
  fi
  rm -rf -- "$tmp"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
tag=caddy:2.10-alpine
docker_local pull --platform linux/amd64 "$tag"
image=$(docker_local image inspect -f '{{.Id}}' "$tag")
[[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]] || die 'Unexpected image ID'
digest=$(docker_local image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image" |
  grep -E '^caddy@sha256:[0-9a-f]{64}$')
[[ "$digest" =~ ^caddy@sha256:[0-9a-f]{64}$ ]] || die 'Expected one Caddy repository digest'
cid=$(docker_local create --pull=never --network none --entrypoint caddy "$tag" version)
[[ "$cid" =~ ^[0-9a-f]{64}$ ]] || die 'Unexpected container ID'
[[ $(docker_local inspect -f '{{.Image}}' "$cid") == "$image" ]] || die 'Container image mismatch'
printf 'CADDY_CONTAINER_ID=%s\nCADDY_IMAGE_REF=%s\nCADDY_IMAGE_ID=%s\nCADDY_REPO_DIGEST=%s\nPANDA_LAN_IP=10.24.13.231\n' \
  "$cid" "$tag" "$image" "$digest" > "$tmp/caddy-image.txt"
# Same export by tag as backup.sh, same independent export by ID as restore.
docker_local image save --output "$tmp/caddy-image.tar" "$tag"
python3 -B -I "$script_dir/restore-file-policy.py" verify-image "$tmp"
docker_local image save --output "$tmp/local-image.tar" "$image"
python3 -B -I "$script_dir/restore-file-policy.py" compare-images \
  "$tmp/caddy-image.tar" "$tmp/local-image.tar"
[[ $(docker_local image inspect -f '{{.Id}}' "$tag") == "$image" ]] || die 'Image tag changed'
echo "PASS: real Caddy Docker save, DiffIDs and immutable-ID re-export ($digest)"
