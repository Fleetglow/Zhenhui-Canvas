"""Exercise launcher failure paths without touching the running desktop app."""
import asyncio
import io
import json
import os
import runpy
import subprocess
import sys
from pathlib import Path
from queue import Empty
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'backend'))
from services.storage import StorageService
from services.thumbnails import ThumbnailService
from utils.config import AppConfig
from utils.data_lock import DataDirectoryBusy, lock_data_directory


@pytest.fixture
def launcher(monkeypatch):
    backend = Mock(pid=456, returncode=None, stdout=io.StringIO('ZHENHUI_READY 49152\n'))
    frontend = Mock(pid=789, returncode=None)
    backend.poll.return_value = None
    frontend.poll.return_value = 7
    processes = Mock(side_effect=[backend, frontend])
    monkeypatch.setattr(sys, 'argv', ['run.py'])
    monkeypatch.setattr('shutil.which', lambda name: name)
    monkeypatch.setattr('subprocess.Popen', processes)
    monkeypatch.setattr('time.sleep', Mock())
    return backend, processes


def run_launcher():
    return runpy.run_path(str(ROOT / 'run.py'), run_name='__main__')


def test_launcher_does_not_start_frontend_without_backend_readiness(launcher):
    backend, processes = launcher
    backend.stdout = io.StringIO('backend stopped before listening\n')
    backend.poll.return_value = 1
    with pytest.raises(SystemExit, match='后端进程异常退出'):
        run_launcher()
    assert processes.call_count == 1


def test_launcher_reports_frontend_exit(launcher, capsys):
    _, processes = launcher
    with pytest.raises(SystemExit, match='前端.*7'):
        run_launcher()
    backend, frontend = processes.call_args_list
    assert backend.args[0][-2:] == ['--port', '0']
    assert frontend.kwargs['env']['ZHENHUI_BACKEND_PORT'] == '49152'
    assert '后端已就绪' in capsys.readouterr().out


def test_launcher_relays_backend_logs_to_restricted_console(launcher, monkeypatch):
    backend, processes = launcher
    backend.stdout = io.StringIO('中文日志\nZHENHUI_READY ²\nZHENHUI_READY 49152\n')
    output = io.BytesIO()
    with io.TextIOWrapper(output, encoding='ascii', newline='\n') as console, monkeypatch.context() as patch:
        patch.setattr(sys, 'stdout', console)
        with pytest.raises(SystemExit, match='前端.*7'):
            run_launcher()
        assert b'????\n' in output.getvalue()
    assert processes.call_args.kwargs['env']['ZHENHUI_BACKEND_PORT'] == '49152'


def test_macos_skills_do_not_hide_legacy_data_directory(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'darwin')
    monkeypatch.setattr(Path, 'home', classmethod(lambda cls: tmp_path))
    monkeypatch.setenv('APPDATA', str(tmp_path / 'old'))
    config_dir = tmp_path / 'Library' / 'Application Support' / 'ZhenHui Canvas'
    legacy_config = tmp_path / 'old' / 'ZhenHui Canvas'
    data = tmp_path / 'old-data'
    (config_dir / 'skills').mkdir(parents=True)
    legacy_config.mkdir(parents=True)
    data.mkdir()
    (legacy_config / 'data-location.json').write_text(json.dumps({'dataDir': str(data)}), encoding='utf-8')
    config = AppConfig.load()
    assert config.data_dir == data
    assert config.location_file == config_dir / 'data-location.json'
    config.set_data_dir(tmp_path / 'new-data')
    assert AppConfig.load().data_dir == tmp_path / 'new-data'


def test_data_directory_lock_is_exclusive_and_released(tmp_path):
    other = tmp_path / 'other'
    other.mkdir()
    command = [sys.executable, '-c', '''
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from utils.data_lock import DataDirectoryBusy, lock_data_directory
try:
    lock_data_directory(Path(sys.argv[2])).close()
except DataDirectoryBusy:
    sys.exit(3)
''', str(ROOT / 'backend')]
    with lock_data_directory(tmp_path):
        assert subprocess.run([*command, str(tmp_path)], timeout=10).returncode == 3
        assert subprocess.run([*command, str(other)], timeout=10).returncode == 0
    assert subprocess.run([*command, str(tmp_path)], timeout=10).returncode == 0


