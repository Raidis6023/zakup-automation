import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('reference', Path(__file__).with_name('restore-state-reference.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.query = self.root / 'query.sql'
        self.query.write_text('fixture')
        self.image = 'sha256:' + 'a' * 64
        self.manifest = self.root / 'manifest.txt'
        self.manifest.write_text('PANDA_BACKUP_FORMAT=3\nBACKUP_SCOPE=local\n')
        self.path = self.root / r.NAME
        for db in r.DATABASES:
            rows = [[kind, 'fixture'] for kind in ('schema', 'relation', 'function', 'type', 'role', 'extension', 'rls')]
            rows += [['format', 1, db], ['complete', 1, db], ['database', db], ['database_properties', db]]
            if db == 'postgres':
                rows += [['data', name, 0, 'a' * 64] for name in sorted(r.TABLES)]
                rows.append(['vault_decryption', 'complete'])
            (self.root / (db + '.state')).write_text(''.join(sorted(json.dumps(row) + '\n' for row in rows)))

    def write_ref(self, ref):
        self.path.write_text(json.dumps(ref))
        self.checksum()

    def checksum(self):
        (self.root / 'SHA256SUMS').write_text(hashlib.sha256(self.path.read_bytes()).hexdigest() + '  ./' + r.NAME + '\n')

    def marked(self):
        self.manifest.write_text(self.manifest.read_text() + 'POSTGRES_STATE_FORMAT=1\n')
        ref = r.make_reference(self.query, self.image, self.root)
        self.write_ref(ref)
        return ref

    def test_legacy_and_unmarked(self):
        self.assertIsNone(r.verify_bundle_reference(self.root))
        self.write_ref(r.make_reference(self.query, self.image, self.root))
        with self.assertRaises(ValueError):
            r.verify_bundle_reference(self.root)

    def test_valid_and_drift(self):
        ref = self.marked()
        self.assertEqual(r.verify_bundle_reference(self.root), ref)
        r.compare_reference(ref, self.query, self.image, self.root)
        for image in ('sha256:' + 'b' * 64,):
            with self.assertRaises(ValueError):
                r.compare_reference(ref, self.query, image, self.root)
        self.query.write_text('new query')
        with self.assertRaises(ValueError):
            r.compare_reference(ref, self.query, self.image, self.root)
        self.query.write_text('fixture')
        path = self.root / 'postgres.state'
        path.write_text(path.read_text().replace('"fixture"', '"changed"'))
        with self.assertRaises(ValueError):
            r.compare_reference(ref, self.query, self.image, self.root)

    def test_missing_duplicate_and_bad_markers(self):
        ref = self.marked()
        manifest = self.manifest.read_text()
        self.path.unlink()
        with self.assertRaises(ValueError):
            r.verify_bundle_reference(self.root)
        self.write_ref(ref)
        for bad in (manifest + 'POSTGRES_STATE_FORMAT=1\n', manifest.replace('FORMAT=1', 'FORMAT=9'),
                    manifest.replace('BACKUP_SCOPE=local', 'BACKUP_SCOPE=external')):
            self.manifest.write_text(bad)
            with self.assertRaises(ValueError):
                r.verify_bundle_reference(self.root)
        self.manifest.write_text(manifest)
        (self.root / 'SHA256SUMS').write_text('')
        with self.assertRaises(ValueError):
            r.verify_bundle_reference(self.root)

    def test_incomplete_reports(self):
        path = self.root / 'postgres.state'
        original = path.read_text().splitlines(keepends=True)
        for rows in ([line for line in original if '"complete", 1' not in line], original + [original[0]],
                     [line for line in original if 'storage.buckets' not in line],
                     [line for line in original if 'vault_decryption' not in line],
                     [line for line in original if '"schema"' not in line], list(reversed(original))):
            path.write_text(''.join(rows))
            with self.assertRaises(ValueError):
                r.make_reference(self.query, self.image, self.root)

    def test_reference_schema(self):
        ref = self.marked()
        for bad in (dict(ref, version=True), dict(ref, query_sha256='wrong'), dict(ref, databases={}),
                    dict(ref, databases=dict(ref['databases'], postgres={'sha256': 'a' * 64, 'records': True}))):
            self.write_ref(bad)
            with self.assertRaises(ValueError):
                r.verify_bundle_reference(self.root)
        self.path.write_text('{"version":1,"version":1}')
        self.checksum()
        with self.assertRaises(ValueError):
            r.verify_bundle_reference(self.root)


if __name__ == '__main__':
    unittest.main()
