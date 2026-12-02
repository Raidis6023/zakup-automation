#!/usr/bin/env python3
"""Bind a quiesced backup and an administrative restore attestation to a migration."""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import ipaddress
import json
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tarfile
import uuid

spec = importlib.util.spec_from_file_location('state', Path(__file__).with_name('migration-state.py'))
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)
p = s.p
HEX = re.compile(r'[0-9a-f]{64}')
INSTANCE = re.compile(r'[A-Za-z0-9_-]{1,64}')
MAX_AGE = timedelta(hours=4)
identity_spec = importlib.util.spec_from_file_location('identity', Path(__file__).with_name('database-identity.py'))
identity = importlib.util.module_from_spec(identity_spec)
identity_spec.loader.exec_module(identity)
REQUIRED = {
    'postgres.dump', 'postgres-globals.sql', 'postgres-objects.txt', 'storage.tar',
    'host-config/supabase.env', 'host-config/panda.env', 'db-config/pgsodium_root.key',
    'panda-secrets/supabase-secret-key', 'panda-secrets/cron-secret', 'manifest.txt',
    'migration-context.json', 'database-identity.json',
}
FORMAT3_REQUIRED = {
    'caddy-certs.tar', 'caddy-config.tar', 'caddy-image.tar', 'caddy-image.txt',
    'host-config/Caddyfile', 'host-config/compose.lan.yaml',
}
ACL_SIDECAR = 'orphaned-extension-acls.sql'
INTERNAL_ACL_SIDECAR = 'supabase-internal-orphaned-extension-acls.sql'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def file_sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def utc(value):
    p.require(isinstance(value, str) and bool(re.fullmatch(
        r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', value)), 'invalid UTC timestamp')
    return datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)


def load(path):
    return json.loads(p.admin_files.read(path), object_pairs_hook=s.unique_object)


def request(plan, schema, instance, now, attempt, database_identity):
    p.require(bool(plan['pending']), 'no migration backup required for empty plan')
    s.verify_schema(schema, schema)
    p.require(bool(INSTANCE.fullmatch(instance)), 'invalid instance identifier')
    p.require(isinstance(attempt, str) and bool(re.fullmatch(r'[0-9a-f]{32}', attempt)), 'invalid attempt')
    return {'version': 2, 'instance': instance, 'attempt': attempt,
            'database_identity': identity.validate(database_identity),
            'created_at': now.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'installed': plan['baseline'], 'target': plan['target'],
            'plan_sha256': sha(p.canonical(plan)), 'schema_sha256': schema.decode().strip()}


def verify_tar(path, required, manifest_member=None, manifest_fragment=None):
    try:
        with tarfile.open(path, 'r:*') as archive:
            members = {}
            for member in archive.getmembers():
                name = PurePosixPath(member.name)
                p.require(not name.is_absolute() and '..' not in name.parts,
                          'unsafe Caddy archive path')
                p.require(member.isfile() or member.isdir(),
                          'unsupported Caddy archive member type')
                normalized = name.as_posix()
                p.require(normalized not in members, 'duplicate normalized Caddy archive path')
                p.require(normalized not in {'', '.'} or member.isdir(),
                          'invalid Caddy archive file path')
                members[normalized] = member
            p.require(required <= members.keys(), 'incomplete Caddy archive')
            if manifest_member is not None:
                member = members[manifest_member]
                p.require(member.isfile(), 'Caddy image manifest is not a regular file')
                stream = archive.extractfile(member)
                p.require(stream is not None, 'Caddy image manifest cannot be read')
                data = stream.read(1024 * 1024 + 1)
                p.require(len(data) <= 1024 * 1024, 'Caddy image manifest is too large')
                p.require(manifest_fragment in data, 'Caddy image archive has an unexpected tag')
    except (tarfile.TarError, OSError, EOFError) as exc:
        raise ValueError('invalid Caddy archive') from exc


def verify_format3_bundle(paths):
    metadata = s.read_limited(paths['caddy-image.txt']).decode('utf-8')
    fields = {}
    for line in metadata.splitlines():
        key, separator, value = line.partition('=')
        p.require(bool(separator) and key not in fields, 'invalid Caddy image metadata')
        fields[key] = value
    expected = {
        'CADDY_CONTAINER_ID', 'CADDY_IMAGE_REF', 'CADDY_IMAGE_ID',
        'CADDY_REPO_DIGEST', 'PANDA_LAN_IP',
    }
    p.require(set(fields) == expected, 'incomplete Caddy image metadata')
    p.require(bool(re.fullmatch(r'[0-9a-f]{64}', fields['CADDY_CONTAINER_ID'])),
              'invalid Caddy container identity')
    p.require(fields['CADDY_IMAGE_REF'] == 'caddy:2.10-alpine',
              'unexpected Caddy image reference')
    p.require(bool(re.fullmatch(r'sha256:[0-9a-f]{64}', fields['CADDY_IMAGE_ID'])),
              'invalid Caddy image identity')
    p.require(bool(re.fullmatch(r'caddy@sha256:[0-9a-f]{64}', fields['CADDY_REPO_DIGEST'])),
              'invalid Caddy repository digest')
    try:
        ipaddress.IPv4Address(fields['PANDA_LAN_IP'])
    except ipaddress.AddressValueError as exc:
        raise ValueError('invalid Caddy LAN address') from exc

    caddyfile = s.read_limited(paths['host-config/Caddyfile'])
    compose = s.read_limited(paths['host-config/compose.lan.yaml'])
    p.require(b'tls internal' in caddyfile, 'Caddyfile does not enable the internal TLS CA')
    p.require(b'panda_lan_certs' in compose and b'panda_lan_config' in compose,
              'LAN Compose configuration does not retain both Caddy volumes')

    verify_tar(paths['caddy-certs.tar'], {
        'caddy/pki/authorities/local/root.key',
        'caddy/pki/authorities/local/root.crt',
        'caddy/pki/authorities/local/intermediate.key',
        'caddy/pki/authorities/local/intermediate.crt',
    })
    verify_tar(paths['caddy-config.tar'], {'caddy/autosave.json'})
    verify_tar(paths['caddy-image.tar'], {'manifest.json'},
               manifest_member='manifest.json', manifest_fragment=b'"caddy:2.10-alpine"')


def verify_bundle(bundle, context):
    # The bundle must be restored into a private, trusted directory, with no
    # concurrent modifications. Never follow symlinks or manifest-supplied paths.
    p.require(bundle.is_absolute() and bundle.is_dir() and not bundle.is_symlink(),
              'invalid extracted bundle')
    paths = {}
    for entry in bundle.rglob('*'):
        info = entry.lstat()
        mode = info.st_mode
        p.require(stat.S_ISDIR(mode) or (stat.S_ISREG(mode) and info.st_nlink == 1),
                  'non-regular or hard-linked bundle entry')
        if stat.S_ISREG(mode):
            paths[entry.relative_to(bundle).as_posix()] = entry
    p.require(REQUIRED | {'SHA256SUMS'} <= paths.keys(), 'incomplete backup bundle')
    checksums = s.read_limited(paths.pop('SHA256SUMS'))
    entries = {}
    for line in checksums.decode('utf-8').splitlines():
        match = re.fullmatch(r'([0-9a-f]{64}) [ *]\./(.+)', line)
        p.require(match is not None, 'invalid checksum entry')
        digest, name = match.groups()
        p.require(name in paths and name not in entries, 'unknown or duplicate checksum path')
        entries[name] = digest
    p.require(set(entries) == set(paths), 'unchecked backup components')
    for name, path in paths.items():
        p.require(file_sha(path) == entries[name], 'backup checksum mismatch')
    p.require(all(paths[name].stat().st_size > 0 for name in REQUIRED), 'empty backup component')
    p.require(s.read_limited(paths['migration-context.json']) == p.canonical(context),
              'backup belongs to another migration attempt')
    identity.verify(context['database_identity'], identity.read(paths['database-identity.json']))
    manifest = s.read_limited(paths['manifest.txt']).splitlines()
    formats = [line.partition(b'=')[2] for line in manifest
               if line.startswith(b'PANDA_BACKUP_FORMAT=')]
    p.require(len(formats) == 1 and formats[0] in {b'1', b'2', b'3'}, 'unknown backup format')
    format_version = formats[0]
    scopes = [line.partition(b'=')[2] for line in manifest
              if line.startswith(b'BACKUP_SCOPE=')]
    p.require(len(scopes) <= 1, 'duplicate backup scope')
    p.require(not scopes or scopes[0] in {b'local', b'external'}, 'unknown backup scope')
    if format_version == b'3':
        p.require(scopes == [b'local'], 'format 3 is reserved for local backups')
    if format_version in {b'2', b'3'}:
        p.require(ACL_SIDECAR in paths and paths[ACL_SIDECAR].stat().st_size > 0,
                  'missing orphaned extension ACL sidecar')
        acl_text = s.read_limited(paths[ACL_SIDECAR]).decode('utf-8')
        p.require('BEGIN;' in acl_text.splitlines() and 'COMMIT;' in acl_text.splitlines(),
                  'invalid orphaned extension ACL sidecar')
    if scopes == [b'local']:
        internal = {'supabase-internal.dump', 'supabase-internal-objects.txt'}
        if format_version in {b'2', b'3'}:
            internal.add(INTERNAL_ACL_SIDECAR)
        p.require(internal <= paths.keys() and all(paths[n].stat().st_size > 0 for n in internal),
                  'incomplete internal database backup')
        if format_version in {b'2', b'3'}:
            internal_acl_text = s.read_limited(paths[INTERNAL_ACL_SIDECAR]).decode('utf-8')
            p.require('BEGIN;' in internal_acl_text.splitlines()
                      and 'COMMIT;' in internal_acl_text.splitlines(),
                      'invalid internal orphaned extension ACL sidecar')
        with paths['supabase-internal.dump'].open('rb') as f:
            p.require(f.read(5) == b'PGDMP', 'invalid internal database archive')
    if format_version == b'3':
        p.require(FORMAT3_REQUIRED <= paths.keys(), 'incomplete format-3 Caddy backup')
        verify_format3_bundle(paths)
    if 'postgres-state-reference.json' in paths or any(
            line.startswith(b'POSTGRES_STATE_FORMAT=') for line in manifest):
        ref_spec = importlib.util.spec_from_file_location(
            'restore_state_reference', Path(__file__).resolve().parents[2] / 'backup/restore-state-reference.py')
        reference = importlib.util.module_from_spec(ref_spec)
        ref_spec.loader.exec_module(reference)
        reference.verify_bundle_reference(bundle)
    with paths['postgres.dump'].open('rb') as f:
        p.require(f.read(5) == b'PGDMP', 'invalid database archive')
    return sha(checksums)


def verify(plan, schema, instance, context, receipt, bundle, now, database_identity):
    p.require(isinstance(context, dict) and 'created_at' in context and 'attempt' in context,
              'invalid backup context')
    created = utc(context['created_at'])
    p.require(p.canonical(context) == p.canonical(request(plan, schema, instance, created, context['attempt'], database_identity)),
              'migration backup context mismatch')
    p.require(created <= now <= created + MAX_AGE, 'backup attempt expired or in future')
    p.require(isinstance(receipt, dict) and set(receipt) == {
        'version', 'context_sha256', 'snapshot_id', 'bundle_sha256', 'verified_at', 'restore_verified'},
        'invalid restore attestation')
    p.require(type(receipt['version']) is int and receipt['version'] == 1
              and receipt['restore_verified'] is True, 'restore not confirmed')
    p.require(isinstance(receipt['snapshot_id'], str) and bool(HEX.fullmatch(receipt['snapshot_id'])),
              'full Restic snapshot ID required')
    verified = utc(receipt['verified_at'])
    p.require(created <= verified <= now, 'invalid verification time')
    p.require(receipt['context_sha256'] == sha(p.canonical(context)), 'restore context mismatch')
    p.require(receipt['bundle_sha256'] == verify_bundle(bundle, context), 'restored bundle mismatch')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['request', 'verify'])
    parser.add_argument('repository', type=Path)
    parser.add_argument('installed')
    parser.add_argument('target')
    parser.add_argument('--approval', type=Path, required=True)
    parser.add_argument('--schema', type=Path, required=True)
    parser.add_argument('--instance', required=True)
    parser.add_argument('--identity', type=Path, required=True)
    parser.add_argument('--context', type=Path)
    parser.add_argument('--receipt', type=Path)
    parser.add_argument('--bundle', type=Path)
    args = parser.parse_args()
    try:
        plan = p.plan(args.repository, args.installed, args.target)
        p.check_approval_bytes(plan, p.admin_files.read(args.approval))
        schema = p.admin_files.read(args.schema)
        database_identity = identity.validate(load(args.identity))
        now = datetime.now(timezone.utc)
        if args.action == 'request':
            p.require(not any((args.context, args.receipt, args.bundle)), 'unexpected verification arguments')
            sys.stdout.buffer.write(p.canonical(request(plan, schema, args.instance, now, uuid.uuid4().hex, database_identity)))
        else:
            p.require(all((args.context, args.receipt, args.bundle)), 'missing verification arguments')
            p.admin_files.private_directory(args.bundle)
            context = load(args.context)
            verify(plan, schema, args.instance, context, load(args.receipt), args.bundle, now, database_identity)
            p.require(datetime.now(timezone.utc) <= utc(context['created_at']) + MAX_AGE,
                      'backup attempt expired during verification')
            print('PASS: migration backup context, bundle and administrative restore attestation verified')
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.exit(1, f'MIGRATION BACKUP REJECTED: {type(exc).__name__}\n')


if __name__ == '__main__':
    main()
