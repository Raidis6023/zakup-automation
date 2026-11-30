#!/usr/bin/env python3
"""Generate a candidate baseline manifest or approved initialization SQL; never connect to DB."""
import argparse
import importlib.util
from pathlib import Path
import subprocess
import sys

spec = importlib.util.spec_from_file_location('policy', Path(__file__).with_name('migration-plan.py'))
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


def manifest(repo, commit):
    policy.require_commit(repo, commit)
    files = policy.snapshot(repo, commit)
    policy.require(bool(files), 'empty historical migration set')
    return {'version': 1, 'kind': 'imported-baseline', 'baseline': commit,
            'migrations': [policy.describe_blob(repo, name, files[name])
                           for name in sorted(files)]}


def initialization_sql(value):
    # Only use a manifest freshly computed from Git and compared to exact approval.
    # All interpolated values have restricted alphabets; no SQL bodies are emitted.
    commit = value['baseline']
    rows = []
    for item in value['migrations']:
        name, blob, digest = item['name'], item['git_blob'], item['sha256']
        policy.require(bool(policy.NAME.fullmatch(name) and policy.SHA.fullmatch(blob)
                            and len(digest) == 64 and all(c in '0123456789abcdef' for c in digest)),
                       'invalid migration identity')
        rows.append(f"('{name}', '{blob}', '{digest}', 'baseline', '{commit}', NULL)")
    policy.require(bool(policy.SHA.fullmatch(commit) and rows), 'invalid baseline')
    return """-- Approved imported baseline: metadata only, never historical SQL.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(183490217, 1);
DO $guard$
BEGIN
    IF current_user <> 'postgres' THEN
        RAISE EXCEPTION 'baseline requires the administrative postgres role';
    END IF;
END
$guard$;
CREATE SCHEMA panda_migrations AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA panda_migrations FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE panda_migrations.registry_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    format_version integer NOT NULL CHECK (format_version = 1),
    baseline_commit text NOT NULL CHECK (baseline_commit ~ '^[0-9a-f]{40}$'),
    initialized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE panda_migrations.migration_registry (
    name text PRIMARY KEY CHECK (name ~ '^[0-9]{8}([0-9]{6})?_[A-Za-z0-9_-]+[.]sql$'),
    git_blob text NOT NULL CHECK (git_blob ~ '^[0-9a-f]{40}$'),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    kind text NOT NULL CHECK (kind IN ('baseline', 'applied')),
    release_commit text NOT NULL CHECK (release_commit ~ '^[0-9a-f]{40}$'),
    registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    applied_at timestamptz,
    CHECK ((kind = 'baseline' AND applied_at IS NULL)
        OR (kind = 'applied' AND applied_at IS NOT NULL))
);
REVOKE ALL ON ALL TABLES IN SCHEMA panda_migrations FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO panda_migrations.registry_state (singleton, format_version, baseline_commit)
VALUES (true, 1, '""" + commit + """');
INSERT INTO panda_migrations.migration_registry
    (name, git_blob, sha256, kind, release_commit, applied_at)
VALUES
""" + ',\n'.join(rows) + ';\nCOMMIT;\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repository', type=Path)
    parser.add_argument('baseline')
    parser.add_argument('--approval', type=Path,
                        help='exact approved manifest; emit initialization SQL instead of JSON')
    args = parser.parse_args()
    try:
        value = manifest(args.repository, args.baseline)
        if args.approval:
            policy.check_approval(value, args.approval)
            sys.stdout.write(initialization_sql(value))
        else:
            sys.stdout.buffer.write(policy.canonical(value))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.exit(1, f'BASELINE REJECTED: {type(exc).__name__}\n')


if __name__ == '__main__':
    main()
