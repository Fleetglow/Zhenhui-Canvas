"""Exercise disk cleanup against disposable asset files and real API routes."""
import asyncio
import json
import os
import stat
import sys
import time
from base64 import b64encode
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock
from zipfile import ZipFile

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from routes import conversations, projects, storage, upstream
from services.assets import AssetService
from services.conversations import ConversationService
from services.history import HistoryService
from services.index import ProjectIndex
from services.jobs import JobService
from services.persistence import JobPersistence
from services.settings import SettingsService
from services.sse import SSEService
from services.storage import StorageService
from services.templates import TemplateService
from services.upstream import UpstreamService
from state import RuntimeState
from utils.backup_encryption import PORTABLE_SETTINGS_NAME, encrypt_backup_settings
from utils.config import AppConfig

DISK = '/api/storage/disk-space'
PROJECT_BACKUP = {'includeConfig': 'false', 'includeProject': 'true'}
CONFIG_BACKUP = {'includeConfig': 'true', 'includeProject': 'false'}


@pytest.fixture
def disk_app(tmp_path):
    app = FastAPI()
    config = AppConfig.load(tmp_path)
    runtime = RuntimeState()
    index = ProjectIndex(config, runtime)
    sse = SSEService(runtime)
    settings = SettingsService(config, runtime)
    templates = TemplateService(config, index)
    assets = AssetService(config, index, templates)
    history = HistoryService(config, index)
    chats = ConversationService(config, history)
    remote = UpstreamService(app, assets, config, settings)
    jobs = JobService(assets, config, JobPersistence(config, runtime, index), runtime, settings, remote, chats)
    store = StorageService(config, index, jobs, settings, sse, templates)
    app.state.reserved_job_slots = runtime.reserved_job_slots
    app.include_router(storage.build_router(config, runtime, store, templates, remote, assets.thumbnails, history))
    app.include_router(projects.build_router(assets, index, runtime, sse, history))
    app.include_router(conversations.build_router(chats, runtime, config, settings, remote))
    app.include_router(upstream.build_router(app, config, settings, remote))
    return app, remote, store


