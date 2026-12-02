#!/usr/bin/env bash
# Synthetic format-3 bundle verification; no database, Docker daemon or real keys.
set -Eeuo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
bundle="$tmp/bundle"
mkdir -p "$bundle"/{host-config,db-config,panda-secrets,caddy-certs/caddy/pki/authorities/local,caddy-config/caddy,caddy-image}
printf 'PGDMPsynthetic-postgres-dump\n' > "$bundle/postgres.dump"
printf 'CREATE ROLE synthetic;\n' > "$bundle/postgres-globals.sql"
printf 'TOC synthetic\n' > "$bundle/postgres-objects.txt"
printf 'PGDMPsynthetic-internal-dump\n' > "$bundle/supabase-internal.dump"
printf 'TOC internal\n' > "$bundle/supabase-internal-objects.txt"
printf 'BEGIN;\nCOMMIT;\n' > "$bundle/orphaned-extension-acls.sql"
printf 'BEGIN;\nCOMMIT;\n' > "$bundle/supabase-internal-orphaned-extension-acls.sql"
printf 'synthetic storage\n' > "$tmp/storage.txt"
tar -cf "$bundle/storage.tar" -C "$tmp" storage.txt
printf 'synthetic key\n' > "$bundle/db-config/pgsodium_root.key"
printf 'synthetic secret\n' > "$bundle/panda-secrets/supabase-secret-key"
printf 'synthetic cron secret\n' > "$bundle/panda-secrets/cron-secret"
printf 'synthetic env\n' > "$bundle/host-config/supabase.env"
printf 'synthetic env\n' > "$bundle/host-config/panda.env"
cat > "$bundle/host-config/Caddyfile" <<'CADDY'
tls internal
CADDY
cat > "$bundle/host-config/compose.lan.yaml" <<'COMPOSE'
volumes:
  panda_lan_certs:
  panda_lan_config:
COMPOSE
printf 'synthetic root key\n' > "$bundle/caddy-certs/caddy/pki/authorities/local/root.key"
printf 'synthetic root certificate\n' > "$bundle/caddy-certs/caddy/pki/authorities/local/root.crt"
printf 'synthetic intermediate key\n' > "$bundle/caddy-certs/caddy/pki/authorities/local/intermediate.key"
printf 'synthetic intermediate certificate\n' > "$bundle/caddy-certs/caddy/pki/authorities/local/intermediate.crt"
printf '{"apps":{}}\n' > "$bundle/caddy-config/caddy/autosave.json"
printf '[{"Config":"config.json","RepoTags":["caddy:2.10-alpine"],"Layers":["layer.tar"]}]\n' > "$bundle/caddy-image/manifest.json"
printf 'synthetic layer\n' > "$bundle/caddy-image/layer.tar"
layer_digest=$(sha256sum "$bundle/caddy-image/layer.tar" | cut -d ' ' -f 1)
printf '{"architecture":"amd64","rootfs":{"type":"layers","diff_ids":["sha256:%s"]}}\n' "$layer_digest" > "$bundle/caddy-image/config.json"
tar -cf "$bundle/caddy-certs.tar" -C "$bundle/caddy-certs" .
tar -cf "$bundle/caddy-config.tar" -C "$bundle/caddy-config" .
tar -cf "$bundle/caddy-image.tar" -C "$bundle/caddy-image" manifest.json config.json layer.tar
printf 'CADDY_CONTAINER_ID=%064d\n' 1 > "$bundle/caddy-image.txt"
printf 'CADDY_IMAGE_REF=caddy:2.10-alpine\n' >> "$bundle/caddy-image.txt"
printf 'CADDY_IMAGE_ID=sha256:%064d\n' 2 >> "$bundle/caddy-image.txt"
printf 'CADDY_REPO_DIGEST=caddy@sha256:%064d\n' 3 >> "$bundle/caddy-image.txt"
printf 'PANDA_LAN_IP=10.24.13.231\n' >> "$bundle/caddy-image.txt"
printf 'PANDA_BACKUP_FORMAT=3\nUTC=2026-11-30T00:00:00Z\nPOSTGRES=170006\nBACKUP_SCOPE=local\n' > "$bundle/manifest.txt"

