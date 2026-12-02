from datetime import datetime, timedelta, timezone
import io
import json
import importlib.util
import pathlib
import subprocess
import sys
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('backup', pathlib.Path(__file__).with_name('migration-backup.py'))
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


class BackupTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.bundle = pathlib.Path(temp.name)
        self.now = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)
        self.plan = {'version': 1, 'baseline': 'a' * 40, 'target': 'b' * 40, 'pending': [{'name': 'new'}]}
        self.schema = b'c' * 64 + b'\n'
        self.database_identity = {'system_identifier': '1234567890123456789', 'database_oid': '5',
                                  'database_name': 'postgres'}
        self.context = b.request(self.plan, self.schema, 'test-instance', self.now, '1' * 32, self.database_identity)
        for name in b.REQUIRED:
            path = self.bundle / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'fixture')
        (self.bundle / 'postgres.dump').write_bytes(b'PGDMPfixture')
        with tarfile.open(self.bundle / 'storage.tar', 'w') as archive:
            info = tarfile.TarInfo('file')
            info.size = 7
            archive.addfile(info, io.BytesIO(b'fixture'))
        (self.bundle / 'orphaned-extension-acls.sql').write_text(
            '-- generated fixture\nSET search_path = pg_catalog;\nBEGIN;\nCOMMIT;\n')
        (self.bundle / 'manifest.txt').write_bytes(b'PANDA_BACKUP_FORMAT=2\n')
        (self.bundle / 'migration-context.json').write_bytes(b.p.canonical(self.context))
        (self.bundle / 'database-identity.json').write_bytes(b.p.canonical(self.database_identity))
        self.checksums()
        self.receipt = {
            'version': 1, 'context_sha256': b.sha(b.p.canonical(self.context)),
            'snapshot_id': 'd' * 64, 'bundle_sha256': b.file_sha(self.bundle / 'SHA256SUMS'),
            'verified_at': self.context['created_at'], 'restore_verified': True,
        }

    def checksums(self):
        files = sorted(
            path for path in self.bundle.rglob('*')
            if path.is_file() and path.name != 'SHA256SUMS'
        )
        data = ''.join(
            f'{b.file_sha(path)}  ./{path.relative_to(self.bundle).as_posix()}\n'
            for path in files
        )
        (self.bundle / 'SHA256SUMS').write_text(data)

    def verify(self, **overrides):
        args = dict(plan=self.plan, schema=self.schema, instance='test-instance',
                    context=self.context, receipt=self.receipt, bundle=self.bundle, now=self.now, database_identity=self.database_identity)
        b.verify(**dict(args, **overrides))

    def test_valid(self):
        self.verify()

    def test_wrong_release_schema_instance_attempt(self):
        for args in [
            {'plan': dict(self.plan, target='e' * 40)}, {'schema': b'e' * 64 + b'\n'},
            {'instance': 'other'}, {'context': dict(self.context, attempt='2' * 32)},
            {'context': dict(self.context, version=True)},
        ]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.verify(**args)

    def test_wrong_database_identity(self):
        for key, value in [('system_identifier', '2'), ('database_oid', '6'), ('database_name', 'other')]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.verify(database_identity=dict(self.database_identity, **{key: value}))

    def test_wrong_source_identity_with_valid_checksums(self):
        (self.bundle / 'database-identity.json').write_bytes(
            b.p.canonical(dict(self.database_identity, database_oid='6')))
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_invalid_identity(self):
        for bad in [{}, dict(self.database_identity, database_oid=5),
                    dict(self.database_identity, system_identifier='0'),
                    dict(self.database_identity, database_oid='4294967296')]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                b.identity.validate(bad)

    def test_source_checker_cli(self):
        args = [sys.executable, '-I', str(pathlib.Path(b.__file__).with_name('database-identity.py')),
                str(self.bundle / 'migration-context.json'), str(self.bundle / 'database-identity.json')]
        self.assertEqual(subprocess.run(args, capture_output=True).returncode, 0)
        (self.bundle / 'database-identity.json').write_bytes(
            b.p.canonical(dict(self.database_identity, database_name='other')))
        failed = subprocess.run(args, capture_output=True)
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(failed.stdout, b'')

    def test_old_context_rejected(self):
        old = dict(self.context, version=1)
        old.pop('database_identity')
        with self.assertRaises(ValueError):
            self.verify(context=old)

    def test_expired_or_future(self):
        for now in [self.now + timedelta(hours=5), self.now - timedelta(seconds=1)]:
            with self.assertRaises(ValueError):
                self.verify(now=now)

    def test_bad_receipt(self):
        for changes in [{'restore_verified': False}, {'snapshot_id': 'abcd'},
                        {'context_sha256': '0' * 64}, {'bundle_sha256': '0' * 64},
                        {'verified_at': '2026-11-30T12:01:00Z'}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.verify(receipt=dict(self.receipt, **changes))

    def test_changed_backup(self):
        (self.bundle / 'postgres.dump').write_bytes(b'PGDMPchanged')
        with self.assertRaises(ValueError):
            self.verify()

    def test_local_legacy_format1_requires_internal_database(self):
        (self.bundle / 'orphaned-extension-acls.sql').unlink()
        manifest = self.bundle / 'manifest.txt'
        manifest.write_bytes(b'PANDA_BACKUP_FORMAT=1\nBACKUP_SCOPE=local\n')
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))
        for name, data in [('supabase-internal.dump', b'PGDMPfixture'),
                           ('supabase-internal-objects.txt', b'fixture')]:
            (self.bundle / name).write_bytes(data)
        self.checksums()
        self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_legacy_scope_validation(self):
        manifest = self.bundle / 'manifest.txt'
        for markers in (b'', b'BACKUP_SCOPE=external\n'):
            with self.subTest(valid=markers):
                manifest.write_bytes(b'PANDA_BACKUP_FORMAT=2\n' + markers)
                self.checksums()
                self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))
        for markers in (b'BACKUP_SCOPE=unknown\n', b'BACKUP_SCOPE=\n',
                        b'BACKUP_SCOPE=external\nBACKUP_SCOPE=external\n', b'BACKUP_SCOPE=disposable-ci\n',
                        b'BACKUP_SCOPE=local\nBACKUP_SCOPE=external\n'):
            with self.subTest(invalid=markers), self.assertRaises(ValueError):
                manifest.write_bytes(b'PANDA_BACKUP_FORMAT=2\n' + markers)
                self.checksums()
                self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_format2_requires_orphaned_acl_sidecar(self):
        (self.bundle / 'orphaned-extension-acls.sql').unlink()
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_format2_rejects_malformed_orphaned_acl_sidecar(self):
        (self.bundle / 'orphaned-extension-acls.sql').write_text('BEGIN;\n')
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_legacy_format1_without_acl_sidecar(self):
        (self.bundle / 'orphaned-extension-acls.sql').unlink()
        (self.bundle / 'manifest.txt').write_bytes(b'PANDA_BACKUP_FORMAT=1\n')
        self.checksums()
        self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def make_format3_bundle(self):
        for name, data in [
            ('supabase-internal.dump', b'PGDMPsynthetic-internal-dump'),
            ('supabase-internal-objects.txt', b'Internal TOC'),
            ('supabase-internal-orphaned-extension-acls.sql', b'BEGIN;\nCOMMIT;\n'),
        ]:
            (self.bundle / name).write_bytes(data)

        def make_tar(path, entries):
            with tarfile.open(path, 'w') as archive:
                for name, data in entries.items():
                    info = tarfile.TarInfo(name)
                    info.size = len(data)
                    archive.addfile(info, io.BytesIO(data))

        certs = {
            './caddy/pki/authorities/local/root.key': b'root-private-key',
            './caddy/pki/authorities/local/root.crt': b'root-certificate',
            './caddy/pki/authorities/local/intermediate.key': b'intermediate-private-key',
            './caddy/pki/authorities/local/intermediate.crt': b'intermediate-certificate',
        }
        make_tar(self.bundle / 'caddy-certs.tar', certs)
        make_tar(self.bundle / 'caddy-config.tar', {
            './caddy/autosave.json': b'{"apps":{}}',
        })
        make_tar(self.bundle / 'caddy-image.tar', {
            'manifest.json': b'[{"Config":"config.json","RepoTags":["caddy:2.10-alpine"],"Layers":["layer.tar"]}]',
            'config.json': json.dumps({'architecture': 'amd64', 'rootfs': {'type': 'layers',
                'diff_ids': ['sha256:' + b.sha(b'synthetic layer')]}}).encode(),
            'layer.tar': b'synthetic layer',
        })
        (self.bundle / 'caddy-image.txt').write_text(
            'CADDY_CONTAINER_ID=' + '1' * 64 + '\n'
            'CADDY_IMAGE_REF=caddy:2.10-alpine\n'
            'CADDY_IMAGE_ID=sha256:' + '2' * 64 + '\n'
            'CADDY_REPO_DIGEST=caddy@sha256:' + '3' * 64 + '\n'
            'PANDA_LAN_IP=10.24.13.231\n'
        )
        (self.bundle / 'host-config/Caddyfile').write_text('tls internal\n')
        (self.bundle / 'host-config/compose.lan.yaml').write_text(
            'volumes:\n  panda_lan_certs:\n  panda_lan_config:\n'
        )
        (self.bundle / 'manifest.txt').write_bytes(
            b'PANDA_BACKUP_FORMAT=3\nBACKUP_SCOPE=local\n'
        )
        self.checksums()
        self.receipt = dict(
            self.receipt,
            bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS'),
        )

    def test_format3_local_bundle_valid(self):
        self.make_format3_bundle()
        self.verify()

    def test_format3_optional_state_reference(self):
        self.make_format3_bundle()
        manifest = self.bundle / 'manifest.txt'
        manifest.write_text(manifest.read_text() + 'POSTGRES_STATE_FORMAT=1\n')

        def check():
            self.checksums()
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

        with self.assertRaises(ValueError):
            check()
        ref = {'version': 1, 'query_sha256': 'a' * 64, 'image_id': 'sha256:' + 'b' * 64,
               'databases': {db: {'sha256': 'c' * 64, 'records': 10}
                             for db in ('postgres', '_supabase')}}
        path = self.bundle / 'postgres-state-reference.json'
        path.write_text(json.dumps(ref))
        check()
        ref['databases'].pop('_supabase')
        path.write_text(json.dumps(ref))
        with self.assertRaises(ValueError):
            check()
        manifest.write_text('PANDA_BACKUP_FORMAT=3\nBACKUP_SCOPE=local\n')
        with self.assertRaises(ValueError):
            check()

    def test_format3_requires_all_caddy_components(self):
        self.make_format3_bundle()
        (self.bundle / 'caddy-image.tar').unlink()
        self.checksums()
        self.receipt = dict(
            self.receipt,
            bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS'),
        )
        with self.assertRaises(ValueError):
            self.verify()

    def test_format3_rejects_non_local_scope(self):
        self.make_format3_bundle()
        (self.bundle / 'manifest.txt').write_bytes(
            b'PANDA_BACKUP_FORMAT=3\nBACKUP_SCOPE=external\n'
        )
        self.checksums()
        self.receipt = dict(
            self.receipt,
            bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS'),
        )
        with self.assertRaises(ValueError):
            self.verify()

    def test_format3_rejects_duplicate_scope(self):
        self.make_format3_bundle()
        manifest = self.bundle / 'manifest.txt'
        manifest.write_bytes(manifest.read_bytes() + b'BACKUP_SCOPE=local\n')
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_format3_rejects_invalid_image_metadata(self):
        self.make_format3_bundle()
        metadata = self.bundle / 'caddy-image.txt'
        metadata.write_text(metadata.read_text().replace(
            'CADDY_REPO_DIGEST=caddy@sha256:', 'CADDY_REPO_DIGEST=invalid:'
        ))
        self.checksums()
        self.receipt = dict(
            self.receipt,
            bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS'),
        )
        with self.assertRaises(ValueError):
            self.verify()

    def test_format3_rejects_missing_image_layer(self):
        self.make_format3_bundle()
        with tarfile.open(self.bundle / 'caddy-image.tar', 'w') as archive:
            for name, data in {
                'manifest.json': b'[{"Config":"config.json","RepoTags":["caddy:2.10-alpine"],"Layers":["missing"]}]',
                'config.json': json.dumps({'rootfs': {'type': 'layers',
                    'diff_ids': ['sha256:' + b.sha(b'missing')]}}).encode(),
            }.items():
                info = tarfile.TarInfo(name)
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_format3_rejects_layer_diff_id_mismatch(self):
        self.make_format3_bundle()
        path = self.bundle / 'caddy-image.tar'
        with tarfile.open(path, 'r:') as archive:
            entries = {name: archive.extractfile(name).read()
                       for name in ('manifest.json', 'config.json', 'layer.tar')}
        entries['layer.tar'] = b'changed layer'
        with tarfile.open(path, 'w') as archive:
            for name, data in entries.items():
                info = tarfile.TarInfo(name)
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_format3_rejects_non_private_lan_address(self):
        self.make_format3_bundle()
        path = self.bundle / 'caddy-image.txt'
        path.write_text(path.read_text().replace('10.24.13.231', '8.8.8.8'))
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_format3_rejects_unsafe_tar_paths(self):
        self.make_format3_bundle()
        with tarfile.open(self.bundle / 'caddy-certs.tar', 'w') as archive:
            for name in [
                './caddy/pki/authorities/local/root.key',
                './caddy/pki/authorities/local/root.crt',
                './caddy/pki/authorities/local/intermediate.key',
                './caddy/pki/authorities/local/intermediate.crt',
                '../outside',
            ]:
                info = tarfile.TarInfo(name)
                data = b'fixture'
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        self.checksums()
        self.receipt = dict(
            self.receipt,
            bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS'),
        )
        with self.assertRaises(ValueError):
            self.verify()

    def test_format3_rejects_duplicate_normalized_tar_paths(self):
        self.make_format3_bundle()
        with tarfile.open(self.bundle / 'caddy-certs.tar', 'w') as archive:
            for name in [
                './caddy/pki/authorities/local/root.key',
                'caddy/pki/authorities/local/root.key',
                'caddy/pki/authorities/local/root.crt',
                'caddy/pki/authorities/local/intermediate.key',
                'caddy/pki/authorities/local/intermediate.crt',
            ]:
                info = tarfile.TarInfo(name)
                data = b'fixture'
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        self.checksums()
        self.receipt = dict(
            self.receipt,
            bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS'),
        )
        with self.assertRaises(ValueError):
            self.verify()

    def test_storage_rejects_malformed_and_unsafe_tar_with_valid_checksums(self):
        def check():
            self.checksums()
            with self.assertRaises(ValueError):
                self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

        path = self.bundle / 'storage.tar'
        path.write_bytes(b'not a tar')
        check()
        for name, kind in (('../outside', tarfile.REGTYPE), ('link', tarfile.SYMTYPE),
                           ('link', tarfile.LNKTYPE), ('fifo', tarfile.FIFOTYPE)):
            with self.subTest(name=name, kind=kind):
                with tarfile.open(path, 'w') as archive:
                    info = tarfile.TarInfo(name)
                    info.type = kind
                    info.linkname = 'file'
                    archive.addfile(info)
                check()

    def test_format3_rejects_empty_required_caddy_file(self):
        self.make_format3_bundle()
        with tarfile.open(self.bundle / 'caddy-config.tar', 'w') as archive:
            archive.addfile(tarfile.TarInfo('caddy/autosave.json'))
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_missing_component(self):
        (self.bundle / 'storage.tar').unlink()
        with self.assertRaises(ValueError):
            self.verify()

    def test_unchecked_extra_file(self):
        (self.bundle / 'extra').write_text('not checksummed')
        with self.assertRaises(ValueError):
            self.verify()

    def test_traversal_and_duplicate(self):
        manifest = self.bundle / 'SHA256SUMS'
        original = manifest.read_bytes()
        for addition in [b'0' * 64 + b'  ./../outside\n', original.splitlines()[0] + b'\n']:
            manifest.write_bytes(original + addition)
            with self.assertRaises(ValueError):
                self.verify()

    def test_symlink(self):
        (self.bundle / 'link').symlink_to(self.bundle / 'postgres.dump')
        with self.assertRaises(ValueError):
            self.verify()

    def test_hardlinked_component(self):
        (self.bundle / 'linked').hardlink_to(self.bundle / 'postgres.dump')
        self.checksums()
        with self.assertRaises(ValueError):
            self.verify(receipt=dict(self.receipt, bundle_sha256=b.file_sha(self.bundle / 'SHA256SUMS')))

    def test_empty_plan(self):
        with self.assertRaises(ValueError):
            b.request(dict(self.plan, pending=[]), self.schema, 'test-instance', self.now, '1' * 32, self.database_identity)


if __name__ == '__main__':
    unittest.main()
