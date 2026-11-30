import hashlib
import importlib.util
import io
import json
import pathlib
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('inspector', pathlib.Path(__file__).with_name('inspect-docker-archive.py'))
v = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
SHA = 'a' * 40


def fixture(user='node', source=SHA, third=False, extra_blob=False, wrong_index=False):
    files = {}

    def add(blob):
        if not isinstance(blob, bytes):
            blob = json.dumps(blob).encode()
        digest = hashlib.sha256(blob).hexdigest()
        path = 'blobs/sha256/' + digest
        files[path] = blob
        return path, {'digest': 'sha256:' + digest, 'size': len(blob)}

    layer, ld = add(b'fake layer; envelope test only')
    entries, manifests = [], []
    for tag in sorted(v.TAGS):
        config, cd = add(dict(os='linux', architecture='amd64',
                              config=dict(User=user, Cmd=v.COMMANDS[tag], Env=['PANDA_RELEASE_SHA=' + source]),
                              rootfs=dict(type='layers', diff_ids=['sha256:' + 'b'*64])))
        entries.append(dict(Config=config, RepoTags=[tag], Layers=[layer]))
        _, md = add(dict(schemaVersion=2, config=cd, layers=[ld]))
        md['annotations'] = {'io.containerd.image.name': 'docker.io/library/' + tag}
        manifests.append(md)
    if third:
        entries.append(entries[0])
    if extra_blob:
        add(b'unreferenced')
    if wrong_index:
        manifests[0]['annotations']['io.containerd.image.name'] = 'unrelated:latest'
    for name, value in [('manifest.json', entries), ('index.json', dict(schemaVersion=2, manifests=manifests)),
                        ('oci-layout', dict(imageLayoutVersion='1.0.0'))]:
        files[name] = json.dumps(value).encode()
    return files


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = pathlib.Path(self.temp.name) / 'images.tar.gz'

    def write(self, files, extra=None):
        with tarfile.open(self.path, 'w:gz') as t:
            for name, payload in files.items():
                m = tarfile.TarInfo(name)
                m.size = len(payload)
                t.addfile(m, io.BytesIO(payload))
            if extra:
                t.addfile(extra, io.BytesIO(b''))

    def reject(self, files, extra=None):
        self.write(files, extra)
        with self.assertRaises(ValueError):
            v.inspect(self.path, SHA)

    def test_valid(self):
        self.write(fixture())
        self.assertEqual(set(v.inspect(self.path, SHA)), v.TAGS)

    def test_root(self):
        self.reject(fixture(user='root'))

    def test_wrong_version(self):
        self.reject(fixture(source='c'*40))

    def test_third_image(self):
        self.reject(fixture(third=True))

    def test_unreferenced(self):
        self.reject(fixture(extra_blob=True))

    def test_wrong_index_tag(self):
        self.reject(fixture(wrong_index=True))

    def test_blob_changed(self):
        files = fixture()
        name = next(n for n in files if n.startswith('blobs/'))
        files[name] += b'changed'
        self.reject(files)

    def test_path(self):
        files = fixture()
        files['../outside'] = b'bad'
        self.reject(files)

    def test_symlink(self):
        member = tarfile.TarInfo('repositories')
        member.type = tarfile.SYMTYPE
        member.linkname = '/etc/passwd'
        self.reject(fixture(), member)

    def test_duplicate(self):
        self.reject(fixture(), tarfile.TarInfo('manifest.json'))

    def test_normalize_legacy_metadata(self):
        files = fixture()
        for i in range(2):
            data = {'id': str(i + 1)*64, 'created': '1970-01-01T00:00:00Z',
                    'os': 'linux', 'container_config': {}}
            if i:
                data['parent'] = '1'*64
            payload = json.dumps(data).encode()
            files['blobs/sha256/' + hashlib.sha256(payload).hexdigest()] = payload
        self.write(files)
        with self.assertRaises(ValueError):
            v.inspect(self.path, SHA)
        output = self.path.with_name('normalized.tar.gz')
        expected = v.normalize(self.path, SHA, output)
        self.assertEqual(v.inspect(output, SHA), expected)
        with tarfile.open(output, 'r:gz') as t:
            self.assertEqual(set(t.getnames()), set(fixture()))

    def test_normalize_unknown_blob(self):
        self.write(fixture(extra_blob=True))
        output = self.path.with_name('normalized.tar.gz')
        with self.assertRaises((ValueError, json.JSONDecodeError)):
            v.normalize(self.path, SHA, output)
        self.assertFalse(output.exists())

    def test_normalize_no_overwrite(self):
        self.write(fixture())
        output = self.path.with_name('normalized.tar.gz')
        output.write_bytes(b'keep')
        with self.assertRaises(FileExistsError):
            v.normalize(self.path, SHA, output)
        self.assertEqual(output.read_bytes(), b'keep')

    def test_legacy_repository_wrong_layer(self):
        files = fixture()
        files['repositories'] = json.dumps({
            'panda-web': {'rehearsal': 'f'*64},
            'panda-scheduler': {'rehearsal': 'f'*64},
        }).encode()
        self.reject(files)

    def test_repository_override(self):
        files = fixture()
        files['repositories'] = json.dumps({'unrelated': {'latest': 'a'*64}}).encode()
        self.reject(files)


if __name__ == '__main__':
    unittest.main()