def test_desktop_reports_busy_data_directory_without_parent_closing_stdin(tmp_path):
    home = tmp_path / 'home'
    data = tmp_path / 'data'
    frontend = tmp_path / 'frontend'
    config = (home / 'Library' / 'Application Support' if sys.platform == 'darwin' else home) / 'ZhenHui Canvas'
    config.mkdir(parents=True)
    data.mkdir()
    frontend.mkdir()
    (config / 'data-location.json').write_text(json.dumps({'dataDir': str(data)}), encoding='utf-8')
    for page in ('index.html', 'canvas.html'):
        (frontend / page).touch()
    command = [sys.executable, '-c', '''
import sys
from pathlib import Path
from desktop import serve
serve.FRONTEND = Path(sys.argv[1])
raise SystemExit(serve.main())
''', str(frontend)]
    env = {**os.environ, 'APPDATA': str(home), 'HOME': str(home)}
    with lock_data_directory(data), (tmp_path / 'stderr.log').open('w+b') as stderr:
        with subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=stderr) as child:
            try:
                code = child.wait(timeout=20)
            finally:
                if child.poll() is None:
                    child.kill()
        stderr.seek(0)
        errors = stderr.read().decode('utf-8', errors='replace')
    assert code == 1, errors
    assert '数据目录已由另一个网页端或桌面版使用' in errors
    assert 'Fatal Python error' not in errors


def test_moving_storage_transfers_the_lock_and_keeps_source_contents(tmp_path, monkeypatch):
    source, target, config_dir = (tmp_path / name for name in ('source', 'target', 'config'))
    source.mkdir()
    target.mkdir()
    (source / 'marker.txt').write_text('source', encoding='utf-8')
    monkeypatch.setenv('APPDATA', str(config_dir))
    config = AppConfig.load(custom_data_dir=source)
    jobs = Mock()
    jobs.running_job_count.return_value = 0
    storage = StorageService(config, None, jobs, None, None, None)
    with storage.lock_current_directory():
        with lock_data_directory(target), pytest.raises(HTTPException) as busy:
            storage.move_data_directory(target)
        assert busy.value.status_code == 409
        assert config.data_dir == source
        storage.move_data_directory(target)
        assert config.data_dir == target
        assert (target / 'marker.txt').read_text(encoding='utf-8') == 'source'
        assert (source / 'marker.txt').is_file()
        with pytest.raises(DataDirectoryBusy):
            lock_data_directory(target)
        lock_data_directory(source).close()
    lock_data_directory(target).close()


def test_desktop_startup_keeps_the_selected_data_directory(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, 'home', classmethod(lambda cls: tmp_path))
    monkeypatch.setenv('APPDATA', str(tmp_path / 'config'))
    source = tmp_path / 'current'
    source.mkdir()
    config = AppConfig.load(custom_data_dir=source)
    store = StorageService(config, None, Mock(), None, None, None)
    with store.lock_current_directory():
        assert store.storage_layout()['hasSavedDataDir'] is False
        assert store.choose_startup_directory(source.resolve()) is False
        assert store.storage_layout()['hasSavedDataDir'] is True
    assert AppConfig.load().data_dir == source


def test_desktop_startup_can_select_existing_data_without_merging(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, 'home', classmethod(lambda cls: tmp_path))
    monkeypatch.setenv('APPDATA', str(tmp_path / 'config'))
    source, target = (tmp_path / name for name in ('current', 'existing'))
    source.mkdir()
    target.mkdir()
    (source / 'settings.json').write_text('{}', encoding='utf-8')
    index = target / 'projects.json'
    index.write_text('{"projects": [], "workspaces": []}', encoding='utf-8')
    config = AppConfig.load(custom_data_dir=source)
    jobs = Mock()
    jobs.running_job_count.return_value = 0
    store = StorageService(config, None, jobs, None, None, None)
    with store.lock_current_directory():
        with lock_data_directory(target), pytest.raises(HTTPException) as busy:
            store.choose_startup_directory(target.resolve())
        assert busy.value.status_code == 409
        assert not config.location_file.exists()
        assert store.choose_startup_directory(target.resolve()) is True
        assert config.data_dir == source
    assert AppConfig.load().data_dir == target
    assert (source / 'settings.json').is_file()
    assert not (target / 'settings.json').exists()
    assert index.read_text(encoding='utf-8') == '{"projects": [], "workspaces": []}'