make_sums() {
  (cd "$bundle"; find . -type f ! -path ./SHA256SUMS -print0 | LC_ALL=C sort -z |
    xargs -0 -r sha256sum > SHA256SUMS)
}
expect_reject() {
  local description="$1"
  if bash "$script_dir/verify-bundle.sh" "$bundle" >/dev/null 2>&1; then
    echo "Expected rejection: $description" >&2
    exit 1
  fi
}

make_sums
bash "$script_dir/verify-bundle.sh" "$bundle"

# Omitting a required file from the manifest must fail even if all listed
# hashes are valid. Check inventory before consuming any archive metadata.
for omitted in manifest.txt postgres.dump postgres-globals.sql; do
  make_sums
  sed -i "\\|  ./${omitted}$|d" "$bundle/SHA256SUMS"
  expect_reject "unchecked required component: $omitted"
done
make_sums
printf 'unexpected\n' > "$bundle/unlisted"
expect_reject 'unchecked extra component'
rm "$bundle/unlisted"
ln -s postgres.dump "$bundle/unlisted"
expect_reject 'unlisted symlink'
rm "$bundle/unlisted"
make_sums

# Scope is a single known value, not just the presence of a local line.
cp "$bundle/manifest.txt" "$tmp/scope-manifest.txt"
for markers in $'BACKUP_SCOPE=local\nBACKUP_SCOPE=local' $'BACKUP_SCOPE=local\nBACKUP_SCOPE=external' 'BACKUP_SCOPE=unknown' 'BACKUP_SCOPE=' ''; do
  sed '/^BACKUP_SCOPE=/d' "$tmp/scope-manifest.txt" > "$bundle/manifest.txt"
  if [[ -n "$markers" ]]; then printf '%s\n' "$markers" >> "$bundle/manifest.txt"; fi
  make_sums
  expect_reject "invalid format-3 scope: $markers"
done
# Legacy external bundles with no scope are still readable, but a present
# unknown marker must not silently bypass the local-component checks.
sed -e 's/^PANDA_BACKUP_FORMAT=3$/PANDA_BACKUP_FORMAT=2/' -e '/^BACKUP_SCOPE=/d' \
  "$tmp/scope-manifest.txt" > "$bundle/manifest.txt"
make_sums
bash "$script_dir/verify-bundle.sh" "$bundle"
printf 'BACKUP_SCOPE=external\n' >> "$bundle/manifest.txt"
make_sums
bash "$script_dir/verify-bundle.sh" "$bundle"
sed -i 's/^BACKUP_SCOPE=external$/BACKUP_SCOPE=disposable-ci/' "$bundle/manifest.txt"
make_sums
bash "$script_dir/verify-bundle.sh" "$bundle"
sed -i 's/^BACKUP_SCOPE=disposable-ci$/BACKUP_SCOPE=unknown/' "$bundle/manifest.txt"
make_sums
expect_reject 'unknown legacy scope'
cp "$tmp/scope-manifest.txt" "$bundle/manifest.txt"
make_sums

# Fresh checksums do not make an unsafe volume archive acceptable.
cp "$bundle/storage.tar" "$tmp/storage.tar"
printf 'not a tar\n' > "$bundle/storage.tar"
make_sums
expect_reject 'malformed Storage tar'
ln -s /etc/passwd "$tmp/unsafe-link"
tar -cf "$bundle/storage.tar" -C "$tmp" unsafe-link
make_sums
expect_reject 'symlink inside Storage tar'
cp "$tmp/storage.tar" "$bundle/storage.tar"
cp "$bundle/caddy-config.tar" "$tmp/config.tar"
: > "$bundle/caddy-config/caddy/autosave.json"
tar -cf "$bundle/caddy-config.tar" -C "$bundle/caddy-config" .
make_sums
expect_reject 'empty Caddy autosave'
printf '{"apps":{}}\n' > "$bundle/caddy-config/caddy/autosave.json"
cp "$tmp/config.tar" "$bundle/caddy-config.tar"
make_sums

