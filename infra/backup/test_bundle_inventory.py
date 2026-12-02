import hashlib
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('inventory', Path(__file__).with_name('bundle-inventory.py'))
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class InventoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for name in policy.REQUIRED:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'fixture')
        self.sums = self.root / 'SHA256SUMS'
        self.write_sums()

    def write_sums(self):
        self.sums.write_text(''.join(
            f'{hashlib.sha256(p.read_bytes()).hexdigest()}  ./{p.relative_to(self.root).as_posix()}\n'
            for p in sorted(self.root.rglob('*')) if p.is_file() and p != self.sums))

    def test_complete_and_extra_checksummed(self):
        policy.inventory(self.root)
        (self.root / 'optional file.json').write_text('{}')
        self.write_sums()
        policy.inventory(self.root)

    def test_missing_and_unchecked(self):
        for name in ('manifest.txt', 'postgres.dump', 'postgres-globals.sql'):
            self.write_sums()
            self.sums.write_text(''.join(line for line in self.sums.read_text().splitlines(keepends=True)
                                         if not line.endswith('./' + name + '\n')))
            with self.assertRaises(ValueError):
                policy.inventory(self.root)
        self.write_sums()
        (self.root / 'postgres-state-reference.json').write_text('{}')
        with self.assertRaises(ValueError):
            policy.inventory(self.root)

    def test_invalid_checksum_paths(self):
        original = self.sums.read_text()
        for line in (original.splitlines()[0], '0' * 64 + '  ./../outside',
                     '0' * 64 + '  ././manifest.txt', '0' * 64 + '  ./SHA256SUMS'):
            self.sums.write_text(original + line + '\n')
            with self.assertRaises(ValueError):
                policy.inventory(self.root)

    def test_symlinks_hardlinks_and_special_files(self):
        extra = self.root / 'extra'
        extra.symlink_to(self.root / 'manifest.txt')
        with self.assertRaises(ValueError):
            policy.inventory(self.root)
        extra.unlink()
        os.link(self.root / 'manifest.txt', extra)
        with self.assertRaises(ValueError):
            policy.inventory(self.root)
        extra.unlink()
        os.mkfifo(extra)
        with self.assertRaises(ValueError):
            policy.inventory(self.root)

    def test_symlinked_directory_and_checksum_file(self):
        extra = self.root / 'extra'
        extra.symlink_to(self.root / 'host-config', target_is_directory=True)
        with self.assertRaises(ValueError):
            policy.inventory(self.root)
        extra.unlink()
        self.sums.rename(extra)
        self.sums.symlink_to(extra)
        with self.assertRaises(ValueError):
            policy.inventory(self.root)


if __name__ == '__main__':
    unittest.main()
