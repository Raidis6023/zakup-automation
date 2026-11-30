#!/usr/bin/env bash
# Regression test for pg_dump omitting orphaned extension-initial schema ACLs.
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
db=""

cleanup() {
  if [[ -n "$db" ]]; then
    docker rm -f "$db" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT

db="$(docker run -d --network none -e POSTGRES_PASSWORD=ci-only-unused postgres:17 \
  -c allow_system_table_mods=on)"
ready=0
for _ in $(seq 1 60); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[[ "$ready" == 1 ]] || {
  echo "PostgreSQL test container did not become ready" >&2
  exit 1
}

psql_source() {
  docker exec -i "$db" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

echo "===== CREATE ORPHANED INITIAL ACL ====="
psql_source <<'SQL'
CREATE ROLE anon;
CREATE SCHEMA graphql;
GRANT USAGE ON SCHEMA graphql TO anon;
INSERT INTO pg_catalog.pg_init_privs
    (objoid, classoid, objsubid, privtype, initprivs)
SELECT oid, 'pg_catalog.pg_namespace'::regclass, 0, 'e', nspacl
FROM pg_catalog.pg_namespace
WHERE nspname = 'graphql';
SQL

echo "===== CONFIRM PG_DUMP BASELINE OMISSION ====="
docker exec "$db" pg_dump -U postgres -d postgres --format=custom -f /tmp/source.dump
toc="$(docker exec "$db" pg_restore --list /tmp/source.dump)"
if grep -Fq 'ACL - SCHEMA graphql postgres' <<<"$toc"; then
  echo "Expected pg_dump to omit the unchanged orphaned initial ACL" >&2
  exit 1
fi

echo "===== RESTORE AND APPLY ACL SIDECAR ====="
docker exec "$db" createdb -U postgres restored
docker exec "$db" pg_restore -U postgres -d restored /tmp/source.dump
docker exec "$db" psql -X -U postgres -d restored -v ON_ERROR_STOP=1 \
  -c 'GRANT CREATE ON SCHEMA graphql TO PUBLIC;'

docker exec -i "$db" psql -X -qAt -U postgres -d postgres -v ON_ERROR_STOP=1 \
  < "$script_dir/export-orphaned-extension-acls.sql" > "$tmp/orphaned-extension-acls.sql"
grep -Fq 'GRANT USAGE ON SCHEMA graphql TO anon;' "$tmp/orphaned-extension-acls.sql"
grep -Fq 'REVOKE ALL PRIVILEGES ON SCHEMA graphql FROM PUBLIC;' "$tmp/orphaned-extension-acls.sql"

docker exec -i "$db" psql -X -U postgres -d restored -v ON_ERROR_STOP=1 \
  < "$tmp/orphaned-extension-acls.sql" >/dev/null

acl_query="$(cat <<'SQL'
SELECT string_agg(
    format(
        '%s:%s:%s:%s',
        COALESCE(grantee.rolname, 'PUBLIC'),
        acl.privilege_type,
        acl.is_grantable,
        grantor.rolname
    ),
    ',' ORDER BY
        COALESCE(grantee.rolname, 'PUBLIC'),
        acl.privilege_type,
        acl.is_grantable,
        grantor.rolname
)
FROM pg_catalog.pg_namespace n
CROSS JOIN LATERAL pg_catalog.aclexplode(
    COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))
) acl
LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid = acl.grantee
JOIN pg_catalog.pg_roles grantor ON grantor.oid = acl.grantor
WHERE n.nspname = 'graphql';
SQL
)"

source_acl="$(docker exec "$db" psql -X -qAt -U postgres -d postgres -c "$acl_query")"
restored_acl="$(docker exec "$db" psql -X -qAt -U postgres -d restored -c "$acl_query")"
[[ "$source_acl" == "$restored_acl" ]] || {
  echo "Restored ACL differs from source" >&2
  exit 1
}

# Applying the sidecar a second time must be harmless.
docker exec -i "$db" psql -X -U postgres -d restored -v ON_ERROR_STOP=1 \
  < "$tmp/orphaned-extension-acls.sql" >/dev/null
restored_acl_again="$(docker exec "$db" psql -X -qAt -U postgres -d restored -c "$acl_query")"
[[ "$source_acl" == "$restored_acl_again" ]]

echo "===== FAIL-CLOSED UNSUPPORTED ACL CASES ====="
psql_source <<'SQL'
CREATE ROLE acl_grantor;
GRANT USAGE, CREATE ON SCHEMA graphql TO acl_grantor WITH GRANT OPTION;
SET ROLE acl_grantor;
GRANT CREATE ON SCHEMA graphql TO anon;
RESET ROLE;
SQL
if psql_source -qAt < "$script_dir/export-orphaned-extension-acls.sql" \
    > "$tmp/non-owner-grantor.sql" 2> "$tmp/non-owner-grantor.log"; then
  echo "Non-owner ACL grantor was silently accepted" >&2
  exit 1
fi
grep -Fq 'non-owner grantor' "$tmp/non-owner-grantor.log"

psql_source <<'SQL'
REVOKE CREATE ON SCHEMA graphql FROM anon CASCADE;
REVOKE ALL PRIVILEGES ON SCHEMA graphql FROM acl_grantor CASCADE;
CREATE FUNCTION public.orphaned_acl_fixture() RETURNS integer
LANGUAGE sql IMMUTABLE AS 'SELECT 1';
GRANT EXECUTE ON FUNCTION public.orphaned_acl_fixture() TO anon;
INSERT INTO pg_catalog.pg_init_privs
    (objoid, classoid, objsubid, privtype, initprivs)
SELECT oid, 'pg_catalog.pg_proc'::regclass, 0, 'e', proacl
FROM pg_catalog.pg_proc
WHERE proname = 'orphaned_acl_fixture'
  AND pronamespace = 'public'::regnamespace;
SQL

if psql_source -qAt < "$script_dir/export-orphaned-extension-acls.sql" \
    > "$tmp/unsupported.sql" 2> "$tmp/unsupported.log"; then
  echo "Unsupported orphaned object ACL was silently accepted" >&2
  exit 1
fi
grep -Fq 'unsupported orphaned extension ACL objects' "$tmp/unsupported.log"

echo "PASS: orphaned extension ACLs are captured, restorable, idempotent, and fail closed"
