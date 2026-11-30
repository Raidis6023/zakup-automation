import copy
import hashlib
import importlib.util
import pathlib
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('loader', pathlib.Path(__file__).with_name('download-rehearsal.py'))
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)
SHA = 'a' * 40
BLOB = 'b' * 40
DIGEST = 'sha256:' + 'c' * 64


class API:
    def __init__(self):
        self.run = dict(id=1, workflow_id=d.WORKFLOW_ID, path=d.WORKFLOW_PATH,
                        head_sha=SHA, head_branch=d.BRANCH, event='push',
                        run_attempt=1, status='completed', conclusion='success',
                        repository={'id': d.REPO_ID}, head_repository={'id': d.REPO_ID})
        self.workflow = dict(type='file', path=d.WORKFLOW_PATH, sha=BLOB)
        self.artifact = dict(id=2, name='panda-rehearsal-' + SHA, expired=False,
                             size_in_bytes=100, digest=DIGEST,
                             workflow_run=dict(id=1, head_sha=SHA, head_branch=d.BRANCH,
                                               repository_id=d.REPO_ID, head_repository_id=d.REPO_ID))
        self.listing = dict(total_count=1, artifacts=[self.artifact])

    def json(self, suffix):
        if suffix == '/actions/runs/1':
            return self.run
        if suffix == '/actions/runs/1/artifacts?per_page=100':
            return self.listing
        if suffix == f'/contents/{d.WORKFLOW_PATH}?ref={SHA}':
            return self.workflow
        raise AssertionError(suffix)


class LoaderTest(unittest.TestCase):
    def test_select(self):
        self.assertEqual(d.select(API(), SHA, 1, BLOB), (2, 100, DIGEST))

    def test_run_rejections(self):
        for key, value in [('head_sha', 'd'*40), ('head_branch', 'main'),
                           ('workflow_id', 123), ('path', 'other'), ('event', 'pull_request'),
                           ('run_attempt', 2), ('status', 'in_progress'), ('conclusion', 'failure'),
                           ('repository', {'id': 42}), ('head_repository', {'id': 42})]:
            with self.subTest(key=key):
                api = API()
                api.run[key] = value
                with self.assertRaises(ValueError):
                    d.select(api, SHA, 1, BLOB)

    def test_workflow_changed(self):
        api = API()
        api.workflow['sha'] = 'e'*40
        with self.assertRaises(ValueError):
            d.select(api, SHA, 1, BLOB)

    def test_artifact_rejections(self):
        for key, value in [('expired', True), ('name', 'other'), ('digest', ''),
                           ('size_in_bytes', d.MAX_ZIP + 1), ('size_in_bytes', 0),
                           ('workflow_run', {'id': 9})]:
            with self.subTest(key=key):
                api = API()
                api.artifact[key] = value
                with self.assertRaises(ValueError):
                    d.select(api, SHA, 1, BLOB)

    def test_duplicate(self):
        api = API()
        api.listing['artifacts'].append(copy.deepcopy(api.artifact))
        api.listing['total_count'] = 2
        with self.assertRaises(ValueError):
            d.select(api, SHA, 1, BLOB)

    def test_pagination_mismatch(self):
        api = API()
        api.listing['total_count'] = 2
        with self.assertRaises(ValueError):
            d.select(api, SHA, 1, BLOB)

    def test_redirect_hosts(self):
        self.assertTrue(d.signed_url_ok('https://abc.blob.core.windows.net/container/file?sig=example'))
        self.assertTrue(d.signed_url_ok('https://results.actions.githubusercontent.com/file'))
        for url in ['http://abc.blob.core.windows.net/x', 'https://localhost/x',
                    'https://abc.blob.core.windows.net.evil.example/x',
                    'https://user@abc.blob.core.windows.net/x',
                    'https://abc.blob.core.windows.net:123/x',
                    'https://api.github.com/x']:
            with self.subTest(url=url):
                self.assertFalse(d.signed_url_ok(url))

    def test_token_permissions(self):
        with tempfile.TemporaryDirectory() as t:
            p = pathlib.Path(t) / 'token'
            p.write_text('a'*40)
            p.chmod(0o600)
            self.assertEqual(d.read_token(p), 'a'*40)
            p.chmod(0o644)
            with self.assertRaises(ValueError):
                d.read_token(p)
            p.chmod(0o600)
            link = p.with_name('link')
            link.symlink_to(p)
            with self.assertRaises(OSError):
                d.read_token(link)

    def test_private_stage(self):
        with tempfile.TemporaryDirectory() as t:
            p = pathlib.Path(t)
            p.chmod(0o755)
            with self.assertRaises(ValueError):
                d.receive(API(), SHA, 1, BLOB, p / 'output')
            self.assertFalse((p / 'output').exists())

    def test_insufficient_disk(self):
        with tempfile.TemporaryDirectory() as t:
            p = pathlib.Path(t)
            with patch.object(d.shutil, 'disk_usage') as usage:
                usage.return_value.free = 1
                with self.assertRaises(ValueError):
                    d.receive(API(), SHA, 1, BLOB, p / 'output')
            self.assertFalse((p / 'output').exists())

    def test_failed_download_cleanup(self):
        class Failing(API):
            def download(self, aid, size, digest, destination):
                destination.write_bytes(b'partial')
                raise ValueError('broken download')
        with tempfile.TemporaryDirectory() as t:
            p = pathlib.Path(t)
            with patch.object(d.shutil, 'disk_usage') as usage:
                usage.return_value.free = 20 * 1024**3
                with self.assertRaises(ValueError):
                    d.receive(Failing(), SHA, 1, BLOB, p / 'output')
            self.assertFalse((p / 'output').exists())

    def test_existing_stage_untouched(self):
        with tempfile.TemporaryDirectory() as t:
            p = pathlib.Path(t) / 'output'
            p.mkdir()
            marker = p / 'keep'
            marker.write_text('keep')
            with patch.object(d.shutil, 'disk_usage') as usage:
                usage.return_value.free = 20 * 1024**3
                with self.assertRaises(FileExistsError):
                    d.receive(API(), SHA, 1, BLOB, p)
            self.assertEqual(marker.read_text(), 'keep')


if __name__ == '__main__':
    unittest.main()
