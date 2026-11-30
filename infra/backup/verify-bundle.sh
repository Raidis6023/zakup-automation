#!/usr/bin/env bash
# Verify an extracted Panda backup bundle. READ-ONLY: never restores SQL.
set -Eeuo pipefail
umask 077
bundle="${1:-}"
[[ "$bundle" == /* && -d "$bundle" && ! -L "$bundle" ]] || {
  echo "Provide an absolute extracted backup directory" >&2
  exit 64
}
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
  1|2) ;;
  *) echo "Unsupported backup format" >&2; exit 2 ;;
esac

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

if [[ "$format" == 2 ]]; then
  verify_acl_sidecar orphaned-extension-acls.sql
fi
if grep -qx 'BACKUP_SCOPE=local' "$bundle/manifest.txt"; then
  for path in supabase-internal.dump supabase-internal-objects.txt; do
    [[ -s "$bundle/$path" && ! -L "$bundle/$path" ]] || {
      echo "INCOMPLETE: missing internal database component $path" >&2
      exit 2
    }
    grep -Fq "  ./$path" "$bundle/SHA256SUMS" || exit 2
  done
  if [[ "$format" == 2 ]]; then
    verify_acl_sidecar supabase-internal-orphaned-extension-acls.sql
  fi
  [[ "$(head -c 5 "$bundle/supabase-internal.dump")" == PGDMP ]] || exit 2
fi
# SHA256 checks every protected component without printing its contents.
(cd "$bundle" && sha256sum --check --quiet SHA256SUMS)
[[ "$(head -c 5 "$bundle/postgres.dump")" == "PGDMP" ]] || {
  echo "Postgres dump is not a custom-format archive" >&2
  exit 2
}
tar -tf "$bundle/storage.tar" >/dev/null
printf 'PASS: all required backup components and checksums verified (format=%s)\n' "$format"
if [[ "$format" == 1 ]]; then
  printf 'WARNING: legacy format 1 has no orphaned-extension ACL sidecars\n'
fi
