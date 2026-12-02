"""Run only on a fresh isolated PostgreSQL CI instance; all rows synthetic."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import time
import unittest

import psycopg


@unittest.skipUnless(os.environ.get("PANDA_ACTIVE_SENIOR_CI") == "yes"
                     and os.environ.get("GITHUB_ACTIONS") == "true",
                     "isolated PostgreSQL CI only")
class ActiveSeniorGuardIntegration(unittest.TestCase):
    def test_hard_delete_and_all_access_row_loss_paths(self):
        first = "00000000-0000-4000-8000-000000000001"
        second = "00000000-0000-4000-8000-000000000002"
        third = "00000000-0000-4000-8000-000000000003"

        with psycopg.connect("", autocommit=True) as db:
            self.assertEqual(db.info.host, "127.0.0.1")
            self.assertEqual(db.info.dbname, "postgres")
            db.execute("""
                CREATE ROLE anon;
                CREATE ROLE authenticated;
                CREATE ROLE authenticator;
                CREATE ROLE service_role BYPASSRLS;
                CREATE ROLE supabase_auth_admin;
                CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
                CREATE TABLE auth.users (
                    id uuid PRIMARY KEY, email text, aud text, role text,
                    created_at timestamptz, updated_at timestamptz
                );
                ALTER TABLE auth.users OWNER TO supabase_auth_admin;
                CREATE TABLE public.app_profiles (
                    id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
                    email text, first_name text, last_name text
                );
                CREATE TABLE public.app_user_access (
                    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
                    admin_level text NOT NULL CHECK (admin_level IN ('none','admin','senior_admin')),
                    is_blocked boolean NOT NULL,
                    system_role text, must_change_password boolean
                );
                GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.app_user_access TO service_role;
                ALTER DEFAULT PRIVILEGES IN SCHEMA public
                    GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
            """)
            for uid, level in [(first, "senior_admin"), (second, "none"), (third, "none")]:
                db.execute("INSERT INTO auth.users (id) VALUES (%s)", (uid,))
                db.execute("INSERT INTO public.app_profiles (id) VALUES (%s)", (uid,))
                db.execute("INSERT INTO public.app_user_access (user_id,admin_level,is_blocked) VALUES (%s,%s,false)", (uid, level))

            db.execute(Path(__file__).with_name("preserve-active-senior.sql").read_text())
            self.assertEqual(db.execute("""
                SELECT count(*) FROM pg_roles
                WHERE rolname IN ('anon','authenticated','authenticator','service_role','supabase_auth_admin')
                  AND has_function_privilege(oid,'public.panda_guard_active_senior()','EXECUTE')
            """).fetchone()[0], 0)

            def seniors():
                return db.execute("""SELECT count(*) FROM public.app_user_access
                    WHERE admin_level='senior_admin' AND is_blocked IS FALSE""").fetchone()[0]

            def rejects(stmt, params=(), code="23514"):
                with self.assertRaises(psycopg.Error) as caught:
                    db.execute(stmt, params)
                self.assertEqual(caught.exception.sqlstate, code)

            def hard_delete(uid):
                db.execute("SET ROLE supabase_auth_admin")
                try:
                    db.execute("DELETE FROM auth.users WHERE id=%s", (uid,))
                finally:
                    db.execute("RESET ROLE")

            # Real FK cascade, performed as the role owning auth.users rather
            # than as the owner of the guarded application table.
            with self.assertRaises(psycopg.errors.CheckViolation):
                hard_delete(first)
            for table, key in [("auth.users", "id"), ("public.app_profiles", "id"),
                               ("public.app_user_access", "user_id")]:
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table} WHERE {key}=%s",
                                            (first,)).fetchone()[0], 1)
            hard_delete(third)
            self.assertEqual(db.execute("SELECT count(*) FROM auth.users WHERE id=%s",
                                        (third,)).fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM public.app_user_access WHERE user_id=%s",
                                        (third,)).fetchone()[0], 0)

            db.execute("SET ROLE service_role")
            try:
                rejects("UPDATE public.app_user_access SET admin_level='admin' WHERE user_id=%s", (first,))
                rejects("UPDATE public.app_user_access SET is_blocked=true WHERE user_id=%s", (first,))
                rejects("DELETE FROM public.app_user_access WHERE user_id=%s", (first,))
                rejects("TRUNCATE public.app_user_access")
            finally:
                db.execute("RESET ROLE")
            rejects("TRUNCATE auth.users CASCADE")
            self.assertEqual(seniors(), 1)

            # A blocked senior is not a replacement for the active senior.
            db.execute("UPDATE public.app_user_access SET admin_level='senior_admin', is_blocked=true WHERE user_id=%s", (second,))
            rejects("DELETE FROM public.app_user_access WHERE user_id=%s", (first,))
            db.execute("UPDATE public.app_user_access SET is_blocked=false WHERE user_id=%s", (second,))
            self.assertEqual(seniors(), 2)
            rejects("UPDATE public.app_user_access SET admin_level='none'")
            rejects("DELETE FROM public.app_user_access")
            self.assertEqual(seniors(), 2)

            # Prevent unsafe removal under a stale transaction snapshot.
            db.execute("BEGIN ISOLATION LEVEL REPEATABLE READ")
            try:
                rejects("DELETE FROM public.app_user_access WHERE user_id=%s", (first,), "0A000")
            finally:
                db.execute("ROLLBACK")

            # Lock upgrade fails closed if two direct writers already hold
            # ROW EXCLUSIVE, rather than waiting on each other.
            with psycopg.connect("", autocommit=True) as other:
                other.execute("BEGIN")
                other.execute("LOCK TABLE public.app_user_access IN ROW EXCLUSIVE MODE")
                rejects("UPDATE public.app_user_access SET admin_level='none' WHERE user_id=%s",
                        (first,), "55P03")
                other.execute("ROLLBACK")
            self.assertEqual(seniors(), 2)

            # Two independent sessions: a demotion commits while Auth's
            # hard-delete waits for the shared mutation lock.
            with psycopg.connect("", autocommit=True) as a, psycopg.connect("", autocommit=True) as b:
                a.execute("BEGIN")
                a.execute("UPDATE public.app_user_access SET admin_level='none' WHERE user_id=%s", (first,))
                b.execute("SET ROLE supabase_auth_admin")
                b.execute("SET lock_timeout='10s'")
                b.execute("SET statement_timeout='15s'")
                pid = b.info.backend_pid

                def concurrent_delete():
                    with self.assertRaises(psycopg.errors.CheckViolation):
                        b.execute("DELETE FROM auth.users WHERE id=%s", (second,))

                with ThreadPoolExecutor(max_workers=1) as pool:
                    future = pool.submit(concurrent_delete)
                    try:
                        deadline = time.monotonic() + 5
                        waiting = False
                        while time.monotonic() < deadline:
                            waiting = db.execute("""SELECT EXISTS (
                                SELECT 1 FROM pg_locks WHERE pid=%s AND NOT granted
                                  AND relation='public.app_user_access'::regclass
                            )""", (pid,)).fetchone()[0]
                            if waiting or future.done():
                                break
                            time.sleep(0.05)
                        self.assertTrue(waiting, "Auth deletion did not actually wait for access lock")
                        a.execute("COMMIT")
                    finally:
                        a.execute("ROLLBACK")
                    future.result(timeout=16)

            self.assertEqual(seniors(), 1)
            self.assertEqual(db.execute("SELECT count(*) FROM auth.users WHERE id=%s",
                                        (second,)).fetchone()[0], 1)
            # If a replacement exists, removing a senior is legitimate.
            db.execute("UPDATE public.app_user_access SET admin_level='senior_admin' WHERE user_id=%s", (first,))
            hard_delete(second)
            self.assertEqual(seniors(), 1)
            self.assertEqual(db.execute("SELECT count(*) FROM public.app_profiles WHERE id=%s",
                                        (second,)).fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
