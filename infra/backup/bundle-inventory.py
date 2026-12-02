"""Validate complete checksum inventory before reading backup contents."""
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys

REQUIRED = {
    'manifest.txt', 'postgres.dump', 'postgres-globals.sql', 'postgres-objects.txt',
    'storage.tar', 'host-config/supabase.env', 'host-config/panda.env',
    'db-config/pgsodium_root.key', 'panda-secrets/supabase-secret-key',
    'panda-secrets/cron-secret',
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def inventory(bundle):
    require(bundle.is_absolute() and '..' not in bundle.parts and
            stat.S_ISDIR(bundle.lstat().st_mode), 'invalid bundle directory')
    files = set()
    pending = [bundle]
    while pending:
        directory = pending.pop()
        with os.scandir(directory) as entries:
            for entry in entries:
                info = entry.stat(follow_symlinks=False)
                path = Path(entry.path)
                if stat.S_ISDIR(info.st_mode):
                    pending.append(path)
                else:
                    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1,
                            'non-regular or hard-linked bundle entry')
                    files.add(path.relative_to(bundle).as_posix())
    require(REQUIRED | {'SHA256SUMS'} <= files, 'missing required bundle component')
    files.remove('SHA256SUMS')
    sums = bundle / 'SHA256SUMS'
    require(0 < sums.stat().st_size <= 1024 * 1024, 'invalid checksum inventory size')
    seen = set()
    for line in sums.read_text(encoding='utf-8').splitlines():
        match = re.fullmatch(r'[0-9a-f]{64} [ *]\./(.+)', line)
        require(match is not None, 'invalid checksum entry')
        name = match[1]
        path = PurePosixPath(name)
        require(not path.is_absolute() and '..' not in path.parts and
                path.as_posix() == name and '\\' not in name and
                name in files and name not in seen, 'unknown or duplicate checksum path')
        seen.add(name)
    require(seen == files, 'unchecked bundle component')


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2, 'expected bundle path')
        inventory(Path(sys.argv[1]))
    except (ValueError, OSError) as exc:
        sys.exit(f'BUNDLE INVENTORY REJECTED: {type(exc).__name__}')
