#!/usr/bin/env python3
"""Administrative transactional migration executor; not a sandbox or auto-deploy entrypoint."""
import argparse
from datetime import datetime, timezone
import hashlib
import importlib.util
import os
from pathlib import Path
import re
import stat
import subprocess

import psycopg
from psycopg.pq import TransactionStatus
from pglast import parser

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('backup', HERE / 'migration-backup.py')
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)
s, p = b.s, b.p

# Explicit initial subset. Other SQL needs a separately reviewed admin procedure.
ALLOWED = {
    'CreateStmt', 'AlterTableStmt', 'IndexStmt', 'CreateFunctionStmt',
    'ViewStmt', 'CreatePolicyStmt', 'AlterPolicyStmt', 'CreateEnumStmt',
    'AlterEnumStmt', 'CreateTrigStmt', 'CommentStmt', 'InsertStmt',
    'UpdateStmt', 'DeleteStmt',
}


def statements(sql):
    p.require(parser.get_postgresql_version()[0] == 17, 'PostgreSQL 17 parser required')
    pieces = parser.split(sql)
    p.require(bool(pieces), 'empty migration')
    for piece in pieces:
        nodes = parser.parse_sql(piece)
        p.require(len(nodes) == 1, 'single parsed statement required')
        node = nodes[0].stmt
        p.require(type(node).__name__ in ALLOWED, 'statement outside transactional subset')
        p.require(not getattr(node, 'concurrent', False), 'concurrent operation rejected')
    return pieces


def load_sql(repo, plan):
    result = []
    for item in plan['pending']:
        data = p.git(repo, 'cat-file', 'blob', item['git_blob'])
        p.require(0 < len(data) <= p.MAX_SQL and b'\0' not in data, 'invalid SQL')
        p.require(hashlib.sha256(data).hexdigest() == item['sha256'], 'SQL hash changed')
        result.append((item, statements(data.decode('utf-8'))))
    p.require(bool(result), 'empty migration plan')
    return result


def registry(conn):
    # Reuse the exact capture SELECT, not its standalone transaction wrapper.
    text = (HERE / 'read-registry.sql').read_text(encoding='utf-8')
    query = text[text.index('SELECT jsonb_build_object('):text.rindex('\nCOMMIT;')]
    conn.execute("SET LOCAL search_path = pg_catalog, pg_temp")
    return conn.execute(query).fetchone()[0]


def registry_metadata(conn):
    """Preserve exact historical timestamps and singleton metadata, not just flags."""
    conn.execute("SET LOCAL search_path = pg_catalog, pg_temp")
    state = conn.execute(
        'SELECT singleton, format_version, baseline_commit, initialized_at '
        'FROM panda_migrations.registry_state').fetchall()
    rows = conn.execute(
        'SELECT name, registered_at, applied_at FROM panda_migrations.migration_registry'
    ).fetchall()
    return state, {name: (registered, applied) for name, registered, applied in rows}


def capture_schema(conn):
    # Export the current DB snapshot; pg_dump must import it from the same
    # database. This avoids comparing a separate point in time.
    snapshot = conn.execute('SELECT pg_catalog.pg_export_snapshot()').fetchone()[0]
    return subprocess.check_output(
        ['bash', str(HERE / 'schema-digest.sh'), '--snapshot', snapshot],
        stderr=subprocess.DEVNULL, timeout=120)


def consume_attempt(directory, context):
    # Keep the marker even after rollback, crash or ambiguous commit result.
    # Directory lives outside the DB and its backups, on one admin authority.
    p.require(directory.is_absolute(), 'absolute attempts directory required')
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        p.require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700,
                  'private administrative attempts directory required')
        name = context['attempt']
        p.require(bool(re.fullmatch(r'[0-9a-f]{32}', name)), 'invalid attempt')
        marker = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                         0o600, dir_fd=fd)
        with os.fdopen(marker, 'wb') as f:
            f.write(p.canonical(context))
            f.flush()
            os.fsync(f.fileno())
        os.fsync(fd)
    finally:
        os.close(fd)


def require_connection_environment():
    p.require(os.environ.get('PANDA_WRITES_PAUSED') == 'YES', 'operator must confirm paused writes')
    p.require(os.environ.get('PGUSER') == 'postgres', 'administrative role required')
    p.require(bool(re.fullmatch(r'[A-Za-z0-9_.-]+', os.environ.get('PGDATABASE', ''))),
              'explicit database required')
    p.require(bool(re.fullmatch(r'[A-Za-z0-9_./:-]+', os.environ.get('PGHOST', ''))),
              'explicit single host required')
    p.require(bool(re.fullmatch(r'[0-9]{1,5}', os.environ.get('PGPORT', ''))),
              'explicit port required')
    p.require(not any(os.environ.get(key) for key in ('PGSERVICE', 'PGHOSTADDR')),
              'ambiguous connection settings')


