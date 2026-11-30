import hashlib
import importlib.util
import pathlib
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('baseline', pathlib.Path(__file__).with_name('migration-baseline.py'))
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


class BaselineTests(unittest.TestCase):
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
        self.old.write_bytes(b'SELECT 123456789;\n')
        self.base = self.commit()

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args],
                                       stderr=subprocess.DEVNULL).decode().strip()

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'fixture')
        return self.git('rev-parse', 'HEAD')

    def test_exact_hash_and_no_historical_execution(self):
        value = b.manifest(self.repo, self.base)
        self.assertEqual(value['kind'], 'imported-baseline')
        self.assertEqual(value['migrations'][0]['sha256'], hashlib.sha256(self.old.read_bytes()).hexdigest())
        self.assertEqual(value['migrations'][0]['git_blob'], self.git('rev-parse', 'HEAD:supabase/migrations/20261101_old.sql'))
        sql = b.initialization_sql(value)
        self.assertNotIn('SELECT 123456789', sql)
        self.assertIn("'baseline', '" + self.base + "', NULL)", sql)
        self.assertIn('CREATE SCHEMA panda_migrations AUTHORIZATION postgres;', sql)
        self.assertNotIn('IF NOT EXISTS', sql)
        self.assertNotIn('ON CONFLICT', sql)
        self.assertTrue(sql.endswith('COMMIT;\n'))

    def test_immutable_commit_not_worktree(self):
        original = b.manifest(self.repo, self.base)
        self.old.write_text('SELECT 2;')
        self.assertEqual(b.manifest(self.repo, self.base), original)

    def test_approval_rejected_for_different_baseline(self):
        approved = self.repo / 'approved.json'
        approved.write_bytes(b.policy.canonical(b.manifest(self.repo, self.base)))
        self.old.write_text('SELECT 2;')
        target = self.commit()
        with self.assertRaises(ValueError):
            b.policy.check_approval(b.manifest(self.repo, target), approved)

    def test_empty_baseline_rejected(self):
        self.old.unlink()
        with self.assertRaises(ValueError):
            b.manifest(self.repo, self.commit())

    def test_invalid_ref_rejected(self):
        with self.assertRaises(ValueError):
            b.manifest(self.repo, 'HEAD')

    def test_binary_history_rejected(self):
        self.old.write_bytes(b'bad\0sql')
        with self.assertRaises(ValueError):
            b.manifest(self.repo, self.commit())

    def test_symlink_history_rejected(self):
        (self.dir / '20261102_link.sql').symlink_to(self.old)
        with self.assertRaises(ValueError):
            b.manifest(self.repo, self.commit())

    def test_invalid_sql_identity_rejected(self):
        value = b.manifest(self.repo, self.base)
        value['migrations'][0]['name'] = "bad'; DROP TABLE x;--"
        with self.assertRaises(ValueError):
            b.initialization_sql(value)

    def test_cli_requires_exact_approval_for_sql(self):
        script = pathlib.Path(b.__file__)
        args = ['python3', str(script), str(self.repo), self.base]
        result = subprocess.check_output(args)
        self.assertEqual(result, b.policy.canonical(b.manifest(self.repo, self.base)))
        approved = self.repo / 'approved.json'
        approved.write_bytes(result + b' ')
        failed = subprocess.run(args + ['--approval', str(approved)], capture_output=True)
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(failed.stdout, b'')
        approved.write_bytes(result)
        sql = subprocess.check_output(args + ['--approval', str(approved)])
        self.assertEqual(sql.decode(), b.initialization_sql(b.manifest(self.repo, self.base)))


if __name__ == '__main__':
    unittest.main()
