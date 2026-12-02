"""Validate file archives and compare Docker save payloads without extraction."""
import gzip
import hashlib
import ipaddress
import json
from pathlib import Path, PurePosixPath
import re
import sys
import tarfile
import zlib

CA_FILES = {
    f'caddy/pki/authorities/local/{name}'
    for name in ('root.key', 'root.crt', 'intermediate.key', 'intermediate.crt')
}
TAG = 'caddy:2.10-alpine'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def normalized(name):
    path = PurePosixPath(name)
    require(name and not path.is_absolute() and '..' not in path.parts,
            'unsafe archive path')
    return path.as_posix()


def members(archive):
    result = {}
    for entry in archive:
        name = normalized(entry.name)
        require(name not in result, 'duplicate archive path')
        require(entry.isdir() or (entry.isfile() and not entry.issparse()),
                'unsupported archive member type')
        require(name != '.' or entry.isdir(), 'invalid root entry')
        require(not entry.isfile() or not entry.mode & 0o6000,
                'unsafe privileged file mode')
        result[name] = entry
    for name in result:
        for parent in PurePosixPath(name).parents:
            ancestor = result.get(parent.as_posix())
            require(ancestor is None or ancestor.isdir(), 'file used as directory')
    return result


def inspect_volume(path, required=()):
    with tarfile.open(path, 'r:') as archive:
        entries = members(archive)
        for name in required:
            entry = entries.get(name)
            require(entry is not None and entry.isfile() and entry.size > 0,
                    'missing or empty required volume file')
        return sum(entry.size for entry in entries.values() if entry.isfile())


def verify_volumes(bundle, format3):
    """Apply the extraction policy before accepting a backup or migration."""
    try:
        size = inspect_volume(bundle / 'storage.tar')
        if format3:
            size += inspect_volume(bundle / 'caddy-certs.tar', CA_FILES)
            size += inspect_volume(bundle / 'caddy-config.tar', {'caddy/autosave.json'})
        return size
    except (OSError, tarfile.TarError, EOFError) as exc:
        raise ValueError('invalid volume archive') from exc


def metadata(path):
    fields = {}
    with path.open('rb') as stream:
        raw = stream.read(65537)
    require(len(raw) <= 65536, 'oversized image metadata')
    for line in raw.decode('utf-8').splitlines():
        key, sep, value = line.partition('=')
        require(sep and key not in fields, 'invalid image metadata')
        fields[key] = value
    require(set(fields) == {'CADDY_CONTAINER_ID', 'CADDY_IMAGE_REF', 'CADDY_IMAGE_ID',
                           'CADDY_REPO_DIGEST', 'PANDA_LAN_IP'}, 'unexpected image metadata')
    require(re.fullmatch(r'[0-9a-f]{64}', fields['CADDY_CONTAINER_ID']), 'invalid container ID')
    require(fields['CADDY_IMAGE_REF'] == TAG, 'unexpected image tag')
    require(re.fullmatch(r'sha256:[0-9a-f]{64}', fields['CADDY_IMAGE_ID']), 'invalid image ID')
    require(re.fullmatch(r'caddy@sha256:[0-9a-f]{64}', fields['CADDY_REPO_DIGEST']), 'invalid repo digest')
    lan = ipaddress.IPv4Address(fields['PANDA_LAN_IP'])
    require(lan in ipaddress.IPv4Network('10.0.0.0/8') or
            lan in ipaddress.IPv4Network('172.16.0.0/12') or
            lan in ipaddress.IPv4Network('192.168.0.0/16'), 'LAN address must be RFC1918')
    return fields['CADDY_IMAGE_ID'], str(lan)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate image JSON field')
        result[key] = value
    return result


def verify_blob_name(name, digest):
    path = normalized(name)
    if path.startswith('blobs/'):
        require(path == 'blobs/sha256/' + digest, 'OCI blob digest mismatch')


