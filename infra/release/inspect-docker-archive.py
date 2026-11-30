#!/usr/bin/env python3
"""Check the modern docker save envelope before an isolated import rehearsal."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
import sys
import tarfile

MAX_BYTES = 8 * 1024**3
MAX_MEMBERS = 512
MAX_JSON = 1024**2
MAX_SMALL = 16 * 1024**2
BLOB = re.compile(r'blobs/sha256/([0-9a-f]{64})')
TAGS = {'panda-web:rehearsal', 'panda-scheduler:rehearsal'}
META = {'manifest.json', 'index.json', 'oci-layout', 'repositories'}
COMMANDS = {
    'panda-web:rehearsal': ['node', 'infra/docker/entrypoint.mjs'],
    'panda-scheduler:rehearsal': ['node', 'runner.mjs'],
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate JSON key')
        result[key] = value
    return result


def inspect(path, source, legacy_members=None):
    require(bool(re.fullmatch(r'[0-9a-f]{40}', source)), 'invalid source SHA')
    seen, blobs, small = set(), {}, {}
    total = retained = 0
    # Streaming read only; never extract archive or layer paths to the filesystem.
    with tarfile.open(path, 'r|gz') as archive:
        for member in archive:
            name = member.name
            require(name not in seen and len(seen) < MAX_MEMBERS, 'duplicate or excessive members')
            seen.add(name)
            if member.isdir():
                require(name in {'blobs', 'blobs/sha256'}, 'unexpected directory')
                continue
            require(member.isfile() and not member.issparse(), 'non-regular member')
            match = BLOB.fullmatch(name)
            require(match or name in META, 'unexpected archive path')
            size = member.size
            total += size
            require(0 <= size <= MAX_BYTES and total <= MAX_BYTES, 'archive payload too large')
            require(name not in META or size <= MAX_JSON, 'oversize metadata')
            f = archive.extractfile(member)
            require(f is not None, 'missing payload')
            sha = hashlib.sha256()
            keep = size <= MAX_JSON
            if keep:
                retained += size
                require(retained <= MAX_SMALL, 'metadata memory limit')
                data = bytearray()
            while chunk := f.read(1024**2):
                sha.update(chunk)
                if keep:
                    data.extend(chunk)
            if match:
                require(sha.hexdigest() == match[1], 'blob digest mismatch')
                blobs[name] = size
            if keep:
                require(len(data) == size, 'truncated member')
                small[name] = bytes(data)

    def decode(name):
        require(name in small, 'missing or oversize JSON')
        return json.loads(small[name], object_pairs_hook=unique_pairs)

    def descriptor(d):
        digest = d.get('digest', '')
        require(bool(re.fullmatch(r'sha256:[0-9a-f]{64}', digest)), 'invalid descriptor')
        name = 'blobs/sha256/' + digest[7:]
        require(name in blobs and type(d.get('size')) is int
                and d['size'] == blobs[name], 'descriptor size or blob mismatch')
        return name

    require(decode('oci-layout') == {'imageLayoutVersion': '1.0.0'}, 'unsupported OCI layout')
    entries = decode('manifest.json')
    require(isinstance(entries, list) and len(entries) == 2, 'expected exactly two images')
    expected = {}
    used = set()
    for entry in entries:
        tags = entry.get('RepoTags')
        require(isinstance(tags, list) and len(tags) == 1 and tags[0] in TAGS
                and tags[0] not in expected, 'unexpected or duplicate tag')
        tag = tags[0]
        config_path, layers = entry.get('Config'), entry.get('Layers')
        require(config_path in blobs and isinstance(layers, list) and 0 < len(layers) <= 64
                and all(layer in blobs for layer in layers), 'invalid config or layers')
        cfg = decode(config_path)
        require(cfg.get('os') == 'linux' and cfg.get('architecture') == 'amd64', 'wrong platform')
        runtime = cfg.get('config', {})
        require(runtime.get('User') == 'node' and runtime.get('Cmd') == COMMANDS[tag],
                'unexpected runtime user or command')
        require(not runtime.get('Volumes'), 'unexpected image-declared volumes')
        env = runtime.get('Env', [])
        require(isinstance(env, list)
                and [v for v in env if v.startswith('PANDA_RELEASE_SHA=')] == ['PANDA_RELEASE_SHA=' + source],
                'wrong image release')
        rootfs = cfg.get('rootfs', {})
        diff_ids = rootfs.get('diff_ids', [])
        require(rootfs.get('type') == 'layers' and len(diff_ids) == len(layers)
                and all(re.fullmatch(r'sha256:[0-9a-f]{64}', x) for x in diff_ids),
                'invalid rootfs metadata')
        expected[tag] = (config_path, tuple(layers))
        used.update([config_path, *layers])
    require(set(expected) == TAGS, 'missing image')

    # Cross-check OCI index and Docker manifest: neither may introduce a third image.
    index = decode('index.json')
    manifests = index.get('manifests', [])
    require(index.get('schemaVersion') == 2 and isinstance(manifests, list)
            and len(manifests) == 2, 'unexpected OCI index')
    matched = set()
    for item in manifests:
        name = descriptor(item)
        manifest = decode(name)
        require(manifest.get('schemaVersion') == 2, 'invalid image manifest')
        config_path = descriptor(manifest['config'])
        layers = tuple(descriptor(layer) for layer in manifest['layers'])
        matches = [tag for tag, pair in expected.items() if pair == (config_path, layers)]
        require(len(matches) == 1 and matches[0] not in matched, 'OCI and Docker manifests disagree')
        tag = matches[0]
        annotations = item.get('annotations', {})
        for key in ('io.containerd.image.name', 'org.opencontainers.image.ref.name'):
            value = annotations.get(key)
            require(value is None or value in {tag, 'docker.io/library/' + tag, 'rehearsal'},
                    'unexpected OCI tag')
        matched.add(tag)
        used.add(name)
    require(matched == TAGS and used <= set(blobs), 'missing blobs')
    extra = set(blobs) - used
    if extra and legacy_members is None:
        raise ValueError('unreferenced blobs in transport archive')
    if extra:
        # Docker's classic exporter writes V1Image JSON for each layer, for
        # pre-v1.9 compatibility. These objects are not part of the OCI graph.
        # Recognize only that bounded shape, and strip it before distribution.
        # Source: moby/image/tarexport/save.go (saveImage/saveConfig).
        keys = {'id', 'parent', 'comment', 'created', 'container',
                'container_config', 'docker_version', 'author', 'config',
                'architecture', 'variant', 'os', 'Size'}
        ids = set()
        parents = set()
        for name in extra:
            obj = decode(name)
            require(isinstance(obj, dict) and set(obj) <= keys
                    and {'id', 'created', 'os'} <= set(obj)
                    and obj['os'] == 'linux'
                    and isinstance(obj['id'], str)
                    and bool(re.fullmatch(r'[0-9a-f]{64}', obj['id']))
                    and obj['id'] not in ids
                    and (obj['created'] is None or isinstance(obj['created'], str)),
                    'unknown unreferenced blob')
            ids.add(obj['id'])
            if obj.get('parent'):
                require(isinstance(obj['parent'], str)
                        and bool(re.fullmatch(r'[0-9a-f]{64}', obj['parent'])),
                        'invalid legacy parent')
                parents.add(obj['parent'])
        require(parents <= ids, 'missing legacy parent')
        legacy_members.update(extra)
    if 'repositories' in seen:
        repositories = decode('repositories')
        require(isinstance(repositories, dict)
                and set(repositories) == {tag.split(':')[0] for tag in TAGS}, 'unexpected repository')
        for name, tags in repositories.items():
            require(isinstance(tags, dict) and set(tags) == {'rehearsal'}
                    and isinstance(tags['rehearsal'], str)
                    and bool(re.fullmatch(r'(?:sha256:)?[0-9a-f]{64}', tags['rehearsal'])),
                    'unexpected repository tag')
            require(tags['rehearsal'].removeprefix('sha256:') == expected[name + ':rehearsal'][1][-1].split('/')[-1],
                    'legacy repository points outside expected image')
    return {tag: 'sha256:' + pair[0].split('/')[-1] for tag, pair in expected.items()}


def normalize(source_path, source, output):
    # CI-only normalization, before checksums or artifact upload.
    # Never use this mode to accept an incoming production bundle.
    legacy = set()
    expected = inspect(source_path, source, legacy_members=legacy)
    with output.open('xb') as raw:
        try:
            with gzip.GzipFile(fileobj=raw, mode='wb', compresslevel=1, mtime=0) as zipped:
                with tarfile.open(fileobj=zipped, mode='w|') as dst:
                    with tarfile.open(source_path, 'r|gz') as src:
                        for member in src:
                            if member.name in legacy or member.isdir():
                                continue
                            # Do not preserve arbitrary PAX metadata or ownership.
                            clean = tarfile.TarInfo(member.name)
                            clean.size = member.size
                            clean.mode = 0o644
                            dst.addfile(clean, src.extractfile(member))
            raw.flush()
            require(inspect(output, source) == expected, 'normalized archive changed image IDs')
        except BaseException:
            raw.close()
            output.unlink()
            raise
    print(f'Normalized Docker export: removed {len(legacy)} legacy layer metadata blobs', file=sys.stderr)
    return expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('source_sha')
    parser.add_argument('--normalize-to', type=Path, help='CI only: write strict transport archive')
    args = parser.parse_args()
    try:
        if args.normalize_to:
            ids = normalize(args.archive, args.source_sha, args.normalize_to)
        else:
            ids = inspect(args.archive, args.source_sha)
    except Exception as exc:
        parser.exit(1, f'DOCKER ARCHIVE REJECTED: {type(exc).__name__}: {exc}\n')
    print(json.dumps(ids, sort_keys=True))


if __name__ == '__main__':
    main()