def apply(repo, baseline, installed, target, approval, schema, instance, context,
          receipt, bundle, attempts, database_identity):
    require_connection_environment()
    plan = p.plan(repo, installed, target)
    p.check_approval_bytes(plan, approval)
    sql = load_sql(repo, plan)
    b.verify(plan, schema, instance, context, receipt, bundle, datetime.now(timezone.utc), database_identity)
    # Session lock acquired before taking the repeatable-read snapshot. Closing
    # the connection releases the lock, including on failure.
    with psycopg.connect('', autocommit=True, connect_timeout=5) as conn:
        conn.execute("SET search_path = pg_catalog, pg_temp")
        p.require(conn.info.server_version // 10000 == 17, 'PostgreSQL 17 required')
        p.require(conn.execute(
            "SELECT current_user = 'postgres' AND pg_catalog.current_database() = %s",
            (os.environ['PGDATABASE'],)).fetchone()[0], 'unexpected database identity')
        actual = conn.execute((HERE / 'read-identity.sql').read_text(encoding='utf-8')).fetchone()
        p.require(actual is not None, 'primary administrative database required')
        b.identity.verify(database_identity, actual[0])
        p.require(conn.execute('SELECT pg_catalog.pg_try_advisory_lock(183490217, 1)').fetchone()[0],
                  'another administrative migration is active')
        with conn.transaction():
            conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
            conn.execute("SET LOCAL lock_timeout = '5s'")
            conn.execute("SET LOCAL statement_timeout = '5min'")
            conn.execute("SET LOCAL transaction_timeout = '20min'")
            conn.execute("SET LOCAL standard_conforming_strings = on")
            conn.execute('LOCK TABLE panda_migrations.registry_state, panda_migrations.migration_registry IN SHARE ROW EXCLUSIVE MODE')
            before = registry(conn)
            before_state, before_metadata = registry_metadata(conn)
            verified = s.verify_registry(repo, baseline, installed, target, before)
            p.require(verified == plan, 'registry plan changed')
            s.verify_schema(schema, capture_schema(conn))
            p.require(datetime.now(timezone.utc) <= b.utc(context['created_at']) + b.MAX_AGE,
                      'backup attempt expired before execution')
            consume_attempt(attempts, context)
            for item, pieces in sql:
                for piece in pieces:
                    conn.execute('SET LOCAL search_path = public, pg_temp')
                    # Extended protocol accepts only one statement. No psql
                    # metacommands, transaction directives or client shell.
                    with conn.cursor() as cur:
                        cur.execute(piece, prepare=True)
                    p.require(conn.info.transaction_status == TransactionStatus.INTRANS,
                              'transaction unexpectedly ended')
                conn.execute('SET LOCAL search_path = pg_catalog')
                conn.execute(
                    "INSERT INTO panda_migrations.migration_registry "
                    "(name, git_blob, sha256, kind, release_commit, applied_at) "
                    "VALUES (%s, %s, %s, 'applied', %s, clock_timestamp())",
                    (item['name'], item['git_blob'], item['sha256'], target))
            # Deferred constraint triggers must run before the last validation.
            conn.execute('SET CONSTRAINTS ALL IMMEDIATE')
            after = registry(conn)
            after_state, after_metadata = registry_metadata(conn)
            p.require(after_state == before_state and all(
                after_metadata.get(name) == metadata for name, metadata in before_metadata.items()),
                'historical registry metadata changed')
            s.verify_registry(repo, baseline, target, target, after)
            after_by_name = {row['name']: row for row in after['rows']}
            p.require(all(after_by_name[row['name']] == row for row in before['rows']),
                      'historical registry rows changed')
            p.require(conn.info.transaction_status == TransactionStatus.INTRANS,
                      'transaction unexpectedly ended')
        # Successful exit from transaction is the only success path.
    return len(sql)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('repository', type=Path)
    cli.add_argument('baseline')
    cli.add_argument('installed')
    cli.add_argument('target')
    for name in ('approval', 'schema', 'context', 'receipt', 'bundle', 'attempts', 'identity'):
        cli.add_argument('--' + name, type=Path, required=True)
    cli.add_argument('--instance', required=True)
    args = cli.parse_args()
    try:
        p.admin_files.private_directory(args.bundle)
        p.admin_files.private_directory(args.attempts)
        count = apply(args.repository, args.baseline, args.installed, args.target,
                      p.admin_files.read(args.approval), p.admin_files.read(args.schema), args.instance,
                      b.load(args.context), b.load(args.receipt), args.bundle, args.attempts, b.load(args.identity))
    except (ValueError, OSError, subprocess.SubprocessError, psycopg.Error, parser.ParseError) as exc:
        cli.exit(1, f'MIGRATION EXECUTION STOPPED: {type(exc).__name__}; inspect state before retry\n')
    print(f'PASS: committed {count} migrations; application deployment not authorized')


if __name__ == '__main__':
    main()
