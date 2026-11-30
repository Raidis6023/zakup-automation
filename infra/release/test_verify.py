import gzip
import hashlib
import importlib.util
import pathlib
import stat
import tempfile
import unittest
import zipfile
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('verify', pathlib.Path(__file__).with_name('verify-image-bundle.py'))
v = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
SHA = 'a' * 40


class BundleTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.zip = self.root / 'bundle.zip'
        self.out = self.root / 'out'

    def fixture(self, source=SHA, image=None, wrong_sum=False, extra=None, symlink=False):
        image = gzip.compress(b'fixture') if image is None else image
        source = (source + '\n').encode()
        sums = ('0' * 64 if wrong_sum else hashlib.sha256(image).hexdigest()) + '  images.tar.gz\n'
        sums += hashlib.sha256(source).hexdigest() + '  source-sha.txt\n'
        with zipfile.ZipFile(self.zip, 'w') as z:
            entry = zipfile.ZipInfo(v.IMAGE)
            if symlink:
                entry.create_system = 3
                entry.external_attr = (stat.S_IFLNK | 0o777) << 16
            z.writestr(entry, image)
            z.writestr(v.SOURCE, source)
            z.writestr(v.SUMS, sums)
            if extra:
                z.writestr(extra, b'extra')
        return 'sha256:' + hashlib.sha256(self.zip.read_bytes()).hexdigest()

    def reject(self, digest, sha=SHA):
        with self.assertRaises((ValueError, OSError, EOFError, zipfile.BadZipFile)):
            v.verify(self.zip, sha, digest, self.out)
        self.assertFalse(self.out.exists())

    def test_valid(self):
        v.verify(self.zip, SHA, self.fixture(), self.out)
        self.assertEqual(gzip.decompress((self.out / v.IMAGE).read_bytes()), b'fixture')
        self.assertEqual((self.out / v.SOURCE).read_text(), SHA + '\n')

    def test_digest(self):
        self.fixture()
        self.reject('sha256:' + '0' * 64)

    def test_source(self):
        self.reject(self.fixture(source='b' * 40))

    def test_short_sha(self):
        self.reject(self.fixture(), SHA[:7])

    def test_manifest(self):
        self.reject(self.fixture(wrong_sum=True))

    def test_traversal(self):
        self.reject(self.fixture(extra='../outside'))

    def test_duplicate(self):
        self.reject(self.fixture(extra=v.SOURCE))

    def test_symlink(self):
        self.reject(self.fixture(symlink=True))

    def test_gzip(self):
        self.reject(self.fixture(image=b'not gzip'))

    def test_expanded_limit(self):
        with patch.object(v, 'MAX_TAR', 3):
            self.reject(self.fixture())

    def test_zip_limit(self):
        with patch.object(v, 'MAX_ZIP', 10):
            self.reject(self.fixture())

    def test_no_overwrite(self):
        self.out.mkdir()
        marker = self.out / 'keep'
        marker.write_text('keep')
        with self.assertRaises(FileExistsError):
            v.verify(self.zip, SHA, self.fixture(), self.out)
        self.assertEqual(marker.read_text(), 'keep')


if __name__ == '__main__':
    unittest.main()
