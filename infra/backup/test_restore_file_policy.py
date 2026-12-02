"""Synthetic archive tests; no Docker, real CA or working files."""
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('policy', Path(__file__).with_name('restore-file-policy.py'))
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def archive(self, name, entries):
        path = self.root / name
        with tarfile.open(path, 'w:') as tar:
            for member, kind, value in entries:
                info = tarfile.TarInfo(member)
                info.type = kind
                if kind == tarfile.REGTYPE:
                    info.size = len(value)
                    tar.addfile(info, io.BytesIO(value))
                else:
                    info.linkname = value
                    tar.addfile(info)
        return path

    def test_volume_and_required_files(self):
        entries = [(name, tarfile.REGTYPE, b'fixture') for name in sorted(policy.CA_FILES)]
        archive = self.archive('ca.tar', entries)
        self.assertEqual(policy.inspect_volume(archive, policy.CA_FILES), 28)
        for bad in (entries[:-1], entries[:-1] + [(entries[-1][0], tarfile.REGTYPE, b'')],
                    entries[:-1] + [(entries[-1][0], tarfile.DIRTYPE, '')]):
            with self.assertRaises(ValueError):
                policy.inspect_volume(self.archive('bad.tar', bad), policy.CA_FILES)

    def test_unsafe_members(self):
        for entries in (
            [('../escape', tarfile.REGTYPE, b'x')],
            [('/absolute', tarfile.REGTYPE, b'x')],
            [('link', tarfile.SYMTYPE, '/etc')],
            [('link', tarfile.LNKTYPE, 'file')],
            [('fifo', tarfile.FIFOTYPE, '')],
            [('file', tarfile.REGTYPE, b'x'), ('./file', tarfile.REGTYPE, b'y')],
            [('parent', tarfile.REGTYPE, b'x'), ('parent/child', tarfile.REGTYPE, b'y')],
            [('.', tarfile.REGTYPE, b'x')],
        ):
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                policy.inspect_volume(self.archive('bad.tar', entries))

    def image(self, name, prefix, tags, config=b'{"architecture":"amd64"}', layers=(b'layer-a', b'layer-b')):
        config_path = prefix + '/config'
        layer_paths = [prefix + '/layer-' + str(i) for i in range(len(layers))]
        manifest = [{'Config': config_path, 'RepoTags': tags, 'Layers': layer_paths}]
        entries = [('manifest.json', tarfile.REGTYPE, json.dumps(manifest).encode()),
                   (config_path, tarfile.REGTYPE, config)]
        entries.extend((p, tarfile.REGTYPE, data) for p, data in zip(layer_paths, layers))
        return self.archive(name, entries)

    def test_image_payload_comparison(self):
        source = self.image('archived.tar', 'blobs', [policy.TAG])
        exported = self.image('local.tar', 'other', None)
        self.assertEqual(policy.image_payload(source, True), policy.image_payload(exported, False))
        for kwargs in ({'config': b'{"architecture":"arm64"}'}, {'layers': (b'layer-a', b'changed')},
                       {'layers': (b'layer-b', b'layer-a')}):
            bad = self.image('bad.tar', 'local', None, **kwargs)
            self.assertNotEqual(policy.image_payload(source, True), policy.image_payload(bad, False))
        with self.assertRaises(ValueError):
            policy.image_payload(exported, True)

    def test_missing_image_layer(self):
        manifest = [{'Config': 'config', 'RepoTags': [policy.TAG], 'Layers': ['missing']}]
        path = self.archive('image.tar', [('manifest.json', tarfile.REGTYPE, json.dumps(manifest).encode()),
                                        ('config', tarfile.REGTYPE, b'{}')])
        with self.assertRaises(ValueError):
            policy.image_payload(path, True)

    def test_image_rejects_malformed_config_and_ambiguous_manifest(self):
        for config in (b'not JSON', b'[]', b'{"a":1,"a":2}'):
            with self.subTest(config=config), self.assertRaises(ValueError):
                policy.image_payload(self.image('bad.tar', 'blobs', [policy.TAG], config=config), True)
        for manifest in (
            b'[{"Config":"config","Config":"config","RepoTags":["caddy:2.10-alpine"],"Layers":["layer"]}]',
            b'[{"Config":"config","RepoTags":["caddy:2.10-alpine"],"Layers":["config"]}]',
            b'[{"Config":"config","RepoTags":["caddy:2.10-alpine","extra:latest"],"Layers":["layer"]}]',
        ):
            path = self.archive('bad.tar', [
                ('manifest.json', tarfile.REGTYPE, manifest),
                ('config', tarfile.REGTYPE, b'{}'), ('layer', tarfile.REGTYPE, b'layer'),
            ])
            with self.subTest(manifest=manifest), self.assertRaises(ValueError):
                policy.image_payload(path, True)

    def test_metadata(self):
        path = self.root / 'caddy-image.txt'
        content = (f'CADDY_CONTAINER_ID={"1" * 64}\nCADDY_IMAGE_REF={policy.TAG}\n'
                   f'CADDY_IMAGE_ID=sha256:{"2" * 64}\nCADDY_REPO_DIGEST=caddy@sha256:{"3" * 64}\n'
                   'PANDA_LAN_IP=10.24.13.231\n')
        path.write_text(content)
        self.assertEqual(policy.metadata(path), ('sha256:' + '2' * 64, '10.24.13.231'))
        for bad in (content + 'PANDA_LAN_IP=10.0.0.1\n', content.replace('10.24.13.231', '999.1.1.1'),
                    content.replace('10.24.13.231', '8.8.8.8'), content.replace(policy.TAG, 'other:latest')):
            path.write_text(bad)
            with self.assertRaises(ValueError):
                policy.metadata(path)


if __name__ == '__main__':
    unittest.main()
