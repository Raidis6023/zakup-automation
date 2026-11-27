#!/usr/bin/env bash
# Operate only on the web/scheduler pair in the existing Compose project.
set -Eeuo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
root=$(pwd -P)
die() { echo "PANDA Scheduler: $*" >&2; exit 1; }
case "${1:-}" in deploy|check|rollback) action=$1 ;; *) die "Usage: bash infra/scheduler/manage.sh deploy|check|rollback" ;; esac
[[ $# == 1 ]] || die "Expected one command"
command -v docker >/dev/null && command -v flock >/dev/null || die "Docker Compose v2 and flock are required"
docker info >/dev/null || die "Docker daemon unavailable"
docker compose version >/dev/null
[[ -r .env.docker ]] || die "Missing .env.docker in server checkout"
# Lock the existing checkout directory; no credential or lock file to maintain.
exec 9<"$root"
flock -n 9 || die "Another scheduler maintenance command is active"

state=.panda-local/scheduler-release
label() { docker inspect -f "{{index .Config.Labels \"com.docker.compose.project.$2\"}}" "$1"; }
web=$(docker ps -aq --filter label=com.docker.compose.service=panda-web \
  --filter "label=com.docker.compose.project.working_dir=$root" --filter label=com.docker.compose.oneoff=False)
if [[ $action == rollback && -s $state/previous ]]; then
  mapfile -t prev < "$state/previous"
  [[ ${#prev[@]} == 5 ]] || die "Invalid rollback record"
  project=${prev[0]}
  config_files=${prev[1]}
else
  [[ -n $web && $web != *$'\n'* ]] || die "Expected exactly one panda-web in this checkout"
  project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$web")
  config_files=$(label "$web" config_files)
fi
[[ -n $project && $project != '<no value>' ]] || die "Missing Compose project"
original=(docker compose -p "$project" --env-file .env.docker)
IFS=, read -ra files <<<"$config_files"
overlay=false
for file in "${files[@]}"; do
  [[ -f $file ]] || die "A Compose file used by the running release is unavailable: $file"
  original+=(-f "$file")
  [[ $(realpath "$file") != "$root/compose.scheduler.yaml" ]] || overlay=true
done
pair=("${original[@]}")
if [[ $overlay == false ]]; then pair+=(-f "$root/compose.scheduler.yaml"); fi
pair+=(--profile cutover)
"${pair[@]}" config --quiet
docker network inspect panda_shared >/dev/null || die "Existing panda_shared network missing"
sched=$("${pair[@]}" ps -aq panda-scheduler)
[[ $sched != *$'\n'* ]] || die "Multiple scheduler instances"
if [[ -z $sched ]] && docker container inspect panda-scheduler >/dev/null 2>&1; then
  die "Container name panda-scheduler belongs to another project"
fi
up() { "${pair[@]}" up -d --no-deps --no-build --pull never --wait --wait-timeout 180 "$1"; }
drain() { if [[ -n $sched ]]; then "${pair[@]}" stop -t 360 panda-scheduler; fi; }
check() {
  local service id
  for service in panda-web panda-scheduler; do
    id=$("${pair[@]}" ps -q "$service")
    [[ -n $id ]] && [[ $(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id") == healthy ]] ||
      die "$service is not healthy"
  done
  "${pair[@]}" exec -T panda-web node -e '
    const fs = require("fs"); try {
      const r = JSON.parse(fs.readFileSync(process.env.PANDA_SCHEDULER_STATUS_FILE));
      if (!(Date.now()-Date.parse(r.checkedAt)>=0 && Date.now()-Date.parse(r.checkedAt)<420000)) throw Error();
    } catch { console.error("Web cannot read a fresh scheduler report"); process.exit(1); }' || return 1
  "${pair[@]}" exec -T panda-scheduler node health.mjs --operator
}
if [[ $action == check ]]; then check; exit; fi

if [[ $action == rollback ]]; then
  [[ -s $state/previous ]] || die "No saved release"
  # Validate both saved images before stopping any service.
  docker image inspect "${prev[2]}" >/dev/null
  if [[ ${prev[3]} != absent ]]; then docker image inspect "${prev[3]}" >/dev/null; fi
  drain
  docker tag "${prev[2]}" panda-web:local
  if [[ ${prev[3]} != absent ]]; then docker tag "${prev[3]}" panda-scheduler:local; fi
  export SCHEDULER_ENABLED=CUTOVER_CONFIRMED
  "${original[@]}" up -d --no-deps --no-build --pull never --wait --wait-timeout 180 panda-web
  if [[ ${prev[4]} == true ]]; then up panda-scheduler; fi
  rm -f "$state/pending"
  echo "Previous images restored. Verify web and the previous scheduler state."
  exit
fi

[[ ${SCHEDULER_ENABLED:-} == CUTOVER_CONFIRMED ]] || die "Explicit cutover confirmation required"
[[ -n $web && $(docker inspect -f '{{.State.Running}}' "$web") == true ]] || die "Start from an existing running web service"
# Only the standard pair is supported. Never retag another installation's images.
[[ $(docker inspect -f '{{.Config.Image}}' "$web") == panda-web:local ]] || die "Unexpected web image tag"
if [[ -n $sched ]]; then
  [[ $(docker inspect -f '{{.Config.Image}}' "$sched") == panda-scheduler:local ]] || die "Unexpected scheduler image tag"
fi
mkdir -p "$state"
[[ ! -e $state/pending ]] || die "Interrupted update: run rollback before deploying again"
keep_image() {
  local image tag
  image=$(docker inspect -f '{{.Image}}' "$1")
  tag="$2:before-${image#sha256:}"
  docker image tag "$image" "$tag"
  echo "$tag"
}
old_web=$(keep_image "$web" panda-web)
old_sched=absent
was_running=false
if [[ -n $sched ]]; then
  old_sched=$(keep_image "$sched" panda-scheduler)
  was_running=$(docker inspect -f '{{.State.Running}}' "$sched")
fi
"${pair[@]}" build panda-web panda-scheduler
# Initialize an empty named volume as uid 1000 before web mounts it read-only.
# This one-off does not execute the runner or contact any service.
"${pair[@]}" run --rm --no-deps -T --entrypoint node panda-scheduler -e '
  const fs=require("fs"); try {
    fs.accessSync("/state",fs.constants.W_OK|fs.constants.X_OK);
    if(fs.readFileSync(process.env.CRON_SECRET_FILE,"utf8").trim().length<32) throw Error();
  } catch { console.error("Check /state ownership and cron-secret readability for uid 1000"); process.exit(1); }'

matches() {
  local id=$1 image=$2 service=$3 hash
  [[ -n $id ]] || return 1
  hash=$("${pair[@]}" config --hash "$service")
  [[ $(docker inspect -f '{{.Image}}' "$id") == "$(docker image inspect -f '{{.Id}}' "$image")" &&
     $(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$id") == "${hash##* }" ]]
}
if [[ $was_running == true ]] && matches "$web" panda-web:local panda-web && matches "$sched" panda-scheduler:local panda-scheduler; then
  check
  exit
fi
printf '%s\n' "$project" "$config_files" "$old_web" "$old_sched" "$was_running" > "$state/previous.tmp"
mv "$state/previous.tmp" "$state/previous"
touch "$state/pending"
trap 'echo "Update incomplete. Use: bash infra/scheduler/manage.sh rollback" >&2' ERR
drain
up panda-web
up panda-scheduler
# Exit 2 means a healthy runner with an uncertain prior request. Preserve its block.
check_status=0
(check) || check_status=$?
if (( check_status != 0 && check_status != 2 )); then die "Verification failed. Run rollback"; fi
rm -f "$state/pending"
echo "Web and scheduler are running. Previous release saved for rollback."
exit "$check_status"
