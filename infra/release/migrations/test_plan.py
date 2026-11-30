import importlib.util
import pathlib
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('policy', pathlib.Path(__file__).with_name('migration-plan.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.repo = pathlib.Path(self.temp.name)
        self.git('init', '-q')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'user.name', 'test')
        self.dir = self.repo / 'supabase/migrations'
        self.dir.mkdir(parents=True)
        self.old = self.dir / '20261101_old.sql'
        self.old.write_text('SELECT 1;\n')
        self.base = self.commit()

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], stderr=subprocess.DEVNULL).decode().strip()

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'fixture')
        return self.git('rev-parse', 'HEAD')

    def test_no_change(self):
        self.assertEqual(p.plan(self.repo, self.base, self.base)['pending'], [])

    def test_added_same_prefix(self):
        for name in ['20261101_z.sql', '20261101_a.sql']:
            (self.dir / name).write_text('SELECT 2;\n')
        result = p.plan(self.repo, self.base, self.commit())
        self.assertEqual([x['name'] for x in result['pending']], ['20261101_a.sql', '20261101_z.sql'])
        self.assertTrue(all(len(x['sha256']) == 64 for x in result['pending']))

    def test_modified(self):
        self.old.write_text('SELECT 9;\n')
        with self.assertRaises(ValueError):
            p.plan(self.repo, self.base, self.commit())

    def test_deleted(self):
        self.old.unlink()
        with self.assertRaises(ValueError):
            p.plan(self.repo, self.base, self.commit())

    def test_symlink(self):
        (self.dir / '20261102_link.sql').symlink_to(self.old)
        with self.assertRaises(ValueError):
            p.plan(self.repo, self.base, self.commit())

    def test_nested(self):
        nested = self.dir / 'nested'
        nested.mkdir()
        (nested / '20261102_new.sql').write_text('SELECT 2;')
        with self.assertRaises(ValueError):
            p.plan(self.repo, self.base, self.commit())

    def test_invalid_ref(self):
        with self.assertRaises(ValueError):
            p.plan(self.repo, self.base, 'HEAD')

    def test_not_ancestor(self):
        (self.dir / '20261102_new.sql').write_text('SELECT 2;')
        new = self.commit()
        with self.assertRaises(subprocess.CalledProcessError):
            p.plan(self.repo, new, self.base)

    def test_binary(self):
        (self.dir / '20261102_new.sql').write_bytes(b'SELECT 2;\0')
        with self.assertRaises(ValueError):
            p.plan(self.repo, self.base, self.commit())

    def test_exact_approval(self):
        (self.dir / '20261102_new.sql').write_text('SELECT 2;')
        target = self.commit()
        plan = p.plan(self.repo, self.base, target)
        approval = self.repo / 'approved.json'
        approval.write_bytes(p.canonical(plan))
        p.check_approval(plan, approval)
        (self.dir / '20261102_new.sql').write_text('SELECT 3;')
        with self.assertRaises(ValueError):
            p.check_approval(p.plan(self.repo, self.base, self.commit()), approval)


if __name__ == '__main__':
    unittest.main()