def layer_payload(stream):
    """Return stored SHA256 and the uncompressed layer DiffID."""
    prefix = stream.read(4)
    stream.seek(0)
    stored = hashlib.file_digest(stream, 'sha256').hexdigest()
    if prefix.startswith(b'\x1f\x8b'):
        stream.seek(0)
        try:
            with gzip.GzipFile(fileobj=stream) as unpacked:
                diff = hashlib.file_digest(unpacked, 'sha256').hexdigest()
        except (OSError, EOFError, zlib.error) as exc:
            raise ValueError('invalid gzip image layer') from exc
    else:
        require(prefix != b'\x28\xb5\x2f\xfd', 'zstd image layer is not supported')
        diff = stored
    return stored, 'sha256:' + diff


def image_payload(path, require_tag):
    with tarfile.open(path, 'r:') as archive:
        entries = members(archive)

        def file(name):
            entry = entries.get(normalized(name))
            require(entry is not None and entry.isfile() and entry.size > 0,
                    'missing image payload')
            return archive.extractfile(entry)

        with file('manifest.json') as stream:
            raw = stream.read(1024 * 1024 + 1)
        require(len(raw) <= 1024 * 1024, 'oversized image manifest')
        manifest = json.loads(raw, object_pairs_hook=unique_object)
        require(isinstance(manifest, list) and len(manifest) == 1 and
                isinstance(manifest[0], dict), 'expected exactly one image')
        record = manifest[0]
        if require_tag:
            require(record.get('RepoTags') == [TAG], 'unexpected archived image tags')
        config, layers = record.get('Config'), record.get('Layers')
        require(isinstance(config, str) and isinstance(layers, list) and layers and
                all(isinstance(layer, str) for layer in layers), 'invalid image payload list')
        require(normalized(config) != 'manifest.json' and
                all(normalized(layer) not in {normalized(config), 'manifest.json'} for layer in layers),
                'overlapping image payload references')
        with file(config) as stream:
            raw_config = stream.read(4 * 1024 * 1024 + 1)
        require(len(raw_config) <= 4 * 1024 * 1024, 'oversized image configuration')
        configuration = json.loads(raw_config, object_pairs_hook=unique_object)
        require(isinstance(configuration, dict), 'invalid image configuration')
        rootfs = configuration.get('rootfs')
        require(isinstance(rootfs, dict) and rootfs.get('type') == 'layers', 'invalid image rootfs')
        diff_ids = rootfs.get('diff_ids')
        require(isinstance(diff_ids, list) and len(diff_ids) == len(layers) and
                all(isinstance(d, str) and re.fullmatch(r'sha256:[0-9a-f]{64}', d) for d in diff_ids),
                'invalid image layer DiffID list')
        config_digest = hashlib.sha256(raw_config).hexdigest()
        verify_blob_name(config, config_digest)
        layer_digests = []
        for layer, expected_diff in zip(layers, diff_ids):
            with file(layer) as stream:
                stored, diff = layer_payload(stream)
            verify_blob_name(layer, stored)
            require(diff == expected_diff, 'image layer DiffID mismatch')
            layer_digests.append(stored)
        return config_digest, tuple(layer_digests)


def verify_image(bundle):
    """Validate metadata and referenced Docker save payloads without loading."""
    try:
        image, lan = metadata(bundle / 'caddy-image.txt')
        image_payload(bundle / 'caddy-image.tar', True)
        return image, lan
    except (OSError, tarfile.TarError, EOFError, TypeError) as exc:
        raise ValueError('invalid Caddy image archive or metadata') from exc


def main(args):
    if len(args) == 3 and args[0] == 'verify-volumes':
        require(args[2] in {'1', '2', '3'}, 'invalid backup format')
        verify_volumes(Path(args[1]), args[2] == '3')
    elif len(args) == 2 and args[0] == 'verify-image':
        verify_image(Path(args[1]))
    elif len(args) == 2 and args[0] == 'plan':
        bundle = Path(args[1])
        image, lan = verify_image(bundle)
        size = verify_volumes(bundle, True)
        size += (bundle / 'caddy-image.tar').stat().st_size
        print(image, lan, size)
    elif len(args) == 3 and args[0] == 'compare-images':
        require(image_payload(args[1], True) == image_payload(args[2], False),
                'Docker image payload differs from local export')
        print('PASS: image configuration and ordered layer payloads match')
    else:
        raise ValueError('invalid command')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (ValueError, OSError, tarfile.TarError, EOFError, TypeError) as exc:
        sys.exit(f'FILE RESTORE BLOCKED: {type(exc).__name__}')
