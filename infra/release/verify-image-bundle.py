#!/usr/bin/env python3
"""Validate a GitHub image bundle into a new private staging directory; never load it."""
import argparse
import gzip
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import zipfile

MAX_ZIP = 2 * 1024**3
MAX_TAR = 8 * 1024**3
CHUNK = 1024**2
IMAGE = 'images.tar.gz'
SOURCE = 'source-sha.txt'
SUMS = 'SHA256SUMS'


def digest(stream, limit, destination=None):
    total = 0
    sha = hashlib.sha256()
    while chunk := stream.read(CHUNK):
        total += len(chunk)
        if total > limit:
            raise ValueError('size limit exceeded')
        sha.update(chunk)
        if destination is not None:
            destination.write(chunk)
    return sha.hexdigest()


def verify(bundle, sha, artifact_digest, output):
    if not re.fullmatch(r'[0-9a-f]{40}', sha):
        raise ValueError('expected full source SHA')
    if not re.fullmatch(r'sha256:[0-9a-f]{64}', artifact_digest):
        raise ValueError('expected trusted GitHub artifact digest')
    # The caller must supply a root-controlled staging parent and download file.
    # The trusted digest must come from the API, never from the bundle itself.
    with bundle.open('rb') as raw:
        if not stat.S_ISREG(os.fstat(raw.fileno()).st_mode):
            raise ValueError('bundle must be a regular file')
        if digest(raw, MAX_ZIP) != artifact_digest[7:]:
            raise ValueError('artifact digest mismatch')
        raw.seek(0)
        with zipfile.ZipFile(raw) as z:
            entries = z.infolist()
            if len(entries) != 3 or {e.filename for e in entries} != {IMAGE, SOURCE, SUMS}:
                raise ValueError('unexpected or duplicate archive entries')
            for e in entries:
                if stat.S_IFMT(e.external_attr >> 16) not in (0, stat.S_IFREG) or e.is_dir():
                    raise ValueError('non-regular archive entry')
                if e.file_size > (MAX_ZIP if e.filename == IMAGE else 512):
                    raise ValueError('archive entry too large')
            source = z.read(SOURCE)
            if source != (sha + '\n').encode('ascii'):
                raise ValueError('source SHA mismatch')
            sums = z.read(SUMS).decode('ascii')
            match = re.fullmatch(r'([0-9a-f]{64})  images\.tar\.gz\n([0-9a-f]{64})  source-sha\.txt\n', sums)
            if not match or match[2] != hashlib.sha256(source).hexdigest():
                raise ValueError('invalid checksum manifest')
            # mkdir fails if the destination already exists. Never extract paths from ZIP.
            output.mkdir(mode=0o700)
            try:
                with z.open(IMAGE) as src, (output / IMAGE).open('xb') as dst:
                    if digest(src, MAX_ZIP, dst) != match[1]:
                        raise ValueError('image checksum mismatch')
                with gzip.open(output / IMAGE, 'rb') as tar:
                    digest(tar, MAX_TAR)
                (output / SOURCE).write_bytes(source)
                (output / SUMS).write_text(sums, encoding='ascii')
            except BaseException:
                shutil.rmtree(output)
                raise


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path)
    parser.add_argument('source_sha')
    parser.add_argument('artifact_digest')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    try:
        verify(args.bundle, args.source_sha, args.artifact_digest, args.output)
    except (OSError, ValueError, EOFError, zipfile.BadZipFile) as exc:
        parser.exit(1, f'BUNDLE REJECTED: {type(exc).__name__}\n')
    print('PASS: bundle integrity and size checks; images not loaded')


if __name__ == '__main__':
    main()
