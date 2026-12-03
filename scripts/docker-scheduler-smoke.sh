#!/usr/bin/env bash
# Disposable GitHub-hosted runner only. No external destinations for runtime jobs.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || exit 78
src=$(pwd -P)
temp=$(mktemp -d "$RUNNER_TEMP/panda-scheduler-XXXXXX")
cd "$temp"
mkdir infra
cp -r "$src/infra/scheduler" infra/
cp "$src"/compose{,.server,.scheduler}.yaml .
mkdir secrets
openssl rand -hex 32 > secrets/cron-secret
openssl rand -hex 32 > secrets/supabase-secret-key
chmod 644 secrets/* # disposable bind-mounted test fixtures inside a private tempdir
cat > .env.docker <<ENV
NEXT_PUBLIC_SUPABASE_URL=https://example.invalid
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=test-public
PANDA_SECRETS_DIR=$temp/secrets
ENV
cat > FakeWeb <<'DOCKER'
FROM node:24-bookworm-slim
WORKDIR /fixture
COPY web.cjs .
USER node
CMD ["node","web.cjs"]
DOCKER
cat > web.cjs <<'NODE'
require("http").createServer((req,res)=>{
  res.setHeader("Content-Type","application/json");
  if(req.url==="/api/internal/scheduler-diagnostics"&&req.method==="GET"){
    res.end(JSON.stringify({ok:true,requests:[],controlProtocol:1,control:null}));
    return;
  }
  res.end(JSON.stringify({ok:true,writes_to_database:true,replenishment:{succeeded:true}}));
}).listen(3000);
NODE
cat > fixture.yaml <<'YAML'
services:
  panda-web:
    build:
      dockerfile: FakeWeb
    ports: !override []
    networks: !override [panda_shared]
    healthcheck:
      interval: 1s
YAML
# The name must be unused. Never attach to an existing host's network.
docker network create --internal panda_shared >/dev/null
base=(docker compose -p scheduler-ci -f compose.yaml -f compose.server.yaml -f fixture.yaml --env-file .env.docker)
pair=("${base[@]}" -f compose.scheduler.yaml --profile cutover)
export SCHEDULER_ENABLED=CUTOVER_CONFIRMED
"${pair[@]}" config --quiet
"${base[@]}" up -d --build --wait panda-web
old_web=$(docker inspect -f '{{.Image}}' "$("${base[@]}" ps -q panda-web)")
# Give the paired build a distinct web image, then exercise first-install rollback.
echo '// paired build' >> web.cjs
bash infra/scheduler/manage.sh deploy
bash infra/scheduler/manage.sh check
# The built runner must complete the new control handshake through the existing
# private web route. A fresh legacy report alone is not enough for UI controls.
"${pair[@]}" exec -T panda-web node -e '
  const fs=require("fs");
  (async()=>{
    for(let attempt=0;attempt<30;attempt++){
      try{
        const r=JSON.parse(fs.readFileSync(process.env.PANDA_SCHEDULER_STATUS_FILE,"utf8"));
        if(r.control?.protocol===1&&r.control.available===true&&typeof r.control.paused==="boolean"&&
          Number.isFinite(Date.parse(r.control.checkedAt))&&Array.isArray(r.queuedRoutes))return;
      }catch{}
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    throw Error("Built scheduler did not confirm the command protocol");
  })().catch(error=>{console.error(error.message);process.exit(1);});'
docker inspect --type image -f 'PANDA_SCHEDULER_IMAGE_BYTES={{.Size}} OS={{.Os}} ARCH={{.Architecture}}' panda-scheduler:local
before=$(sha256sum .panda-local/scheduler-release/previous)
first=$("${pair[@]}" ps -q panda-scheduler)
bash infra/scheduler/manage.sh deploy
[[ $(sha256sum .panda-local/scheduler-release/previous) == "$before" ]]
[[ $("${pair[@]}" ps -q panda-scheduler) == "$first" ]]
"${pair[@]}" exec -T panda-scheduler node -e 'if(process.getuid()!==1000)process.exit(1)'
[[ $(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$first") == true ]]
[[ $(docker inspect -f '{{len .HostConfig.PortBindings}}' "$first") == 0 ]]
[[ $(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/panda-scheduler"}}{{.RW}}{{end}}{{end}}' "$("${pair[@]}" ps -q panda-web)") == false ]]
# Scan the uncompressed contents of each scheduler image layer, its config and
# the actual runner logs for the test credential. Never print the credential.
docker image save panda-scheduler:local > image.tar
docker logs "$first" > runner.log 2>&1
python3 - <<'PY'
from pathlib import Path
import tarfile
secret=Path('secrets/cron-secret').read_bytes().strip()
def scan(stream):
    tail=b''
    while block:=stream.read(1024*1024):
        data=tail+block
        if secret in data:
            raise SystemExit("Credential found in image or logs")
        tail=data[-len(secret):]
with tarfile.open('image.tar') as archive:
    import json
    manifest=json.load(archive.extractfile('manifest.json'))[0]
    scan(archive.extractfile(manifest['Config']))
    for name in manifest['Layers']:
        with tarfile.open(fileobj=archive.extractfile(name),mode='r|*') as layer:
            for item in layer:
                if item.isfile():
                    scan(layer.extractfile(item))
with open('runner.log','rb') as stream: scan(stream)
PY
bash infra/scheduler/manage.sh rollback
[[ $(docker inspect -f '{{.Image}}' "$("${base[@]}" ps -q panda-web)") == "$old_web" ]]
[[ $(docker inspect -f '{{.State.Running}}' "$first") == false ]]
docker volume inspect scheduler-ci_panda_scheduler_state >/dev/null
echo "PASS: Compose build, health, repeat deploy, secret scan and rollback"
