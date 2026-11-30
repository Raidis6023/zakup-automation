import copy
import importlib.util
import pathlib
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('state', pathlib.Path(__file__).with_name('migration-state.py'))
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)


class StateTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = pathlib.Path(temp.name)
        self.git('init', '-q')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'user.name', 'test')
        self.dir = self.repo / 'supabase/migrations'
        self.dir.mkdir(parents=True)
        self.old = self.dir / '20261101_old.sql'
        self.old.write_text('SELECT 1;')
        self.base = self.commit()
        self.new = self.dir / '20261102_new.sql'
        self.new.write_text('SELECT 2;')
        self.installed = self.commit()
        (self.dir / '20261103_next.sql').write_text('SELECT 3;')
        self.target = self.commit()
        self.capture = {
            'protected': True,
            'state': [{'singleton': True, 'format_version': 1, 'baseline_commit': self.base}],
            'rows': [],
        }
        for name, oid in s.p.snapshot(self.repo, self.installed).items():
            old = name == self.old.name
            self.capture['rows'].append(dict(s.p.describe_blob(self.repo, name, oid),
                kind='baseline' if old else 'applied', has_applied_at=not old,
                release_commit=self.base if old else self.installed))

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args],
                                       stderr=subprocess.DEVNULL).decode().strip()

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'fixture')
        return self.git('rev-parse', 'HEAD')

    def check(self, capture=None, target=None):
        return s.verify_registry(self.repo, self.base, self.installed,
                                 target or self.target, self.capture if capture is None else capture)

    def test_only_new_migration_pending(self):
        self.assertEqual([x['name'] for x in self.check()['pending']], ['20261103_next.sql'])
        self.assertEqual(self.check(target=self.installed)['pending'], [])

    def test_invalid_registry_rows(self):
        cases = [
            ('sha256', '0' * 64), ('git_blob', '0' * 40), ('kind', 'baseline'),
            ('has_applied_at', False), ('release_commit', self.base),
            ('name', self.old.name), ('release_commit', self.target),
        ]
        for key, value in cases:
            with self.subTest(key=key, value=value):
                capture = copy.deepcopy(self.capture)
                row = next(r for r in capture['rows'] if r['kind'] == 'applied')
                row[key] = value
                with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                    self.check(capture)

    def test_missing_extra_or_duplicate(self):
        for rows in [self.capture['rows'][:1], self.capture['rows'] * 2,
                     [self.capture['rows'][0]] * 2]:
            with self.subTest(rows=len(rows)), self.assertRaises(ValueError):
                self.check(dict(self.capture, rows=rows))

    def test_state_and_permissions(self):
        for override in [{'state': []}, {'protected': False}, {'protected': 1},
                         {'state': [dict(self.capture['state'][0], baseline_commit=self.installed)]},
                         {'state': [dict(self.capture['state'][0], format_version=True)]}]:
            with self.subTest(override=override), self.assertRaises(ValueError):
                self.check(dict(self.capture, **override))

    def test_modified_applied_migration_rejected(self):
        self.new.write_text('SELECT 99;')
        with self.assertRaises(ValueError):
            self.check(target=self.commit())

    def test_schema_digest(self):
        digest = b'a' * 64 + b'\n'
        s.verify_schema(digest, digest)
        for actual in [b'b' * 64 + b'\n', b'', digest + b'\n']:
            with self.assertRaises(ValueError):
                s.verify_schema(digest, actual)
        with self.assertRaises(ValueError):
            s.verify_schema(b'', b'')

    def test_duplicate_json_keys(self):
        with self.assertRaises(ValueError):
            s.unique_object([('rows', []), ('rows', [])])


if __name__ == '__main__':
    unittest.main()
