#!/usr/bin/env python3
"""Two actual PostgreSQL sessions; disposable CI container only, never production."""
import argparse
import json
import os
import re
import subprocess
import time
import uuid

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("container")
parser.add_argument("--expect-conflict", action="store_true")
args = parser.parse_args()
db = args.container
inspect = subprocess.check_output(["docker", "inspect", db], text=True)
container = json.loads(inspect)[0]
assert container["Id"] == db
assert os.environ.get("GITHUB_ACTIONS") == "true"
assert os.environ.get("PANDA_AUTH_LIFECYCLE_CI") == "yes"
assert container["Config"]["Labels"]["panda.supply-ci"] == (
    os.environ["GITHUB_RUN_ID"] + ":" + os.environ["GITHUB_RUN_ATTEMPT"])
assert not container["HostConfig"]["Privileged"] and not container["HostConfig"]["Binds"]
bindings = container["HostConfig"]["PortBindings"]
assert set(bindings) == {"5432/tcp"}
assert len(bindings["5432/tcp"]) == 1 and bindings["5432/tcp"][0]["HostIp"] == "127.0.0.1"
assert all(m["Type"] == "volume" and m["Destination"] == "/var/lib/postgresql/data"
           and re.fullmatch(r"[a-f0-9]{64}", m["Name"]) for m in container["Mounts"])
assert container["Config"]["Image"] == "postgres:17"
assert container["State"]["Running"]
psql = ["docker", "exec", "-i", db, "psql", "-X", "-w", "-qAt",
        "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"]

def query(sql):
    result = subprocess.run(psql + ["-c", sql], capture_output=True, text=True, timeout=30, check=True)
    return result.stdout.strip()

def wait_state(name, condition):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if query(f"SELECT count(*) FROM pg_stat_activity WHERE application_name='{name}' AND ({condition})") == "1":
            return
        time.sleep(0.1)
    raise AssertionError(f"Session {name} did not reach {condition}")

def scenario(commit_first, expect_conflict=False):
    calc = str(uuid.UUID(query("SET ROLE service_role; SELECT public.run_ozon_fbo_replenishment()")))
    suffix = uuid.uuid4().hex[:12]
    name_a, name_b = "panda_create_a_" + suffix, "panda_create_b_" + suffix
    plan = '[{"macrolocal_cluster_id":1,"cluster_type":"CLUSTER_TYPE_OZON","items":[{"sku":1,"quantity":3}]},{"macrolocal_cluster_id":2,"cluster_type":"CLUSTER_TYPE_OZON","items":[{"sku":2,"quantity":4}]}]'
    call = (f"SELECT public.create_ozon_fbo_supply_run('{calc}',1,1,'SYNTHETIC','Fixture','Fixture',"
            f"current_date,current_date,current_date,current_date+1,'{plan}'::jsonb);")
    first = subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True)
    second = None
    try:
        first.stdin.write(f"SET application_name='{name_a}'; SET statement_timeout='30s'; "
                          "BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL ROLE service_role;\n" + call + "\n")
        first.stdin.flush()
        wait_state(name_a, "state='idle in transaction' AND query LIKE 'SELECT public.create_ozon_fbo_supply_run(%'")
        second = subprocess.Popen(psql + ["-c",
            f"SET application_name='{name_b}'; SET statement_timeout='30s'; "
            "BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL ROLE service_role; " + call + " COMMIT;"],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        wait_state(name_b, "wait_event_type='Lock' AND EXISTS (SELECT 1 FROM pg_stat_activity a "
                   f"WHERE a.application_name='{name_a}' AND a.pid=ANY(pg_blocking_pids(pg_stat_activity.pid)))")
        first_out, first_err = first.communicate("COMMIT;\n" if commit_first else "ROLLBACK;\n", timeout=30)
        assert first.returncode == 0, first_err
        first_id = str(uuid.UUID(first_out.strip()))
        second_out, second_err = second.communicate(timeout=30)
        if expect_conflict:
            assert second.returncode != 0 and "duplicate key value violates unique constraint" in second_err, second_err
            winner = first_id
        else:
            assert second.returncode == 0, second_err
            winner = str(uuid.UUID(second_out.strip()))
            assert (winner == first_id) == commit_first
        assert query(f"SELECT count(*) FROM public.ozon_fbo_supply_runs WHERE calculation_run_id='{calc}'") == "1"
        assert query(f"SELECT total_clusters||':'||total_units FROM public.ozon_fbo_supply_runs WHERE id='{winner}'") == "2:7"
        assert query(f"SELECT count(*)||':'||sum(total_units) FROM public.ozon_fbo_supply_requests WHERE supply_run_id='{winner}'") == "2:7"
        print("PASS:", "reproduced unique conflict" if expect_conflict else
              ("both sessions return committed winner" if commit_first else "second creates after first rollback"))
    finally:
        for proc in (first, second):
            if proc is not None and proc.poll() is None:
                proc.kill()
                proc.communicate()
        # This is a throwaway fixture only. Cleanup is scoped to the generated calc.
        query(f"DELETE FROM public.ozon_fbo_supply_runs WHERE calculation_run_id='{calc}'; "
              f"DELETE FROM public.ozon_fbo_replenishment_runs WHERE id='{calc}';")

scenario(True, args.expect_conflict)
if not args.expect_conflict:
    scenario(False)