# A marked reference must be complete, checksummed and semantically valid.
cp "$bundle/manifest.txt" "$tmp/manifest.txt"
printf 'POSTGRES_STATE_FORMAT=1\n' >> "$bundle/manifest.txt"
make_sums
expect_reject 'missing marked PostgreSQL reference'
python3 - "$bundle/postgres-state-reference.json" <<'PY'
import json
import sys
with open(sys.argv[1], 'w') as stream:
    json.dump({'version': 1, 'query_sha256': 'a' * 64, 'image_id': 'sha256:' + 'b' * 64,
               'databases': {db: {'sha256': 'c' * 64, 'records': 10}
                             for db in ('postgres', '_supabase')}}, stream)
PY
make_sums
bash "$script_dir/verify-bundle.sh" "$bundle"
printf '{}\n' > "$bundle/postgres-state-reference.json"
make_sums
expect_reject 'invalid marked PostgreSQL reference'
cp "$tmp/manifest.txt" "$bundle/manifest.txt"
make_sums
expect_reject 'unmarked PostgreSQL reference'
rm "$bundle/postgres-state-reference.json"
make_sums

# Metadata with a freshly updated checksum must still fail semantic validation.
cp "$bundle/caddy-image.txt" "$tmp/caddy-image.txt"
sed -i 's/^CADDY_REPO_DIGEST=.*/CADDY_REPO_DIGEST=not-a-digest/' "$bundle/caddy-image.txt"
make_sums
expect_reject 'invalid immutable image digest'
cp "$tmp/caddy-image.txt" "$bundle/caddy-image.txt"

# The verifier must reject an archive that lost the persistent CA private key.
tar -cf "$bundle/caddy-certs.tar" -C "$bundle/caddy-certs" \
  --exclude='./caddy/pki/authorities/local/root.key' .
make_sums
expect_reject 'missing Caddy root private key'
tar -cf "$bundle/caddy-certs.tar" -C "$bundle/caddy-certs" .
make_sums
bash "$script_dir/verify-bundle.sh" "$bundle"

# Valid checksums do not prove that the declared Docker payload is present.
cp "$bundle/caddy-image.tar" "$tmp/image.tar"
tar -cf "$bundle/caddy-image.tar" -C "$bundle/caddy-image" manifest.json config.json
make_sums
expect_reject 'missing referenced image layer'
printf 'changed layer\n' >> "$bundle/caddy-image/layer.tar"
tar -cf "$bundle/caddy-image.tar" -C "$bundle/caddy-image" manifest.json config.json layer.tar
make_sums
expect_reject 'layer DiffID mismatch'
printf 'synthetic layer\n' > "$bundle/caddy-image/layer.tar"
cp "$tmp/image.tar" "$bundle/caddy-image.tar"
printf 'PANDA_LAN_IP=10.0.0.1\n' >> "$bundle/caddy-image.txt"
make_sums
expect_reject 'duplicate image metadata'
cp "$tmp/caddy-image.txt" "$bundle/caddy-image.txt"
make_sums
bash "$script_dir/verify-bundle.sh" "$bundle"

# The Docker image archive is a required offline recovery component.
tar -cf "$bundle/caddy-certs.tar" -C "$bundle/caddy-certs" .
make_sums
mv "$bundle/caddy-image.tar" "$tmp/caddy-image.tar"
make_sums
expect_reject 'missing Caddy image'
mv "$tmp/caddy-image.tar" "$bundle/caddy-image.tar"
make_sums

# Any mutation after checksum generation must be detected.
printf 'tamper\n' >> "$bundle/caddy-config.tar"
expect_reject 'tampered Caddy configuration archive'

printf 'PASS: format-3 Caddy bundle validation and negative scenarios\n'
