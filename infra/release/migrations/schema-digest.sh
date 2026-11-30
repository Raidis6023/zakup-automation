#!/usr/bin/env bash
# Run only with trusted connection settings, as the administrative DB user.
# No schema definitions or error details are printed or persisted.
set -Eeuo pipefail
export LC_ALL=C
export PGCONNECT_TIMEOUT=5
export PGOPTIONS='-c statement_timeout=60000 -c lock_timeout=5000'
if (( $# != 0 )); then
  echo 'Use trusted libpq environment, not command arguments' >&2
  exit 1
fi
# Fixed restrict key makes repeated schema-only dumps comparable. The dump is
# NEVER executed or written to disk. Pin the same pg_dump/server build.
if ! digest=$(pg_dump --no-password --schema-only --create --quote-all-identifiers \
    --restrict-key=PANDARegistryFingerprintV1 2>/dev/null | sha256sum); then
  echo 'SCHEMA CAPTURE REJECTED' >&2
  exit 1
fi
printf '%s\n' "${digest%% *}"