def old_image(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new('RGB', (1, 1)).save(path)
    stamp = time.time() - 3 * 86400
    os.utime(path, (stamp, stamp))
    return path


def category_snapshot(client, name):
    snapshot = client.get(DISK).json()
    return snapshot['dataDir'], next(item for item in snapshot['categories'] if item['id'] == name)


def clean(client, name, data_dir, revision):
    return client.post(f'{DISK}/cleanup', json={
        'category': name, 'dataDir': data_dir, 'revision': revision,
    })


def asset_urls(client, category):
    response = client.get(f'{DISK}/assets', params={'category': category, 'period': 'all'})
    assert response.is_success
    return {item['url'] for item in response.json()['items']}


def test_desktop_deleting_the_last_canvas_with_its_workspace_leaves_empty_home(disk_app):
    app, _, store = disk_app
    store.config.desktop = True
    with TestClient(app) as client:
        workspace = client.post('/api/workspaces', json={'name': 'Temporary project'}).json()
        assert client.post('/api/projects', json={'workspaceId': workspace['id']}).is_success
        assert client.delete(f'/api/workspaces/{workspace["id"]}', params={'project_action': 'delete'}).is_success
        index = client.get('/api/projects').json()
        assert index['projects'] == []
        assert index['activeProjectId'] is None
        assert index['workspaces'][0]['projectIds'] == []


def test_visible_conversation_results_and_refs_are_in_use(disk_app, tmp_path):
    app, _, _ = disk_app
    with TestClient(app) as client:
        chat = client.post('/api/conversations', json={'title': 'Images'}).json()
        base = f'conversations/{chat["id"]}/assets'
        urls = {f'/api/{base}/output/result.png', f'/api/{base}/input/ref.png'}
        result, ref = (f'/api/{base}/{part}' for part in ('output/result.png', 'input/ref.png'))
        for url in urls:
            old_image(tmp_path / url.removeprefix('/api/'))
        old_image(tmp_path / 'assets/output/canvas-result.png')
        projects = client.get('/api/projects').json()
        canvas = f'/api/projects/{projects["activeProjectId"]}'
        canvas_payload = client.get(canvas).json()
        canvas_payload['generationLogs'] = [{'id': 'log', 'outputs': [{'url': '/api/assets/output/canvas-result.png'}]}]
        assert client.put(canvas, json=canvas_payload).is_success
        chat['generationLogs'] = [{'id': 'log', 'outputs': [{'url': result}], 'refs': [{'url': ref}]}]
        assert client.put(f'/api/conversations/{chat["id"]}', json=chat).is_success
        assert asset_urls(client, 'unused') == {'/api/assets/output/canvas-result.png'}
        assert asset_urls(client, 'in-use') == urls


@pytest.mark.parametrize('legacy_trash', [False, True])
def test_keep_assets_survives_emptying_trash_and_taking_backup(disk_app, tmp_path, legacy_trash):
    app, _, store = disk_app
    with TestClient(app) as client:
        index = client.get('/api/projects').json()
        canvas = client.post('/api/projects', json={'workspaceId': index['defaultWorkspaceId']}).json()
        canvas_url = f'/api/projects/{canvas["id"]}'
        canvas_asset = old_image(tmp_path / 'assets/output/kept.png')
        canvas_payload = client.get(canvas_url).json()
        canvas_payload['generationLogs'] = [{'id': 'kept', 'outputs': [{'url': '/api/assets/output/kept.png'}]}]
        assert client.put(canvas_url, json=canvas_payload).is_success
        assert client.delete(canvas_url, params={'delete_assets': 'false'}).is_success

        chat = client.post('/api/conversations', json={'title': 'Keep images'}).json()
        chat_url = f'/api/conversations/{chat["id"]}'
        chat_asset = old_image(tmp_path / f'conversations/{chat["id"]}/assets/input/kept.png')
        assert client.delete(chat_url, params={'delete_assets': 'false'}).is_success

        orphan = old_image(tmp_path / 'assets/output/unrelated.png')
        data_dir, trash = category_snapshot(client, 'trash')
        _, orphans = category_snapshot(client, 'orphans')
        if legacy_trash:
            # Older versions left the only record of kept canvas assets in the trashed canvas.
            (tmp_path / 'assets/retained.json').unlink()
            response = client.post(f'{DISK}/cleanup', json={
                'category': 'safe', 'dataDir': data_dir,
                'revisions': {'trash': trash['revision'], 'orphans': orphans['revision']},
            })
            assert response.is_success
        else:
            assert clean(client, 'trash', data_dir, trash['revision']).is_success
            assert clean(client, 'orphans', data_dir, orphans['revision']).is_success
        assert not orphan.exists()
        assert canvas_asset.exists() and chat_asset.exists()
        assert asset_urls(client, 'unused') == {
            '/api/assets/output/kept.png',
            f'/api/conversations/{chat["id"]}/assets/input/kept.png',
        }
        backup = store.create_backup(False, True)
        with ZipFile(backup) as archive:
            assert 'zhenhui-canvas-backup/assets/retained.json' in archive.namelist()
        options = {'includeConfig': 'false', 'includeProject': 'true'}
        assert client.post('/api/storage/import', params=options, content=backup.read_bytes()).is_success
        _, orphans = category_snapshot(client, 'orphans')
        assert orphans['files'] == 0
        assert canvas_asset.exists() and chat_asset.exists()


def export_backup(client, monkeypatch, target, options, **kwargs):
    monkeypatch.setattr('tkinter.Tk', MagicMock())
    monkeypatch.setattr('tkinter.filedialog.asksaveasfilename', lambda **_: str(target))
    response = client.post('/api/storage/export', params=options, **kwargs)
    assert response.is_success, response.text
    return target.read_bytes()


@pytest.mark.skipif(os.name != 'posix', reason='requires POSIX file permissions')
@pytest.mark.parametrize('previous_mode, expected', [(None, 0o600), (0o400, 0o400), (0o600, 0o600)])
def test_export_does_not_broaden_backup_permissions(disk_app, tmp_path, monkeypatch, previous_mode, expected):
    app, _, _ = disk_app
    target = tmp_path / 'project.zip'
    if previous_mode is not None:
        target.touch()
        target.chmod(previous_mode)
    previous_umask = os.umask(0o022)
    try:
        with TestClient(app) as client:
            export_backup(client, monkeypatch, target, PROJECT_BACKUP)
    finally:
        os.umask(previous_umask)
    assert stat.S_IMODE(target.stat().st_mode) == expected


def test_exported_png_can_be_imported_even_when_highly_compressible(disk_app, tmp_path, monkeypatch):
    app, _, _ = disk_app
    asset = tmp_path / 'assets/input/white.png'
    asset.parent.mkdir(parents=True)
    Image.new('RGB', (4096, 4096), 'white').save(asset)
    expected = asset.read_bytes()
    with TestClient(app) as client:
        packet = export_backup(client, monkeypatch, tmp_path / 'project.zip', PROJECT_BACKUP)
        asset.unlink()
        response = client.post('/api/storage/import', params=PROJECT_BACKUP, content=packet)
        assert response.is_success, response.text
        assert asset.read_bytes() == expected


def test_export_preserves_old_canvas_retention_without_emptying_trash(disk_app, tmp_path, monkeypatch):
    app, _, _ = disk_app
    asset = old_image(tmp_path / 'assets/input/kept.png')
    url = '/api/assets/input/kept.png'
    with TestClient(app) as client:
        index = client.get('/api/projects').json()
        canvas = client.post('/api/projects', json={'workspaceId': index['defaultWorkspaceId']}).json()
        canvas_url = f'/api/projects/{canvas["id"]}'
        payload = client.get(canvas_url).json()
        payload['generationLogs'] = [{'id': 'log', 'refs': [{'url': url}]}]
        assert client.put(canvas_url, json=payload).is_success
        assert client.delete(canvas_url, params={'delete_assets': 'false'}).is_success
        manifest = tmp_path / 'assets/retained.json'
        manifest.unlink()
        packet = export_backup(client, monkeypatch, tmp_path / 'project.zip', PROJECT_BACKUP)
        assert not manifest.exists()
        data_dir, trash = category_snapshot(client, 'trash')
        assert clean(client, 'trash', data_dir, trash['revision']).is_success
        manifest.unlink()
        assert client.post('/api/storage/import', params=PROJECT_BACKUP, content=packet).is_success
        assert asset.is_file()
        stamp = time.time() - 3 * 86400
        os.utime(asset, (stamp, stamp))
        assert url in asset_urls(client, 'unused')
        assert category_snapshot(client, 'orphans')[1]['files'] == 0


@pytest.mark.parametrize('fail_import', [False, True])
def test_template_trash_survives_import_and_rollback(disk_app, tmp_path, monkeypatch, fail_import):
    app, _, store = disk_app
    incoming_asset = old_image(tmp_path / 'templates/assets/incoming.png')
    with TestClient(app) as client:
        packet = export_backup(client, monkeypatch, tmp_path / 'project.zip', PROJECT_BACKUP)
        incoming_asset.unlink()
        local_asset = old_image(tmp_path / 'templates/assets/local.png')
        trash = old_image(tmp_path / 'templates/trash/assets/previous.png')
        expected = trash.read_bytes()
        if fail_import:
            history = store._history_service()
            restore_state = history.restore_state

            def fail_once(*args):
                monkeypatch.setattr(history, 'restore_state', restore_state)
                raise RuntimeError('test failure after directory swap')

            monkeypatch.setattr(history, 'restore_state', fail_once)
        response = client.post('/api/storage/import', params=PROJECT_BACKUP, content=packet)
        assert response.status_code == (500 if fail_import else 200), response.text
        assert local_asset.exists() is fail_import
        assert incoming_asset.exists() is not fail_import
        assert trash.read_bytes() == expected


@pytest.mark.parametrize('portable', [False, True])
def test_malformed_backup_settings_do_not_rotate_rollbacks(disk_app, tmp_path, portable):
    app, _, store = disk_app
    previous = {store.create_backup(True, False) for _ in range(3)}
    before = store.config.settings_file.read_bytes() if store.config.settings_file.exists() else None
    root = 'zhenhui-canvas-backup'
    target = tmp_path / 'invalid.zip'
    malformed = b'{"platforms":[null]}'
    password = b'fixture-backup-password'
    headers = {'X-Backup-Password': b64encode(password).decode()} if portable else {}
    with ZipFile(target, 'w') as archive:
        archive.writestr(f'{root}/manifest.json', json.dumps({'version': 3 if portable else 2}))
        if portable:
            archive.writestr(f'{root}/{PORTABLE_SETTINGS_NAME}', encrypt_backup_settings(malformed, password))
        else:
            archive.writestr(f'{root}/settings.json', malformed)

    with TestClient(app) as client:
        response = client.post('/api/storage/import', params=CONFIG_BACKUP, content=target.read_bytes(), headers=headers)
    assert response.status_code == 400, response.text
    assert set(store.config.backup_dir.glob('backup-*.zip')) == previous
    assert (store.config.settings_file.read_bytes() if store.config.settings_file.exists() else None) == before


def test_inspiration_preferences_travel_with_configuration(disk_app, tmp_path, monkeypatch):
    app, _, store = disk_app
    inspiration = {
        'favorites': {'builtin': ['sample'], 'skills': []},
        'sources': [{'id': 'source-a', 'name': '收藏来源', 'enabled': False},
                    {'id': 'source-b', 'enabled': True}],
    }
    with TestClient(app) as client:
        password = '测试用备份密码不用于生产123'
        packet = export_backup(client, monkeypatch, tmp_path / 'config.zip', CONFIG_BACKUP,
                               json={'inspiration': inspiration, 'backupPassword': password})
        headers = {'X-Backup-Password': b64encode(password.encode()).decode()}
        response = client.post('/api/storage/import', params=CONFIG_BACKUP, content=packet, headers=headers)
        assert response.is_success, response.text
        assert response.json().get('inspiration') == inspiration
        old_packet = store.create_backup(True, False).read_bytes()
        response = client.post('/api/storage/import', params=CONFIG_BACKUP, content=old_packet)
        assert response.is_success, response.text
        assert 'inspiration' not in response.json()


def test_configuration_backup_restores_keys_in_another_local_protection_scope(disk_app, tmp_path, monkeypatch):
    app, _, store = disk_app

    def no_dpapi(*args, **kwargs):
        raise OSError('use separate legacy key files to simulate different local protection scopes')

    monkeypatch.setattr('utils.encryption._dpapi_crypt', no_dpapi)
    source_keys = ['fixture-source-platform', 'fixture-source-group', 'fixture-source-model']
    settings = store.settings
    store.config.app_config_dir = tmp_path / 'source-account'
    settings._write_settings(settings.normalize_settings({'platforms': [{
        'id': 'supplier', 'baseURL': 'https://supplier.example.invalid', 'apiKey': source_keys[0],
        'groups': [{'id': 'group', 'textModels': ['text'], 'apiKey': source_keys[1]}],
        'modelSettings': {'text': {'apiKey': source_keys[2]}},
    }]}))
    source_bytes = store.config.settings_file.read_bytes()
    password = ' 测试用备份密码不用于生产123 '
    with TestClient(app) as client:
        target = tmp_path / 'cross-machine.zip'
        packet = export_backup(client, monkeypatch, target, CONFIG_BACKUP, json={'backupPassword': password})
        with ZipFile(target) as archive:
            for name in archive.namelist():
                content = archive.read(name)
                assert not any(key.encode() in content for key in (*source_keys, password))
            assert 'zhenhui-canvas-backup/settings.json' not in archive.namelist()

        store.config.app_config_dir = tmp_path / 'destination-account'
        settings._write_settings(settings.normalize_settings({'platforms': [{
            'id': 'supplier', 'baseURL': 'https://supplier.example.invalid', 'apiKey': 'fixture-destination',
        }]}))
        before_import = store.config.settings_file.read_bytes()
        for attempt in (None, '错误的备份密码不用于生产123'):
            headers = {'X-Backup-Password': b64encode(attempt.encode()).decode()} if attempt else {}
            response = client.post('/api/storage/import', params=CONFIG_BACKUP, content=packet, headers=headers)
            assert response.status_code == 400
            assert response.headers['X-Backup-Password-Required'] == '1'
            assert store.config.settings_file.read_bytes() == before_import
            assert not store.config.backup_dir.exists()
        headers = {'X-Backup-Password': b64encode(password.encode()).decode()}
        response = client.post('/api/storage/import', params=CONFIG_BACKUP, content=packet, headers=headers)
        assert response.is_success, response.text
        restored = settings.load_settings()['platforms'][0]
        assert [restored['apiKey'], restored['groups'][0]['apiKey'], restored['modelSettings']['text']['apiKey']] == source_keys
        restored_bytes = store.config.settings_file.read_bytes()
        assert restored_bytes != source_bytes
        assert not any(key.encode() in restored_bytes for key in source_keys)


def test_thumbnail_cleanup_rejects_missing_or_stale_confirmation(disk_app, tmp_path):
    app, _, _ = disk_app
    cache = tmp_path / 'thumbnail-cache'
    first = old_image(cache / f'{"a" * 64}.{"b" * 64}.256.png')
    with TestClient(app) as client:
        data_dir, thumbnails = category_snapshot(client, 'thumbnails')
        second = old_image(cache / f'{"a" * 64}.{"c" * 64}.512.png')
        assert clean(client, 'thumbnails', data_dir, '').status_code == 409
        assert clean(client, 'thumbnails', data_dir, thumbnails['revision']).status_code == 409
        assert first.exists() and second.exists()
        _, thumbnails = category_snapshot(client, 'thumbnails')
        response = clean(client, 'thumbnails', data_dir, thumbnails['revision'])
        assert response.is_success and response.json()['deletedFiles'] == 2
        assert not first.exists() and not second.exists()


@pytest.mark.parametrize('route', ['/api/generate/text', '/api/image-to-text'])
def test_local_reference_reads_block_cleanup_until_conversion_finishes(disk_app, tmp_path, monkeypatch, route):
    app, remote, _ = disk_app
    paths = [old_image(tmp_path / f'assets/input/{name}.png') for name in ('one', 'two')]
    urls = [f'/api/assets/input/{path.name}' for path in paths]
    monkeypatch.setattr(remote, 'resolve_text_platform', lambda *_: {})
    monkeypatch.setattr(remote, 'request_openai_vision', AsyncMock(return_value='Result'))
    convert = remote.convert_reference_to_data_url

    async def verify():
        first_done = asyncio.Event()
        proceed = asyncio.Event()

        async def convert_with_pause(url, **kwargs):
            if url == urls[1]:
                first_done.set()
                await proceed.wait()
            return await convert(url, **kwargs)

        monkeypatch.setattr(remote, 'convert_reference_to_data_url', convert_with_pause)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            snapshot = (await client.get(DISK)).json()
            category = next(item for item in snapshot['categories'] if item['id'] == 'orphans')
            cleanup = {'category': 'orphans', 'dataDir': snapshot['dataDir'], 'revision': category['revision']}
            inference = {'platformId': 'local', 'model': 'vision', 'prompt': 'Read', 'imageUrls': urls}
            task = asyncio.create_task(client.post(route, json=inference))
            try:
                await asyncio.wait_for(first_done.wait(), timeout=3)
                attempt = await client.post(f'{DISK}/cleanup', json=cleanup)
                assert attempt.status_code == 409
                assert all(path.exists() for path in paths)
            finally:
                proceed.set()
                result = await task
            assert result.json() == {'success': True, 'text': 'Result'}
            assert (await client.post(f'{DISK}/cleanup', json=cleanup)).json()['deletedFiles'] == 2

    asyncio.run(verify())
