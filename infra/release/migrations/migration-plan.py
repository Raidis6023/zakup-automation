#!/usr/bin/env python3
"""Read-only migration approval candidate. Does not connect to PostgreSQL."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys

PREFIX = 'supabase/migrations/'
NAME = re.compile(r'[0-9]{8}(?:[0-9]{6})?_[A-Za-z0-9_-]+\.sql')
SHA = re.compile(r'[0-9a-f]{40}')
MAX_SQL = 2 * 1024**2
MAX_FILES = 1000
MAX_APPROVAL = 1024**2

spec = importlib.util.spec_from_file_location('admin_files', Path(__file__).with_name('admin-files.py'))
admin_files = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin_files)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(repo, *args):
    # Operate as an unprivileged user on an administrative mirror, never on
    # a developer-writable checkout as root. No checkout, filters or hooks.
    env = {'PATH': '/usr/bin:/bin', 'HOME': '/nonexistent',
           'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
           'GIT_NO_REPLACE_OBJECTS': '1', 'LC_ALL': 'C'}
    return subprocess.check_output(
        ['git', '-C', str(repo), *args], env=env, timeout=30,
        stderr=subprocess.DEVNULL)


def snapshot(repo, commit):
    raw = git(repo, 'ls-tree', '-r', '-z', commit, '--', PREFIX)
    records = raw.split(b'\0')
    require(records.pop() == b'' and len(records) <= MAX_FILES, 'invalid tree or too many migrations')
    result = {}
    for record in records:
        meta, path = record.decode('ascii').split('\t', 1)
        mode, kind, oid = meta.split(' ')
        require(mode == '100644' and kind == 'blob' and SHA.fullmatch(oid),
                'migration must be a regular non-executable Git blob')
        require(path.startswith(PREFIX), 'unexpected path')
        name = path[len(PREFIX):]
        require(NAME.fullmatch(name) and name not in result, 'invalid or duplicate migration filename')
        result[name] = oid
    return result


def require_commit(repo, sha):
    require(bool(SHA.fullmatch(sha)), 'full commit SHA required')
    require(git(repo, 'cat-file', '-t', sha).strip() == b'commit', 'not a commit')


def describe_blob(repo, name, oid):
    size = int(git(repo, 'cat-file', '-s', oid))
    require(0 < size <= MAX_SQL, 'migration size rejected')
    data = git(repo, 'cat-file', 'blob', oid)
    require(len(data) == size and b'\0' not in data, 'invalid SQL blob')
    data.decode('utf-8')
    return {'name': name, 'git_blob': oid,
            'sha256': hashlib.sha256(data).hexdigest()}


def plan(repo, baseline, target):
    for sha in (baseline, target):
        require_commit(repo, sha)
    git(repo, 'merge-base', '--is-ancestor', baseline, target)
    old, new = snapshot(repo, baseline), snapshot(repo, target)
    require(all(new.get(name) == oid for name, oid in old.items()),
            'historical migration modified or deleted')
    pending = []
    for name in sorted(set(new) - set(old)):
        oid = new[name]
        pending.append(describe_blob(repo, name, oid))
    return {'version': 1, 'baseline': baseline, 'target': target,
            'pending': pending}


def canonical(value):
    return (json.dumps(value, sort_keys=True, indent=2, ensure_ascii=True) + '\n').encode('ascii')


def check_approval_bytes(value, data):
    require(data == canonical(value), 'approval missing or different from exact migration plan')


def check_approval(value, path):
    # The caller is responsible for a root-controlled approval file and mirror.
    # Approval is exact bytes, not a mutable branch name or developer flag.
    with path.open('rb') as f:
        data = f.read(MAX_APPROVAL + 1)
    check_approval_bytes(value, data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repository', type=Path)
    parser.add_argument('baseline')
    parser.add_argument('target')
    parser.add_argument('--approval', type=Path)
    args = parser.parse_args()
    try:
        value = plan(args.repository, args.baseline, args.target)
        if args.approval:
            check_approval(value, args.approval)
        sys.stdout.buffer.write(canonical(value))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.exit(1, f'MIGRATION PLAN REJECTED: {type(exc).__name__}\n')


if __name__ == '__main__':
    main()
