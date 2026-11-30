import importlib.util
import pathlib
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('gate', pathlib.Path(__file__).with_name('migration-deploy-gate.py'))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)


class DeployGateTests(unittest.TestCase):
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
        self.app = self.repo / 'app.txt'
        self.app.write_text('code')
        self.installed = self.commit()
        self.new = self.dir / '20261102_new.sql'
        self.new.write_text('CREATE TABLE public.t(id int);')
        self.target = self.commit()
        self.app.write_text('next code')
        self.next = self.commit()
        self.state = {'version': 1, 'status': 'ready', 'instance': 'ci',
                      'baseline': self.base, 'database_release': self.base,
                      'schema_sha256': 'a' * 64}

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args],
                                       stderr=subprocess.DEVNULL).decode().strip()

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'fixture')
        return self.git('rev-parse', 'HEAD')

    def check(self, installed, target, state=None):
        return g.decide(self.repo, installed, target, 'ci', self.state if state is None else state)

    def test_code_only(self):
        self.assertEqual(self.check(self.base, self.installed), 'NO_SQL')
        self.assertEqual(self.check(self.installed, self.installed), 'NO_SQL')

    def test_new_sql_not_approved(self):
        with self.assertRaises(ValueError):
            self.check(self.installed, self.target)

    def test_exact_target_after_database_approval(self):
        approved = dict(self.state, database_release=self.target)
        self.assertEqual(self.check(self.installed, self.target, approved), 'SQL_ALREADY_APPLIED')
        self.assertEqual(self.check(self.target, self.next, approved), 'NO_SQL')
        with self.assertRaises(ValueError):
            self.check(self.installed, self.next, approved)

    def test_database_ahead_blocks_old_code(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.check(self.base, self.installed, dict(self.state, database_release=self.target))

    def test_invalid_or_blocked_state(self):
        for state in [{}, {'version': 1, 'status': 'blocked'},
                      dict(self.state, instance='different'), dict(self.state, version=True),
                      dict(self.state, schema_sha256='bad'), dict(self.state, database_release='HEAD')]:
            with self.subTest(state=state), self.assertRaises(ValueError):
                self.check(self.base, self.installed, state)

    def test_changed_or_removed_historical_file(self):
        self.old.write_text('SELECT 99;')
        changed = self.commit()
        with self.assertRaises(ValueError):
            self.check(self.installed, changed, dict(self.state, database_release=changed))
        self.old.unlink()
        removed = self.commit()
        with self.assertRaises(ValueError):
            self.check(self.installed, removed, dict(self.state, database_release=removed))

    def test_rollback_not_automatic(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.check(self.installed, self.base)

    def test_ready_candidate_checks_registry_and_schema(self):
        oid = g.p.snapshot(self.repo, self.base)[self.old.name]
        capture = {'protected': True,
                   'state': [{'singleton': True, 'format_version': 1, 'baseline_commit': self.base}],
                   'rows': [dict(g.p.describe_blob(self.repo, self.old.name, oid),
                                 kind='baseline', has_applied_at=False, release_commit=self.base)]}
        digest = b'a' * 64 + b'\n'
        self.assertEqual(g.ready_candidate(self.repo, self.base, self.base, 'ci',
                                           digest, digest, capture), self.state)
        with self.assertRaises(ValueError):
            g.ready_candidate(self.repo, self.base, self.base, 'ci', digest, b'b' * 64 + b'\n', capture)
        with self.assertRaises(ValueError):
            g.ready_candidate(self.repo, self.base, self.base, 'ci', digest, digest, dict(capture, rows=[]))

    def test_unprotected_state_path_rejected(self):
        path = self.repo / 'state.json'
        path.write_bytes(g.p.canonical(self.state))
        with self.assertRaises((ValueError, OSError)):
            g.read_protected(path)
        with self.assertRaises(ValueError):
            g.read_protected(pathlib.Path('state.json'))


if __name__ == '__main__':
    unittest.main()
