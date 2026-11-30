"""Guard the explicitly accepted same-host migration recovery repository."""
import importlib.util
import os
from pathlib import Path
import stat
import sys

ROOT = Path('/srv/panda/backup-local')
REPOSITORY = ROOT / 'restic'
STAGING = ROOT / 'staging'
PASSWORD = Path('/etc/panda/restic-password')
spec = importlib.util.spec_from_file_location(
    'admin_files', Path(__file__).resolve().parents[1] / 'release/migrations/admin-files.py')
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)


def validate(repo, stage, password, sources):
    admin.require(os.geteuid() == 0, 'root required')
    admin.require((repo, stage, password) == (str(REPOSITORY), str(STAGING), str(PASSWORD)),
                  'use fixed administrative local backup paths')
    for path in (ROOT, REPOSITORY, STAGING):
        admin.private_directory(path)
    with admin.directory_fd(PASSWORD.parent, {0}) as fd:
        file_fd = os.open(PASSWORD.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        try:
            info = os.fstat(file_fd)
            admin.check(info, {0}, False)
            admin.require(stat.S_IMODE(info.st_mode) in (0o400, 0o600) and info.st_size > 0,
                          'private nonempty password file required')
        finally:
            os.close(file_fd)
    for source in sources:
        path = Path(source).resolve(strict=True)
        admin.require(path.is_dir() and path != ROOT and ROOT not in path.parents
                      and path not in ROOT.parents, 'backup and source directories overlap')


if __name__ == '__main__':
    try:
        admin.require(len(sys.argv) == 7, 'expected repository, stage, password and three source paths')
        validate(*sys.argv[1:4], sys.argv[4:])
    except (ValueError, OSError) as exc:
        sys.exit(f'LOCAL BACKUP BLOCKED: {type(exc).__name__}')
