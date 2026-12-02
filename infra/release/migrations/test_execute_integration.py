"""Run only on an isolated CI PostgreSQL container with synthetic files."""
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import tarfile
import unittest
import uuid

spec = importlib.util.spec_from_file_location('execute', Path(__file__).with_name('migration-execute.py'))
e = importlib.util.module_from_spec(spec)
spec.loader.exec_module(e)
b = e.b


@unittest.skipUnless(os.environ.get('PANDA_EXECUTOR_CI') == 'yes'
                     and os.environ.get('GITHUB_ACTIONS') == 'true',
                     'isolated PostgreSQL CI only')
class ExecutionIntegration(unittest.TestCase):
    def test_commit_rollback_lock_replay_and_drift(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / 'repo'
            repo.mkdir()
            attempts = root / 'attempts'
            attempts.mkdir(mode=0o700)

            def git(*args):
                return subprocess.check_output(['git', '-C', str(repo), *args],
                                               stderr=subprocess.DEVNULL).decode().strip()

            def commit():
                git('add', '-A')
                git('commit', '-qm', 'fixture')
                return git('rev-parse', 'HEAD')

            git('init', '-q')
            git('config', 'user.email', 'test@example.invalid')
            git('config', 'user.name', 'test')
            migrations = repo / 'supabase/migrations'
            migrations.mkdir(parents=True)
            (migrations / '20261101_old.sql').write_text('CREATE TABLE public.fixture(id integer PRIMARY KEY);')
            base = commit()
            with e.psycopg.connect('', autocommit=True) as db:
                self.assertEqual(db.info.host, '127.0.0.1')
                db.execute('CREATE ROLE anon')
                db.execute('CREATE ROLE authenticated')
                db.execute('CREATE ROLE service_role BYPASSRLS')
                db.execute('CREATE TABLE public.fixture(id integer PRIMARY KEY)')
                db.execute('INSERT INTO public.fixture VALUES (1)')
                baseline_spec = importlib.util.spec_from_file_location('baseline', e.HERE / 'migration-baseline.py')
                baseline = importlib.util.module_from_spec(baseline_spec)
                baseline_spec.loader.exec_module(baseline)
                db.execute(baseline.initialization_sql(baseline.manifest(repo, base)))
                schema = subprocess.check_output(['bash', str(e.HERE / 'schema-digest.sh')])

                live_identity = db.execute((e.HERE / 'read-identity.sql').read_text()).fetchone()[0]

                def prepare(target, database_identity=live_identity):
                    plan = e.p.plan(repo, base, target)
                    approval = e.p.canonical(plan)
                    now = datetime.now(timezone.utc)
                    context = b.request(plan, schema, 'ci-fixture', now, uuid.uuid4().hex, database_identity)
                    bundle = root / context['attempt']
                    bundle.mkdir(mode=0o700)
                    # Synthetic attestation tests the executor interface, NOT an
                    # actual Restic restore or proof of recovery.
                    for name in b.REQUIRED:
                        path = bundle / name
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_bytes(b'fixture')
                    (bundle / 'postgres.dump').write_bytes(b'PGDMPfixture')
                    # Empty Storage is valid, but the archive itself must be a TAR.
                    with tarfile.open(bundle / 'storage.tar', 'w'):
                        pass
                    (bundle / 'manifest.txt').write_bytes(b'PANDA_BACKUP_FORMAT=1\n')
                    (bundle / 'migration-context.json').write_bytes(e.p.canonical(context))
                    (bundle / 'database-identity.json').write_bytes(e.p.canonical(database_identity))
                    checksums = ''.join(f'{b.file_sha(bundle / name)}  ./{name}\n'
                                        for name in sorted(b.REQUIRED))
                    (bundle / 'SHA256SUMS').write_text(checksums)
                    receipt = {'version': 1, 'context_sha256': b.sha(e.p.canonical(context)),
                               'snapshot_id': 'a' * 64, 'bundle_sha256': b.sha(checksums.encode()),
                               'verified_at': context['created_at'], 'restore_verified': True}
                    return dict(repo=repo, baseline=base, installed=base, target=target,
                                approval=approval, schema=schema, instance='ci-fixture',
                                context=context, receipt=receipt, bundle=bundle, attempts=attempts, database_identity=database_identity)

                first = migrations / '20261102_first.sql'
                second = migrations / '20261103_second.sql'
                first.write_text('CREATE TABLE created(id integer); INSERT INTO public.created VALUES (7);')
                second.write_text('INSERT INTO public.missing_table VALUES (1);')
                failed = prepare(commit())
                with self.assertRaises(e.psycopg.Error):
                    e.apply(**failed)
                self.assertIsNone(db.execute("SELECT to_regclass('public.created')").fetchone()[0])
                self.assertEqual(db.execute('SELECT count(*) FROM panda_migrations.migration_registry').fetchone()[0], 1)
                self.assertTrue((attempts / failed['context']['attempt']).is_file())
                with self.assertRaises(FileExistsError):
                    e.apply(**failed)

                # A seemingly valid migration must not rewrite registry timestamps.
                second.write_text("UPDATE panda_migrations.migration_registry SET registered_at = registered_at - interval '1 day';")
                tampered = prepare(commit())
                original_timestamp = db.execute(
                    'SELECT registered_at FROM panda_migrations.migration_registry').fetchone()[0]
                with self.assertRaises(ValueError):
                    e.apply(**tampered)
                self.assertEqual(db.execute(
                    'SELECT registered_at FROM panda_migrations.migration_registry').fetchone()[0],
                    original_timestamp)
                self.assertIsNone(db.execute("SELECT to_regclass('public.created')").fetchone()[0])

                # Deferred trigger fires at transaction finalization unless flushed.
                second.write_text("""
                    CREATE FUNCTION public.registry_tamper() RETURNS trigger LANGUAGE plpgsql AS $$
                    BEGIN
                        UPDATE panda_migrations.migration_registry
                        SET registered_at = registered_at - interval '1 day'
                        WHERE kind = 'baseline';
                        RETURN NEW;
                    END; $$;
                    CREATE CONSTRAINT TRIGGER registry_tamper
                    AFTER INSERT ON public.created DEFERRABLE INITIALLY DEFERRED
                    FOR EACH ROW EXECUTE FUNCTION public.registry_tamper();
                    INSERT INTO public.created VALUES (8);
                """)
                deferred = prepare(commit())
                with self.assertRaises(ValueError):
                    e.apply(**deferred)
                self.assertEqual(db.execute(
                    'SELECT registered_at FROM panda_migrations.migration_registry').fetchone()[0],
                    original_timestamp)
                self.assertIsNone(db.execute("SELECT to_regclass('public.created')").fetchone()[0])

                second.write_text('INSERT INTO public.created VALUES (8);')
                target = commit()
                wrong_identity = dict(live_identity, system_identifier='1')
                wrong = prepare(target, wrong_identity)
                with self.assertRaises(ValueError):
                    e.apply(**wrong)
                self.assertFalse((attempts / wrong['context']['attempt']).exists())
                self.assertIsNone(db.execute("SELECT to_regclass('public.created')").fetchone()[0])
                good = prepare(target)
                db.execute('SELECT pg_advisory_lock(183490217, 1)')
                try:
                    with self.assertRaises(ValueError):
                        e.apply(**good)
                finally:
                    db.execute('SELECT pg_advisory_unlock(183490217, 1)')
                self.assertFalse((attempts / good['context']['attempt']).exists())

                db.execute('CREATE TABLE public.unapproved_drift(id integer)')
                with self.assertRaises(ValueError):
                    e.apply(**good)
                self.assertFalse((attempts / good['context']['attempt']).exists())
                db.execute('DROP TABLE public.unapproved_drift')
                self.assertEqual(subprocess.check_output(['bash', str(e.HERE / 'schema-digest.sh')]), schema)

                self.assertEqual(e.apply(**good), 2)
                gate_spec = importlib.util.spec_from_file_location('gate', e.HERE / 'migration-deploy-gate.py')
                gate = importlib.util.module_from_spec(gate_spec)
                gate_spec.loader.exec_module(gate)
                capture = subprocess.check_output(
                    ['docker', 'exec', '-i', os.environ['PANDA_CI_DB'], 'psql', '-X', '-U', 'postgres', '-d', 'postgres',
                     '-qAt', '-v', 'ON_ERROR_STOP=1'], input=(e.HERE / 'read-registry.sql').read_bytes())
                new_schema = subprocess.check_output(['bash', str(e.HERE / 'schema-digest.sh')])
                ready = gate.ready_candidate(repo, base, good['target'], 'ci-fixture',
                                             new_schema, new_schema, json.loads(capture))
                self.assertEqual(gate.decide(repo, base, good['target'], 'ci-fixture', ready),
                                 'SQL_ALREADY_APPLIED')
                self.assertEqual(db.execute('SELECT id FROM public.created ORDER BY id').fetchall(), [(7,), (8,)])
                self.assertEqual(db.execute('SELECT id FROM public.fixture').fetchall(), [(1,)])
                self.assertEqual(db.execute(
                    "SELECT count(*) FROM panda_migrations.migration_registry "
                    "WHERE kind='applied' AND applied_at IS NOT NULL AND release_commit=%s",
                    (good['target'],)).fetchone()[0], 2)
                self.assertEqual(db.execute(
                    "SELECT count(*) FROM panda_migrations.migration_registry WHERE kind='baseline' AND applied_at IS NULL"
                ).fetchone()[0], 1)
                with self.assertRaises(ValueError):
                    e.apply(**good)


if __name__ == '__main__':
    unittest.main()
