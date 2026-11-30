from datetime import datetime, timedelta, timezone
import importlib.util
import pathlib
import subprocess
import sys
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

    def test_empty_plan(self):
        with self.assertRaises(ValueError):
            b.request(dict(self.plan, pending=[]), self.schema, 'test-instance', self.now, '1' * 32, self.database_identity)


if __name__ == '__main__':
    unittest.main()
