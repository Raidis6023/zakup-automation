#!/usr/bin/env python3
"""Verify trusted read-only registry and schema captures against approved Git state."""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys

spec = importlib.util.spec_from_file_location('policy', Path(__file__).with_name('migration-plan.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


def read_limited(path):
    with path.open('rb') as f:
        data = f.read(p.MAX_APPROVAL + 1)
    p.require(0 < len(data) <= p.MAX_APPROVAL, 'invalid capture size')
    return data


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        p.require(key not in result, 'duplicate JSON key')
        result[key] = value
    return result


def verify_schema(expected, actual):
    p.require(bool(re.fullmatch(rb'[0-9a-f]{64}\n', expected)), 'invalid approved schema digest')
    p.require(actual == expected, 'schema drift or invalid capture')


def verify_registry(repo, baseline, installed, target, capture):
    # installed is an independently trusted release SHA, not inferred from DB rows.
    p.plan(repo, baseline, installed)
    candidate = p.plan(repo, installed, target)
    historical = p.snapshot(repo, baseline)
    expected = p.snapshot(repo, installed)
    p.require(bool(historical), 'empty baseline')
    p.require(isinstance(capture, dict) and set(capture) == {'state', 'rows', 'protected'},
              'invalid registry capture')
    p.require(capture['protected'] is True, 'registry permissions or ownership rejected')
    states = capture['state']
    p.require(isinstance(states, list) and len(states) == 1, 'registry state missing or duplicate')
    s = states[0]
    p.require(isinstance(s, dict) and set(s) == {'singleton', 'format_version', 'baseline_commit'}
              and s['singleton'] is True and type(s['format_version']) is int
              and s['format_version'] == 1 and s['baseline_commit'] == baseline, 'baseline mismatch')
    rows = capture['rows']
    p.require(isinstance(rows, list) and len(rows) == len(expected), 'registry size mismatch')
    seen = set()
    release_trees = {}
    for row in rows:
        p.require(isinstance(row, dict) and set(row) ==
                  {'name', 'git_blob', 'sha256', 'kind', 'release_commit', 'has_applied_at'},
                  'invalid registry row')
        name = row['name']
        p.require(isinstance(name, str) and name in expected and name not in seen,
                  'unexpected or duplicate migration')
        seen.add(name)
        identity = p.describe_blob(repo, name, expected[name])
        p.require(all(row[key] == value for key, value in identity.items()), 'registry hash mismatch')
        release = row['release_commit']
        p.require(isinstance(release, str) and bool(p.SHA.fullmatch(release)), 'invalid recorded release')
        if name in historical:
            p.require(row['kind'] == 'baseline' and row['has_applied_at'] is False
                      and release == baseline, 'invalid historical state')
        else:
            p.require(row['kind'] == 'applied' and row['has_applied_at'] is True
                      and release != baseline, 'invalid applied state')
            if release not in release_trees:
                p.require_commit(repo, release)
                p.git(repo, 'merge-base', '--is-ancestor', baseline, release)
                p.git(repo, 'merge-base', '--is-ancestor', release, installed)
                release_trees[release] = p.snapshot(repo, release)
            p.require(release_trees[release].get(name) == expected[name], 'migration absent from recorded release')
    p.require(seen == set(expected), 'missing registry migration')
    return candidate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repository', type=Path)
    parser.add_argument('baseline')
    parser.add_argument('installed')
    parser.add_argument('target')
    parser.add_argument('--registry', type=Path, required=True)
    parser.add_argument('--approved-schema', type=Path, required=True)
    parser.add_argument('--actual-schema', type=Path, required=True)
    args = parser.parse_args()
    try:
        verify_schema(read_limited(args.approved_schema), read_limited(args.actual_schema))
        capture = json.loads(read_limited(args.registry), object_pairs_hook=unique_object)
        candidate = verify_registry(args.repository, args.baseline, args.installed, args.target, capture)
        sys.stdout.buffer.write(p.canonical(candidate))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.exit(1, f'MIGRATION STATE REJECTED: {type(exc).__name__}\n')


if __name__ == '__main__':
    main()
