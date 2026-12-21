"""Keep one backend at a time in a data directory, including after a crash."""
import errno
import sys
from pathlib import Path


DATA_LOCK_NAME = '.zhenhui-data.lock'


class DataDirectoryBusy(RuntimeError):
    pass


def lock_data_directory(directory: Path):
    # The OS releases the lock on close/exit. Never remove the file: another process
    # may already have opened it, and the new file would no longer share its lock.
    lock = (directory / DATA_LOCK_NAME).open('a+b')
    try:
        if sys.platform == 'win32':
            import msvcrt

            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        lock.close()
        if error.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
            raise DataDirectoryBusy('数据目录已由另一个网页端或桌面版使用，请先退出另一端。') from error
        raise
    return lock
