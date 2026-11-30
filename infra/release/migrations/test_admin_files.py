import importlib.util
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest

spec = importlib.util.spec_from_file_location('admin', Path(__file__).with_name('admin-files.py'))
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)


class AdminFilesTests(unittest.TestCase):
    def test_owner_and_mode(self):
        for mode, directory in [(stat.S_IFDIR | 0o755, True), (stat.S_IFREG | 0o640, False)]:
            a.check(SimpleNamespace(st_uid=0, st_mode=mode), {0}, directory)
        for uid, mode in [(1000, stat.S_IFREG | 0o644), (0, stat.S_IFREG | 0o664),
                          (0, stat.S_IFLNK | 0o777), (0, stat.S_IFIFO | 0o600)]:
            with self.subTest(uid=uid, mode=mode), self.assertRaises(ValueError):
                a.check(SimpleNamespace(st_uid=uid, st_mode=mode), {0}, False)

    def test_reject_relative_and_traversal(self):
        for path in [Path('approval.json'), Path('/etc/../approval.json'), Path('/')]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                a.read(path)

    def test_writable_parent_rejected_even_for_private_leaf(self):
        with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
            directory = Path(tmp)
            path = directory / 'approval.json'
            path.write_bytes(b'approval')
            path.chmod(0o600)
            with self.assertRaises(ValueError):
                a.read(path)
            with self.assertRaises(ValueError):
                a.private_directory(directory)

    def test_reject_symlink_parent(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'linked'
            path.symlink_to('/etc', target_is_directory=True)
            with self.assertRaises((ValueError, OSError)):
                a.read(path / 'hosts')


if __name__ == '__main__':
    unittest.main()
