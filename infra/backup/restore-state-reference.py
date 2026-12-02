"""Versioned catalogue/selected-data fingerprint for trusted local backups."""
import hashlib
import json
from pathlib import Path
import re
import sys

NAME = 'postgres-state-reference.json'
MARKER = 'POSTGRES_STATE_FORMAT'
DATABASES = ('postgres', '_supabase')
TABLES = {'auth.users', 'storage.buckets', 'storage.objects', 'vault.secrets'}
HEX = re.compile(r'[0-9a-f]{64}')
IMAGE = re.compile(r'sha256:[0-9a-f]{64}')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate JSON key')
        result[key] = value
    return result


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_reference(path):
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= 8192,
            'invalid reference file')
    ref = json.loads(path.read_bytes(), object_pairs_hook=unique)
    require(isinstance(ref, dict) and set(ref) == {'version', 'query_sha256', 'image_id', 'databases'},
            'invalid reference fields')
    require(type(ref['version']) is int and ref['version'] == 1, 'unknown reference version')
    require(isinstance(ref['query_sha256'], str) and HEX.fullmatch(ref['query_sha256']), 'invalid query hash')
    require(isinstance(ref['image_id'], str) and IMAGE.fullmatch(ref['image_id']), 'invalid image ID')
    dbs = ref['databases']
    require(isinstance(dbs, dict) and set(dbs) == set(DATABASES), 'invalid database inventory')
    for state in dbs.values():
        require(isinstance(state, dict) and set(state) == {'sha256', 'records'}, 'invalid database state')
        require(isinstance(state['sha256'], str) and HEX.fullmatch(state['sha256']), 'invalid report hash')
        require(type(state['records']) is int and state['records'] > 0, 'invalid report count')
    return ref


def verify_bundle_reference(bundle):
    """Legacy bundles have neither a marker nor the reference file."""
    lines = (bundle / 'manifest.txt').read_text().splitlines()
    markers = [line for line in lines if line.startswith(MARKER + '=')]
    path = bundle / NAME
    if not markers:
        require(not path.exists() and not path.is_symlink(), 'unmarked state reference')
        return None
    require(markers == [MARKER + '=1'], 'unknown or duplicate state marker')
    require([line for line in lines if line.startswith('PANDA_BACKUP_FORMAT=')] == ['PANDA_BACKUP_FORMAT=3']
            and [line for line in lines if line.startswith('BACKUP_SCOPE=')] == ['BACKUP_SCOPE=local'],
            'state reference requires local format 3')
    ref = read_reference(path)
    entries = [line for line in (bundle / 'SHA256SUMS').read_text().splitlines()
               if line.endswith(' ./' + NAME)]
    require(entries == [digest(path) + '  ./' + NAME], 'missing or incorrect reference checksum')
    return ref


def report_state(path, db):
    """Hash the exact sorted JSONL stream; reject incomplete/duplicate markers."""
    seen = set()
    tables = set()
    counts = {}
    hasher = hashlib.sha256()
    previous = None
    records = 0
    with path.open('rb') as stream:
        for line in stream:
            require(line.endswith(b'\n') and (previous is None or previous <= line), 'unsorted or truncated report')
            previous = line
            row = json.loads(line)
            require(isinstance(row, list) and row and isinstance(row[0], str), 'invalid report row')
            kind = row[0]
            counts[kind] = counts.get(kind, 0) + 1
            if kind in ('format', 'complete'):
                require(row == [kind, 1, db] and kind not in seen, 'invalid report marker')
                seen.add(kind)
            elif kind == 'data':
                require(db == 'postgres' and len(row) == 4 and isinstance(row[1], str)
                        and row[1] in TABLES and row[1] not in tables
                        and type(row[2]) is int and row[2] >= 0
                        and isinstance(row[3], str) and HEX.fullmatch(row[3]), 'invalid data row')
                tables.add(row[1])
            elif kind == 'vault_decryption':
                require(db == 'postgres' and row == [kind, 'complete'] and kind not in seen,
                        'invalid Vault marker')
                seen.add(kind)
            elif kind in ('database', 'database_properties'):
                require(len(row) >= 2 and row[1] == db and kind not in seen, 'invalid database row')
                seen.add(kind)
            elif kind not in {'schema', 'relation', 'function', 'type', 'column', 'default_acl',
                              'role', 'membership', 'setting', 'extension', 'rls', 'policy'}:
                raise ValueError('unknown report row')
            hasher.update(line)
            records += 1
    require({'format', 'complete', 'database', 'database_properties'} <= seen, 'incomplete report')
    require(all(counts.get(kind, 0) > 0 for kind in ('schema', 'relation', 'function', 'type', 'role', 'extension', 'rls')),
            'missing catalogue records')
    require((tables == TABLES and 'vault_decryption' in seen) if db == 'postgres'
            else not tables and 'vault_decryption' not in seen, 'missing or unexpected selected data')
    return {'sha256': hasher.hexdigest(), 'records': records}


def make_reference(query, image, report_dir):
    require(IMAGE.fullmatch(image), 'invalid image ID')
    return {'version': 1, 'query_sha256': digest(query), 'image_id': image,
            'databases': {db: report_state(report_dir / (db + '.state'), db) for db in DATABASES}}


def compare_reference(ref, query, image, report_dir):
    actual = make_reference(query, image, report_dir)
    require(ref['query_sha256'] == actual['query_sha256'], 'report query differs')
    require(ref['image_id'] == image, 'PostgreSQL image differs')
    for db in DATABASES:
        require(ref['databases'][db] == actual['databases'][db], 'archived database state differs: ' + db)


def main(args):
    if len(args) == 2 and args[0] == 'verify-bundle':
        verify_bundle_reference(Path(args[1]))
    elif len(args) == 4 and args[0] == 'create':
        print(json.dumps(make_reference(Path(args[1]), args[2], Path(args[3])), sort_keys=True))
    elif len(args) == 3 and args[0] == 'image':
        ref = verify_bundle_reference(Path(args[1]))
        require(ref is not None, 'snapshot has no archived reference')
        require(ref['query_sha256'] == digest(Path(args[2])), 'report query differs')
        print(ref['image_id'])
    elif len(args) == 5 and args[0] == 'compare':
        ref = verify_bundle_reference(Path(args[1]))
        require(ref is not None, 'snapshot has no archived reference')
        compare_reference(ref, Path(args[2]), args[3], Path(args[4]))
        print('PASS: archived catalogue and selected data fingerprints match')
    else:
        raise ValueError('invalid command')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (ValueError, OSError, TypeError) as exc:
        sys.exit(f'STATE REFERENCE REJECTED: {type(exc).__name__}')
