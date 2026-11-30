#!/usr/bin/env python3
"""Read-only deployment decision; never executes SQL, builds, or updates approval."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('state', HERE / 'migration-state.py')
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)
p = s.p
INSTANCE = re.compile(r'[A-Za-z0-9_-]{1,64}')
READY_KEYS = {'version', 'status', 'instance', 'baseline', 'database_release', 'schema_sha256'}


def protected(info, directory):
    p.require(info.st_uid == 0 and not info.st_mode & 0o022,
              'administrative state must be root-owned and not writable by others')
    p.require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode),
              'invalid administrative state path')


def read_protected(path):
    # Traverse every component without following links. The deployment user may
    # read this metadata but must not be able to replace any parent or file.
    p.require(path.is_absolute() and len(path.parts) > 1 and '..' not in path.parts,
              'absolute protected state path required')
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open('/', flags)
    try:
        protected(os.fstat(fd), True)
        for part in path.parts[1:-1]:
            next_fd = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = next_fd
            protected(os.fstat(fd), True)
        file_fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(file_fd, 'rb') as f:
            protected(os.fstat(f.fileno()), False)
            raw = f.read(p.MAX_APPROVAL + 1)
        p.require(0 < len(raw) <= p.MAX_APPROVAL, 'invalid administrative state size')
        value = json.loads(raw, object_pairs_hook=s.unique_object)
        p.require(raw == p.canonical(value), 'noncanonical administrative state')
        return value
    finally:
        os.close(fd)


def ready_candidate(repo, baseline, database_release, instance, approved_schema, actual_schema, capture):
    p.require(bool(INSTANCE.fullmatch(instance)), 'invalid instance identifier')
    s.verify_schema(approved_schema, actual_schema)
    s.verify_registry(repo, baseline, database_release, database_release, capture)
    return {'version': 1, 'status': 'ready', 'instance': instance,
            'baseline': baseline, 'database_release': database_release,
            'schema_sha256': approved_schema.decode('ascii').strip()}


def decide(repo, installed, target, instance, state):
    p.require(isinstance(state, dict) and set(state) == READY_KEYS,
              'administrative state unavailable or blocked')
    p.require(type(state['version']) is int and state['version'] == 1
              and state['status'] == 'ready', 'administrative state not ready')
    p.require(bool(INSTANCE.fullmatch(instance)) and state['instance'] == instance,
              'administrative state belongs to another instance')
    digest = state['schema_sha256']
    p.require(isinstance(digest, str) and bool(re.fullmatch(r'[0-9a-f]{64}', digest)),
              'invalid approved schema digest')
    baseline, database_release = state['baseline'], state['database_release']
    p.require(all(isinstance(sha, str) and p.SHA.fullmatch(sha)
                  for sha in (baseline, database_release)), 'invalid administrative SHA')
    p.require(bool(p.snapshot(repo, baseline)), 'empty imported baseline')
    p.plan(repo, baseline, installed)
    p.plan(repo, baseline, database_release)
    app_plan = p.plan(repo, installed, target)
    if app_plan['pending']:
        # A schema-changing application release is only allowed after exact
        # target reconciliation by the administrator. No reusable SQL waiver.
        p.require(database_release == target, 'new SQL requires exact database release')
        return 'SQL_ALREADY_APPLIED'
    # Ordinary code-only deploys must stay on the approved DB lineage and
    # must neither lag nor introduce changes to its migration set.
    p.require(not p.plan(repo, database_release, target)['pending'],
              'target does not match approved database migration set')
    return 'NO_SQL'


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest='action', required=True)
    check = sub.add_parser('check')
    check.add_argument('repository', type=Path)
    check.add_argument('installed')
    check.add_argument('target')
    check.add_argument('--instance', required=True)
    check.add_argument('--state', type=Path, required=True)
    ready = sub.add_parser('candidate-ready')
    ready.add_argument('repository', type=Path)
    ready.add_argument('baseline')
    ready.add_argument('database_release')
    ready.add_argument('--instance', required=True)
    ready.add_argument('--registry', type=Path, required=True)
    ready.add_argument('--approved-schema', type=Path, required=True)
    ready.add_argument('--actual-schema', type=Path, required=True)
    sub.add_parser('candidate-blocked')
    args = cli.parse_args()
    try:
        if args.action == 'check':
            print(decide(args.repository, args.installed, args.target, args.instance,
                         read_protected(args.state)))
        elif args.action == 'candidate-ready':
            capture = json.loads(s.read_limited(args.registry), object_pairs_hook=s.unique_object)
            value = ready_candidate(args.repository, args.baseline, args.database_release,
                                    args.instance, s.read_limited(args.approved_schema),
                                    s.read_limited(args.actual_schema), capture)
            sys.stdout.buffer.write(p.canonical(value))
        else:
            sys.stdout.buffer.write(p.canonical({'version': 1, 'status': 'blocked'}))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        cli.exit(1, f'DEPLOYMENT BLOCKED: {type(exc).__name__}\n')


if __name__ == '__main__':
    main()
