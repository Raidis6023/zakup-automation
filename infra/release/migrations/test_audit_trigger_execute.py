"""Exercise the actual tracked audit/Realtime trigger bodies in disposable CI only."""
import os
from pathlib import Path
import re
import psycopg

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
FUNCTIONS = ["app_track_access_request","app_track_sync","app_track_task","app_track_user_access","workspace_emit_task_realtime_event"]
AUDIT = ROOT / "supabase/migrations/20261112_audit_notifications_v1.sql"
REALTIME = ROOT / "supabase/migrations/20261103024207_workspace_task_cancellation_realtime_notifications.sql"

def main():
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("PANDA_AUTH_LIFECYCLE_CI") != "yes":
        raise RuntimeError("Only disposable CI")
    with psycopg.connect("", autocommit=True) as db:
        if db.info.host != "127.0.0.1" or db.info.dbname != "postgres":
            raise RuntimeError("Unexpected target")
        audit = AUDIT.read_text()
        realtime = REALTIME.read_text()
        ddl = audit.split("-- One read-only administrative feed.", 1)[0]
        if "CREATE TABLE" not in ddl.upper():
            raise RuntimeError("Missing audit DDL")
        db.execute(ddl)
        db.execute("""
            CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
            AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid; $$;
            ALTER TABLE public.app_user_access ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
            CREATE TABLE public.workspace_tasks (
                id uuid PRIMARY KEY, title text NOT NULL, urgency text NOT NULL,
                created_by uuid NOT NULL, created_department text NOT NULL DEFAULT 'admin', target_department text NOT NULL,
                status text NOT NULL, cancelled_at timestamptz, comment text NOT NULL DEFAULT ''
            );
            CREATE TABLE public.marketplace_daily_sync_runs (
                id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text NOT NULL, marketplace text, failed_step text,
                details jsonb NOT NULL DEFAULT '{}'::jsonb, finished_at timestamptz, duration_ms bigint
            );
            GRANT SELECT,INSERT,UPDATE,DELETE ON public.app_user_access,
              public.app_access_requests,public.workspace_tasks,public.marketplace_daily_sync_runs TO service_role;
        """)
        match = re.search(r"create table if not exists public\.workspace_task_events\s*\([\s\S]*?\);",realtime)
        if not match:
            raise RuntimeError("Missing event table")
        db.execute(match.group())
        for name in FUNCTIONS:
            source = realtime if name.startswith("workspace_") else audit
            match = re.search(r"create or replace function public\."+name+r"\(\)[\s\S]*?\$fn\$;[\s\S]*?for each row execute function public\."+name+r"\(\);",source)
            if not match:
                raise RuntimeError("Missing trigger definition: "+name)
            db.execute(match.group())
            # Reproduce effective imported privileges, not historical revocations.
            if not name.startswith("workspace_"):
                db.execute(f"REVOKE ALL ON FUNCTION public.{name}() FROM PUBLIC")
            db.execute(f"GRANT EXECUTE ON FUNCTION public.{name}() TO anon,authenticated,service_role")
        db.execute((HERE / "restrict-audit-trigger-execute.sql").read_text())

        for role in ("anon","authenticated","authenticator","service_role"):
            db.execute("SET ROLE "+role)
            try:
                db.execute("CREATE TEMP TABLE panda_acl_test(id uuid)")
                for name in FUNCTIONS:
                    try:
                        db.execute(f"CREATE TRIGGER test_attach AFTER INSERT ON pg_temp.panda_acl_test FOR EACH ROW EXECUTE FUNCTION public.{name}()")
                    except psycopg.errors.InsufficientPrivilege:
                        pass
                    else:
                        raise AssertionError(f"Unexpected trigger attachment permission: {role}/{name}")
                db.execute("DROP TABLE pg_temp.panda_acl_test")
            finally:
                db.execute("RESET ROLE")
        # Existing bindings must fire for ordinary writes with no EXECUTE grant.
        db.execute("""
            INSERT INTO auth.users(id,email)
            VALUES('00000000-0000-4000-8000-000000000002','audit-employee@example.invalid');
        """)
        db.execute("SET ROLE service_role")
        try:
            db.execute("""
                UPDATE public.app_user_access SET system_role='procurement'
                  WHERE user_id='00000000-0000-4000-8000-000000000002';
                INSERT INTO public.app_access_requests(id,first_name,last_name,email)
                  VALUES('00000000-0000-4000-8000-000000000003','Test','Audit','request@example.invalid');
                UPDATE public.app_access_requests SET status='approved'
                  WHERE id='00000000-0000-4000-8000-000000000003';
                INSERT INTO public.workspace_tasks(id,title,urgency,created_by,target_department,status)
                  VALUES('00000000-0000-4000-8000-000000000004','CI task','current',
                         '00000000-0000-4000-8000-000000000001','procurement','not_started');
                UPDATE public.workspace_tasks SET status='in_progress'
                  WHERE id='00000000-0000-4000-8000-000000000004';
                DELETE FROM public.workspace_tasks WHERE id='00000000-0000-4000-8000-000000000004';
                INSERT INTO public.marketplace_daily_sync_runs(id,status,marketplace)
                  VALUES('00000000-0000-4000-8000-000000000005','running','ozon');
                UPDATE public.marketplace_daily_sync_runs SET status='failed',failed_step='ci'
                  WHERE id='00000000-0000-4000-8000-000000000005';
            """)
        finally:
            db.execute("RESET ROLE")
        assert db.execute("SELECT module,count(*) FROM public.app_audit_events GROUP BY module ORDER BY module").fetchall() == [
            ("admin",4),("sync",2),("tasks",3)]
        assert db.execute("SELECT event_type FROM public.workspace_task_events ORDER BY id").fetchall() == [
            ("INSERT",),("UPDATE",),("DELETE",)]
        assert db.execute("SELECT kind FROM public.app_notifications ORDER BY kind").fetchall() == [
            ("access_changed",),("access_request",),("sync_failure",),("task_created",),("task_taken",)]
        print("PASS: existing trigger bindings still emit audit, notifications and Realtime events")

if __name__ == "__main__":
    main()
