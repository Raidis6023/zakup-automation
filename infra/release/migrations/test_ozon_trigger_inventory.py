"""Verify the read-only Ozon trigger inventory on disposable PostgreSQL only."""
import json
import os
from pathlib import Path
import subprocess

import psycopg

HERE = Path(__file__).resolve().parent
SQL = HERE / "read-ozon-trigger-functions.sql"


def main() -> None:
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("PANDA_OZON_TRIGGER_CI") != "yes":
        raise RuntimeError("Only disposable CI")
    with psycopg.connect("", autocommit=True) as db:
        if db.info.host != "127.0.0.1" or db.info.dbname != "postgres":
            raise RuntimeError("Unexpected database target")
        try:
            db.execute("""
                CREATE TABLE public.panda_ci_ozon_sales_runs (
                    id integer PRIMARY KEY,
                    marker text NOT NULL
                );
                CREATE TABLE public.panda_ci_ozon_finance_runs (
                    id integer PRIMARY KEY,
                    marker text NOT NULL
                );
                CREATE TABLE public.panda_ci_inventory_target (
                    id integer PRIMARY KEY
                );
                CREATE FUNCTION public.panda_ci_ozon_sales_trigger()
                RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
                AS $$ BEGIN RETURN NEW; END $$;
                CREATE FUNCTION public.panda_ci_ozon_finance_trigger()
                RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public
                AS $$ BEGIN RETURN NEW; END $$;
                CREATE FUNCTION public.panda_ci_inventory_source_match()
                RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public
                AS $$ BEGIN -- Ozon reference in an otherwise generic trigger.
                     RETURN NEW; END $$;
                CREATE TRIGGER panda_ci_ozon_sales_audit
                AFTER INSERT ON public.panda_ci_ozon_sales_runs
                FOR EACH ROW EXECUTE FUNCTION public.panda_ci_ozon_sales_trigger();
                CREATE TRIGGER panda_ci_ozon_finance_audit
                AFTER INSERT OR UPDATE ON public.panda_ci_ozon_finance_runs
                FOR EACH ROW EXECUTE FUNCTION public.panda_ci_ozon_finance_trigger();
                CREATE TRIGGER panda_ci_generic_audit
                AFTER INSERT ON public.panda_ci_inventory_target
                FOR EACH ROW EXECUTE FUNCTION public.panda_ci_inventory_source_match();
                INSERT INTO public.panda_ci_ozon_sales_runs VALUES (1,'DO_NOT_EXPORT_TABLE_ROWS');
            """)
            container = os.environ.get("PANDA_CI_DB_CONTAINER")
            if not container:
                raise RuntimeError("Missing disposable PostgreSQL container")
            result = subprocess.run(
                ["docker", "exec", "-i", container, "psql", "-X", "-qAt",
                 "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
                input=SQL.read_text(),
                check=True,
                capture_output=True,
                text=True,
            )
            report = json.loads(result.stdout.strip())
            relations = {row["name"] for row in report["relations"]}
            assert "panda_ci_ozon_sales_runs" in relations
            assert "panda_ci_ozon_finance_runs" in relations
            assert "panda_ci_inventory_target" in relations
            functions = {row["signature"]: row for row in report["functions"]}
            sales = functions["public.panda_ci_ozon_sales_trigger()"]
            finance = functions["public.panda_ci_ozon_finance_trigger()"]
            source_match = functions["public.panda_ci_inventory_source_match()"]
            assert sales["security_definer"] is True
            assert finance["security_definer"] is False
            assert sales["owner"] == "postgres"
            assert finance["owner"] == "postgres"
            assert sales["effective_execute"]["anon"] is True
            assert finance["effective_execute"]["service_role"] is True
            assert len(sales["definition_digest"]) == 32
            assert sales["triggers"][0]["name"] == "panda_ci_ozon_sales_audit"
            assert finance["triggers"][0]["name"] == "panda_ci_ozon_finance_audit"
            assert "function_source" in source_match["triggers"][0]["match_reasons"]
            assert report["trigger_count"] == 3
            serialized = json.dumps(report)
            assert "DO_NOT_EXPORT_TABLE_ROWS" not in serialized
            assert "CREATE OR REPLACE FUNCTION" in sales["definition"]
            print("PASS: Ozon relations and trigger functions inventoried")
            print("PASS: source-only Ozon trigger on a generic relation is found")
            print("PASS: definition hashes, owners, ACLs and trigger bindings exported")
            print("PASS: no application table rows exported")
        finally:
            db.execute("""
                DROP TABLE IF EXISTS public.panda_ci_ozon_sales_runs CASCADE;
                DROP TABLE IF EXISTS public.panda_ci_ozon_finance_runs CASCADE;
                DROP TABLE IF EXISTS public.panda_ci_inventory_target CASCADE;
                DROP FUNCTION IF EXISTS public.panda_ci_ozon_sales_trigger();
                DROP FUNCTION IF EXISTS public.panda_ci_ozon_finance_trigger();
                DROP FUNCTION IF EXISTS public.panda_ci_inventory_source_match();
            """)


if __name__ == "__main__":
    main()
