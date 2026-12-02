#!/usr/bin/env bash
# Verify an extracted Panda backup bundle. READ-ONLY: never restores SQL.
set -Eeuo pipefail
umask 077
bundle="${1:-}"
[[ "$bundle" == /* && -d "$bundle" && ! -L "$bundle" ]] || {
  echo "Provide an absolute extracted backup directory" >&2
  exit 64
}
# Inventory must match every regular file before any manifest or archive is parsed.
python3 -B -I "$(dirname -- "${BASH_SOURCE[0]}")/bundle-inventory.py" "$bundle"
(cd "$bundle" && sha256sum --check --quiet SHA256SUMS)
for path in postgres.dump postgres-globals.sql postgres-objects.txt storage.tar \
  host-config/supabase.env host-config/panda.env \
  db-config/pgsodium_root.key panda-secrets/supabase-secret-key \
  panda-secrets/cron-secret SHA256SUMS manifest.txt; do
  [[ -s "$bundle/$path" && ! -L "$bundle/$path" ]] || {
    echo "INCOMPLETE: missing or symlinked backup component $path" >&2
    exit 2
  }
done
format_count="$(grep -c '^PANDA_BACKUP_FORMAT=' "$bundle/manifest.txt" || true)"
[[ "$format_count" == 1 ]] || {
  echo "Invalid backup format marker" >&2
  exit 2
}
format="$(sed -n 's/^PANDA_BACKUP_FORMAT=//p' "$bundle/manifest.txt")"
case "$format" in
  1|2|3) ;;
  *) echo "Unsupported backup format" >&2; exit 2 ;;
esac

# Older bundles may lack a scope marker. If present, it must be unambiguous.
scope_count="$(grep -c '^BACKUP_SCOPE=' "$bundle/manifest.txt" || true)"
scope=""
if [[ "$scope_count" == 1 ]]; then
  scope="$(sed -n 's/^BACKUP_SCOPE=//p' "$bundle/manifest.txt")"
  case "$scope" in
    local|external) ;;
    *) echo "Unsupported backup scope" >&2; exit 2 ;;
  esac
elif [[ "$scope_count" != 0 ]]; then
  echo "Duplicate backup scope marker" >&2
  exit 2
fi

verify_acl_sidecar() {
  local path="$1"
  [[ -s "$bundle/$path" && ! -L "$bundle/$path" ]] || {
    echo "INCOMPLETE: missing or symlinked ACL sidecar $path" >&2
    exit 2
  }
  grep -qx 'BEGIN;' "$bundle/$path" || {
    echo "Invalid ACL sidecar transaction start: $path" >&2
    exit 2
  }
  grep -qx 'COMMIT;' "$bundle/$path" || {
    echo "Invalid ACL sidecar transaction end: $path" >&2
    exit 2
  }
  grep -Fq "  ./$path" "$bundle/SHA256SUMS" || {
    echo "ACL sidecar is not checksummed: $path" >&2
    exit 2
  }
}

if [[ "$format" == 2 || "$format" == 3 ]]; then
  verify_acl_sidecar orphaned-extension-acls.sql
fi
if [[ "$scope" == local ]]; then
  for path in supabase-internal.dump supabase-internal-objects.txt; do
    [[ -s "$bundle/$path" && ! -L "$bundle/$path" ]] || {
      echo "INCOMPLETE: missing internal database component $path" >&2
      exit 2
    }
    grep -Fq "  ./$path" "$bundle/SHA256SUMS" || exit 2
  done
  if [[ "$format" == 2 || "$format" == 3 ]]; then
    verify_acl_sidecar supabase-internal-orphaned-extension-acls.sql
  fi
  [[ "$(head -c 5 "$bundle/supabase-internal.dump")" == PGDMP ]] || exit 2
elif [[ "$format" == 3 ]]; then
  echo "Format 3 is reserved for local backups" >&2
  exit 2
fi

if [[ "$format" == 3 ]]; then
  for path in caddy-certs.tar caddy-config.tar caddy-image.tar caddy-image.txt \
    host-config/Caddyfile host-config/compose.lan.yaml; do
    [[ -s "$bundle/$path" && ! -L "$bundle/$path" ]] || {
      echo "INCOMPLETE: missing or symlinked Caddy component $path" >&2
      exit 2
    }
    grep -Fq "  ./$path" "$bundle/SHA256SUMS" || {
      echo "Caddy component is not checksummed: $path" >&2
      exit 2
    }
  done
  grep -qx 'CADDY_IMAGE_REF=caddy:2.10-alpine' "$bundle/caddy-image.txt" || exit 2
  grep -Eq '^CADDY_CONTAINER_ID=[0-9a-f]{64}$' "$bundle/caddy-image.txt" || exit 2
  grep -Eq '^CADDY_IMAGE_ID=sha256:[0-9a-f]{64}$' "$bundle/caddy-image.txt" || exit 2
  grep -Eq '^CADDY_REPO_DIGEST=caddy@sha256:[0-9a-f]{64}$' "$bundle/caddy-image.txt" || exit 2
  grep -Eq '^PANDA_LAN_IP=([0-9]{1,3}\.){3}[0-9]{1,3}$' "$bundle/caddy-image.txt" || exit 2
  grep -q 'tls internal' "$bundle/host-config/Caddyfile" || exit 2
  grep -q 'panda_lan_certs' "$bundle/host-config/compose.lan.yaml" || exit 2
  grep -q 'panda_lan_config' "$bundle/host-config/compose.lan.yaml" || exit 2
  tar -tf "$bundle/caddy-certs.tar" >/dev/null
  tar -tf "$bundle/caddy-config.tar" >/dev/null
  tar -tf "$bundle/caddy-image.tar" | grep -Fx 'manifest.json' >/dev/null || {
    echo "Caddy image archive has no Docker manifest" >&2
    exit 2
  }
  tar -xOf "$bundle/caddy-image.tar" manifest.json | grep -F '"caddy:2.10-alpine"' >/dev/null || {
    echo "Caddy image archive does not retain the Compose image tag" >&2
    exit 2
  }
  for path in \
    ./caddy/pki/authorities/local/root.key \
    ./caddy/pki/authorities/local/root.crt \
    ./caddy/pki/authorities/local/intermediate.key \
    ./caddy/pki/authorities/local/intermediate.crt; do
    tar -tf "$bundle/caddy-certs.tar" | grep -Fx "$path" >/dev/null || {
      echo "Caddy CA archive is missing $path" >&2
      exit 2
    }
  done
  tar -tf "$bundle/caddy-config.tar" | grep -Fx './caddy/autosave.json' >/dev/null || {
    echo "Caddy config archive is missing autosave.json" >&2
    exit 2
  }
fi

# The optional versioned reference is mandatory when advertised; legacy
# snapshots without either marker or file remain readable.
if grep -q '^POSTGRES_STATE_FORMAT=' "$bundle/manifest.txt" ||
   [[ -e "$bundle/postgres-state-reference.json" || -L "$bundle/postgres-state-reference.json" ]]; then
  python3 -B -I "$(dirname -- "${BASH_SOURCE[0]}")/restore-state-reference.py" verify-bundle "$bundle"
fi
[[ "$(head -c 5 "$bundle/postgres.dump")" == "PGDMP" ]] || {
  echo "Postgres dump is not a custom-format archive" >&2
  exit 2
}
tar -tf "$bundle/storage.tar" >/dev/null
printf 'PASS: all required backup components and checksums verified (format=%s)\n' "$format"
if [[ "$format" == 1 ]]; then
  printf 'WARNING: legacy format 1 has no orphaned-extension ACL sidecars\n'
fi
if [[ "$format" == 1 || "$format" == 2 ]] && [[ "$scope" == local ]]; then
  printf 'WARNING: legacy local format has no Caddy CA and HTTPS state\n'
fi
