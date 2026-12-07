"""Exercise launcher failure paths without touching the running desktop app."""
import asyncio
import runpy
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'backend'))
from services.thumbnails import ThumbnailService


@pytest.fixture
def launcher(monkeypatch):
    backend = Mock(pid=456, returncode=None)
    frontend = Mock(pid=789, returncode=None)
    backend.poll.return_value = None
    frontend.poll.return_value = 7
    processes = Mock(side_effect=[backend, frontend])
    listener = Mock()
    monkeypatch.setattr(sys, 'argv', ['run.py'])
    monkeypatch.setattr('shutil.which', lambda name: name)
    monkeypatch.setattr('subprocess.check_output', listener)
    monkeypatch.setattr('subprocess.Popen', processes)
    monkeypatch.setattr('socket.create_connection', MagicMock())
    monkeypatch.setattr('time.sleep', Mock())
    return backend, processes, listener


def run_launcher():
    return runpy.run_path(str(ROOT / 'run.py'), run_name='__main__')


def test_launcher_rejects_unrelated_backend_listener(launcher):
    _, processes, listener = launcher
    listener.side_effect = ['', '', '', '', '', '',
                            'TCP 127.0.0.1:8000 0.0.0.0:0 LISTENING 123']
    with pytest.raises(SystemExit, match='8000.*123'):
        run_launcher()
    assert processes.call_count == 1


def test_launcher_reports_frontend_exit(launcher, capsys):
    _, processes, listener = launcher
    listener.side_effect = ['', '', '', '', '', '',
                            'TCP 127.0.0.1:8000 0.0.0.0:0 LISTENING 456', '']
    with pytest.raises(SystemExit, match='前端.*7'):
        run_launcher()
    assert processes.call_count == 2
    assert '后端已就绪' in capsys.readouterr().out


def test_launcher_bounds_wait_for_backend(launcher, monkeypatch):
    _, processes, listener = launcher
    listener.return_value = ''
    monkeypatch.setattr('socket.create_connection', Mock(side_effect=[ConnectionRefusedError(),
                                                                     AssertionError('仍在等待')]))
    monkeypatch.setattr('time.monotonic', Mock(side_effect=[0, 11, 121, 122, 123]))
    with pytest.raises(SystemExit, match='后端启动超时'):
        run_launcher()
    assert processes.call_count == 1


def test_launcher_waits_for_backend_shutdown_before_terminating(launcher, monkeypatch):
    backend, processes, listener = launcher
    listener.side_effect = ['', '', '', '', '', '', KeyboardInterrupt()]
    monkeypatch.setattr('socket.create_connection', Mock(side_effect=KeyboardInterrupt()))
    run_launcher()
    backend.send_signal.assert_called_once()
    backend.wait.assert_called_once()
    backend.terminate.assert_not_called()
    assert processes.call_count == 1


def test_launcher_forces_shutdown_only_after_grace_period(launcher, monkeypatch):
    backend, _, listener = launcher
    listener.side_effect = ['', '', '', '', '', '', KeyboardInterrupt()]
    monkeypatch.setattr('socket.create_connection', Mock(side_effect=KeyboardInterrupt()))
    backend.wait.side_effect = [subprocess.TimeoutExpired('backend', 15), 0]
    run_launcher()
    assert [call[0] for call in backend.method_calls if call[0] in {'send_signal', 'wait', 'kill'}] == [
        'send_signal', 'wait', 'kill', 'wait',
    ]


@pytest.mark.parametrize('invalid_metadata', ['null', '[]'])
def test_invalid_thumbnail_metadata_does_not_block_collection(tmp_path, invalid_metadata):
    cache = tmp_path / 'thumbnail-cache'
    cache.mkdir()
    thumbnail = cache / 'sample.webp'
    thumbnail.write_bytes(b'invalid thumbnail')
    metadata = cache / 'sample.webp.json'
    metadata.write_text(invalid_metadata, encoding='utf-8')

    async def collect():
        thumbnails = ThumbnailService(SimpleNamespace(data_dir=tmp_path))
        try:
            await thumbnails.collect()
        finally:
            await thumbnails.close()

    asyncio.run(collect())
    assert not thumbnail.exists()
    assert not metadata.exists()
