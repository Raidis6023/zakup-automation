"""Synthetic isolated CI fixture. Preserve imported CRLF function bodies exactly."""
import os
from pathlib import Path
import psycopg

def main():
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("PANDA_AUTH_LIFECYCLE_CI") != "yes":
        raise RuntimeError("Only disposable CI")
    with psycopg.connect("", autocommit=True) as db:
        if db.info.host != "127.0.0.1" or db.info.dbname != "postgres":
            raise RuntimeError("Unexpected CI target")
        db.execute("""
            CREATE ROLE anon;
            CREATE ROLE authenticated;
            CREATE ROLE authenticator;
            CREATE ROLE service_role BYPASSRLS;
            CREATE ROLE supabase_auth_admin;
            CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
            CREATE TABLE auth.users (id uuid PRIMARY KEY,email text,aud text,role text,
                created_at timestamptz,updated_at timestamptz,raw_user_meta_data jsonb);
            ALTER TABLE auth.users OWNER TO supabase_auth_admin;
            CREATE TABLE public.app_profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
                first_name text,last_name text,email text NOT NULL);
            CREATE TABLE public.app_user_access (user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
                system_role text,admin_level text NOT NULL,category_marketplace text,
                is_blocked boolean NOT NULL DEFAULT false,
                must_change_password boolean NOT NULL DEFAULT true);
            CREATE TABLE public.app_access_requests (
                id uuid PRIMARY KEY DEFAULT gen_random_uuid(), first_name text NOT NULL,
                last_name text NOT NULL,email text NOT NULL,status text NOT NULL DEFAULT 'pending',
                assigned_system_role text,assigned_category_marketplace text,
                reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
                reviewed_at timestamptz,approved_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL
            );
            -- Synthetic submit fixture only; real submission is tested on mpvm.
            CREATE FUNCTION public.app_submit_access_request(text,text,text,text,text)
            RETURNS void LANGUAGE sql AS $stub$
                INSERT INTO public.app_access_requests(first_name,last_name,email)
                VALUES($1,$2,$3);
            $stub$;
            ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
        """)
        bodies = [
            ("app_handle_new_auth_user", "bcf404998cd705b21c1663b42d9ad51c", "begin\n\n  insert into public.app_profiles (\n    id,\n    first_name,\n    last_name,\n    email\n  )\n  values (\n    new.id,\n    nullif(\n      trim(\n        coalesce(\n          new.raw_user_meta_data ->> 'first_name',\n          ''\n        )\n      ),\n      ''\n    ),\n    nullif(\n      trim(\n        coalesce(\n          new.raw_user_meta_data ->> 'last_name',\n          ''\n        )\n      ),\n      ''\n    ),\n    new.email\n  );\n\n\n  insert into public.app_user_access (\n    user_id,\n    system_role,\n    admin_level,\n    category_marketplace\n  )\n  values (\n    new.id,\n    null,\n    'none',\n    null\n  );\n\n\n  return new;\n\nend;\n"),
            ("app_sync_auth_email", "42bd4ea70686b961c4e0e38dae0dab94", "begin\n\n  if new.email is distinct from old.email then\n\n    update public.app_profiles\n    set email = new.email\n    where id = new.id;\n\n  end if;\n\n\n  return new;\n\nend;\n"),
        ]
        for name, digest, body in bodies:
            definition = (
                f"CREATE FUNCTION public.{name}() RETURNS trigger LANGUAGE plpgsql "
                "SECURITY DEFINER SET search_path TO '' AS $function$"
                + "\r\n" + body.replace("\n", "\r\n") + "$function$;"
            )
            db.execute(definition)
            actual = db.execute("SELECT md5(pg_get_functiondef(to_regprocedure(%s)))",
                                (f"public.{name}()",)).fetchone()[0]
            if actual != digest:
                raise RuntimeError(f"Imported fixture definition differs: {name}: {actual}")
        db.execute(Path(__file__).with_name("restore-auth-lifecycle.sql").read_text())
        # Exercise the reviewed registration body derived from the tracked
        # historical definition with the already-deployed NULL-token correction.
        migration = (Path(__file__).resolve().parents[3] /
                     "supabase/migrations/20261020_secure_self_registration.sql").read_text()
        old = "v_session.token_hash <> p_token_hash"
        if migration.count(old) != 1:
            raise RuntimeError("Unexpected registration source")
        db.execute(migration.replace(old,
            "p_token_hash is null or v_session.token_hash is distinct from p_token_hash"))
        db.execute("""
            INSERT INTO auth.users(id,email) VALUES
                ('00000000-0000-4000-8000-000000000001','ci-reviewer@example.invalid');
            UPDATE public.app_user_access SET admin_level='senior_admin'
                WHERE user_id='00000000-0000-4000-8000-000000000001';
        """)

if __name__ == "__main__":
    main()
