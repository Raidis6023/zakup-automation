"""Read administrative inputs without following links or trusting writable parents."""
import os
import stat
from contextlib import contextmanager

MAX_INPUT = 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check(info, owners, directory):
    require(info.st_uid in owners and not info.st_mode & 0o022,
            'administrative path has untrusted ownership or write permissions')
    require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode),
            'unexpected administrative file type')


@contextmanager
def directory_fd(path, owners):
    require(path.is_absolute() and path.anchor == '/' and '..' not in path.parts,
            'absolute administrative path required')
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open('/', flags)
    try:
        check(os.fstat(fd), owners, True)
        for part in path.parts[1:]:
            next_fd = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = next_fd
            check(os.fstat(fd), owners, True)
        yield fd
    finally:
        os.close(fd)


def read(path):
    require(path.is_absolute() and len(path.parts) > 1 and '..' not in path.parts,
            'absolute administrative file required')
    with directory_fd(path.parent, {0}) as fd:
        file_fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(file_fd, 'rb') as f:
            check(os.fstat(f.fileno()), {0}, False)
            raw = f.read(MAX_INPUT + 1)
    require(0 < len(raw) <= MAX_INPUT, 'invalid administrative file size')
    return raw


def private_directory(path):
    # A dedicated operator may own the private leaf and its administrative
    # parents. Other users must not be able to rename or replace that tree.
    with directory_fd(path, {0, os.geteuid()}) as fd:
        info = os.fstat(fd)
        require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700,
                'private administrative directory required')


if __name__ == '__main__':
    # Used by the trusted backup wrapper to copy context bytes to private stage.
    import sys
    from pathlib import Path
    try:
        require(len(sys.argv) == 2, 'one protected input required')
        sys.stdout.buffer.write(read(Path(sys.argv[1])))
    except (ValueError, OSError) as exc:
        sys.exit(f'ADMIN INPUT REJECTED: {type(exc).__name__}')
