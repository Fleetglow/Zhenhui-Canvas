"""Exercise disk cleanup against disposable asset files and real API routes."""
import asyncio
import os
import sys
import time
from pathlib import Path
from unittest.mock import AsyncMock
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
from utils.config import AppConfig

DISK = '/api/storage/disk-space'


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
