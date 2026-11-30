import importlib.util
import pathlib
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('execute', pathlib.Path(__file__).with_name('migration-execute.py'))
e = importlib.util.module_from_spec(spec)
spec.loader.exec_module(e)


class ExecuteTests(unittest.TestCase):
    def test_parser_keeps_semicolons_inside_strings_and_functions(self):
        sql = "CREATE TABLE public.t (v text); INSERT INTO public.t VALUES ('COMMIT;');"
        self.assertEqual(len(e.statements(sql)), 2)
        self.assertEqual(len(e.statements(
            "CREATE FUNCTION public.f() RETURNS text LANGUAGE sql AS $$ SELECT 'x;y' $$;")), 1)

    def test_reject_transaction_and_other_unsupported_commands(self):
        for sql in ['BEGIN;', 'COMMIT;', 'ROLLBACK;', 'SAVEPOINT s;',
                    'CREATE TABLE public.t (id int); COMMIT;',
                    'SET ROLE postgres;', 'COPY public.t FROM STDIN;',
                    'DO $$ BEGIN NULL; END $$;', 'CREATE INDEX CONCURRENTLY ix ON public.t(id);',
                    'ALTER SYSTEM SET work_mem = 1;', '-- only comment',
                    '\\! echo forbidden']:
            with self.subTest(sql=sql), self.assertRaises((ValueError, e.parser.ParseError)):
                e.statements(sql)

    def test_attempt_cannot_be_reused(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp)
            context = {'attempt': 'a' * 32}
            e.consume_attempt(path, context)
            self.assertEqual((path / context['attempt']).read_bytes(), e.p.canonical(context))
            with self.assertRaises(FileExistsError):
                e.consume_attempt(path, context)

    def test_attempt_directory_must_be_private(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp)
            path.chmod(0o755)
            with self.assertRaises(ValueError):
                e.consume_attempt(path, {'attempt': 'a' * 32})


if __name__ == '__main__':
    unittest.main()