@pytest.fixture
def scheduled_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, 'home', classmethod(lambda cls: tmp_path))
    monkeypatch.setattr(AppConfig, '_get_documents_dir', staticmethod(lambda: tmp_path / 'Documents'))
    monkeypatch.delenv('ZHENHUI_DESKTOP', raising=False)
    monkeypatch.setenv('APPDATA', str(tmp_path / 'config'))
    source, target = (tmp_path / name for name in ('current', 'selected'))
    source.mkdir()
    target.mkdir()
    jobs = Mock()
    jobs.running_job_count.return_value = 0
    config = AppConfig.load(custom_data_dir=source)
    config.save_data_location(source)
    return StorageService(config, None, jobs, None, None, None), source, target


@pytest.mark.parametrize('unavailable', ['busy', 'missing'])
def test_pending_directory_falls_back_and_retries_on_restart(scheduled_storage, unavailable):
    store, source, target = scheduled_storage
    (source / 'settings.json').write_text('{}', encoding='utf-8')
    with store.lock_current_directory():
        store.select_data_directory(target)
        assert store.config.data_dir == source

    def assert_original_directory_is_used():
        restarted = StorageService(AppConfig.load(), None, None, None, None, None)
        with restarted.lock_current_directory():
            layout = restarted.storage_layout()
            assert layout['dataDir'] == str(source)
            assert layout['pendingDataDir'] == str(target)
            assert layout['directorySwitchError']
            with pytest.raises(DataDirectoryBusy):
                lock_data_directory(source)

    if unavailable == 'busy':
        with lock_data_directory(target):
            assert_original_directory_is_used()
    else:
        detached = target.rename(target.with_name('detached'))
        assert_original_directory_is_used()
        assert not target.exists()
        detached.rename(target)

    restarted = StorageService(AppConfig.load(), None, None, None, None, None)
    with restarted.lock_current_directory():
        layout = restarted.storage_layout()
        assert layout['dataDir'] == str(target)
        assert layout['pendingDataDir'] is None
        assert not layout['directorySwitchError']
        assert restarted.config.settings_file == target / 'settings.json'
        with pytest.raises(DataDirectoryBusy):
            lock_data_directory(target)
        lock_data_directory(source).close()
    assert AppConfig.load().data_dir == target
    assert (source / 'settings.json').read_text(encoding='utf-8') == '{}'
    assert not (target / 'settings.json').exists()


def test_selecting_current_directory_cancels_pending_switch(scheduled_storage):
    store, source, target = scheduled_storage
    with store.lock_current_directory():
        store.select_data_directory(target)
        store.select_data_directory(source)
        assert store.storage_layout()['pendingDataDir'] is None
    restarted = StorageService(AppConfig.load(), None, None, None, None, None)
    with restarted.lock_current_directory():
        assert restarted.config.data_dir == source


def test_pending_directory_remains_visible_without_changing_current_storage(scheduled_storage):
    store, source, target = scheduled_storage
    with store.lock_current_directory():
        store.select_data_directory(target)
        layout = store.storage_layout()
        assert layout['dataDir'] == str(source)
        assert layout['pendingDataDir'] == str(target)
        assert layout['restartRequired'] is True
        assert AppConfig.load().data_dir == source


def test_launcher_bounds_wait_for_backend(launcher, monkeypatch):
    _, processes = launcher
    ready = Mock()
    ready.get.side_effect = Empty
    monkeypatch.setattr('queue.Queue', lambda: ready)
    with pytest.raises(SystemExit, match='后端启动超时'):
        run_launcher()
    assert processes.call_count == 1
    assert [call.kwargs['timeout'] for call in ready.get.call_args_list] == [10, 110]


def interrupt_startup(monkeypatch):
    ready = Mock()
    ready.get.side_effect = KeyboardInterrupt
    monkeypatch.setattr('queue.Queue', lambda: ready)


def test_launcher_waits_for_backend_shutdown_before_terminating(launcher, monkeypatch):
    backend, processes = launcher
    interrupt_startup(monkeypatch)
    run_launcher()
    backend.send_signal.assert_called_once()
    backend.wait.assert_called_once()
    backend.terminate.assert_not_called()
    assert processes.call_count == 1


def test_launcher_forces_shutdown_only_after_grace_period(launcher, monkeypatch):
    backend, _ = launcher
    interrupt_startup(monkeypatch)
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
