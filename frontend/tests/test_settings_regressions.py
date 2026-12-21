"""Settings regression tests using temporary files and synthetic connections."""
import asyncio
import io
import json
import sys
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from models import ModelConnectionDraft, PlatformValidationDraft
from routes.settings import build_router
from services.settings import SettingsService
from services.storage import StorageService
from services.upstream import UpstreamService
from state import RuntimeState
from upstream.adapt import model_connection, model_group


@pytest.fixture
def services(tmp_path):
    runtime = RuntimeState()
    config = SimpleNamespace(settings_file=tmp_path / 'settings.json', app_config_dir=tmp_path)
    settings = SettingsService(config, runtime)
    return settings, StorageService(config, None, None, settings, None, None), UpstreamService(None, None, config, settings)


def platform(base='https://supplier.example.invalid/v1', **fields):
    return {'id': 'supplier', 'baseURL': base, 'apiKey': 'fixture-platform', 'textModels': ['text'], **fields}


def test_public_settings_round_trip(services):
    settings, _, _ = services
    original = settings.normalize_settings({'platforms': [platform()], 'generalSettings': {'startupPage': 'chat'}})
    settings._write_settings(original)
    app = FastAPI()
    app.include_router(build_router(settings.config, settings.runtime, settings, None))
    with TestClient(app) as client:
        public = client.get('/api/settings').json()
        response = client.put('/api/settings', json=public)
    assert response.status_code == 200
    assert response.json() == public
    assert settings.load_settings()['platforms'][0]['apiKey'] == 'fixture-platform'


def import_platform(storage, source):
    packet = io.BytesIO()
    with zipfile.ZipFile(packet, 'w') as archive:
        archive.writestr('settings.json', json.dumps({'platforms': [source]}))
    with zipfile.ZipFile(packet) as archive:
        restored, undecryptable, notices = storage._prepare_import_config(archive, '', {'extracted': 0})
    storage.settings._write_settings(restored)
    return undecryptable, notices


def test_same_address_import_keeps_model_key(services):
    settings, storage, _ = services
    settings._write_settings(settings.normalize_settings({'platforms': [platform()]}))
    import_platform(storage, platform(modelSettings={'text': {'apiKey': 'fixture-model'}}))
    restored = settings.load_settings()['platforms'][0]
    assert restored['modelSettings']['text']['apiKey'] == 'fixture-model'


def test_backup_keeps_local_connection_pair(services):
    settings, storage, _ = services
    local_group = {'id': 'work', 'baseURL': 'https://work.example.invalid/v1', 'textModels': ['text']}
    installed = platform(groups=[local_group], modelSettings={'text': {'apiKey': 'fixture-local-model'}})
    settings._write_settings(settings.normalize_settings({'platforms': [installed]}))
    archived_group = {**local_group, 'baseURL': 'https://archive.example.invalid/v1'}
    _, notices = import_platform(storage, platform(groups=[archived_group],
                                                  modelSettings={'text': {'apiKey': 'fixture-archive-model'}}))
    restored = settings.load_settings()['platforms'][0]
    resolved = model_connection(restored, restored['modelSettings']['text'], model_group(restored, 'text'))
    assert (resolved['baseURL'], resolved['apiKey']) == (local_group['baseURL'], 'fixture-local-model')
    assert notices


def test_backup_reports_local_platform_key_retained_after_address_conflict(services):
    settings, storage, _ = services
    settings._write_settings(settings.normalize_settings({'platforms': [platform()]}))
    _, notices = import_platform(storage, platform('https://archive.example.invalid/v1', apiKey='fixture-archive'))
    restored = settings.load_settings()['platforms'][0]
    assert restored['baseURL'] == 'https://supplier.example.invalid/v1'
    assert restored['apiKey'] == 'fixture-platform'
    assert any('API Key' in notice and '本机' in notice for notice in notices)


def test_group_reuses_key_on_unchanged_address(services):
    settings, _, upstream = services
    group = {'id': 'work', 'baseURL': 'https://work.example.invalid', 'apiKey': 'fixture-group', 'textModels': ['text']}
    saved = settings.save_settings({'platforms': [platform(groups=[group])]})
    public = settings.public_settings(saved)
    assert settings.save_settings(public)['platforms'][0]['groups'][0]['apiKey'] == 'fixture-group'
    assert upstream.resolve_platform_validation_draft('supplier', PlatformValidationDraft(groupId='work'))[:2] == (
        'https://work.example.invalid', 'fixture-group')


def test_group_address_edit_requires_key_or_clear(services):
    settings, _, upstream = services
    group = {'id': 'work', 'apiKey': 'fixture-group', 'textModels': ['text']}
    installed = settings.save_settings({'platforms': [platform(groups=[group])]})
    edited = settings.public_settings(installed)
    address = 'https://work.example.invalid'
    edited['platforms'][0]['groups'][0]['baseURL'] = address
    with pytest.raises(HTTPException, match='重新填写'):
        settings.save_settings(edited)
    with pytest.raises(HTTPException, match='重新填写'):
        upstream.resolve_platform_validation_draft('supplier', PlatformValidationDraft(groupId='work', groupBaseURL=address))
    edited['platforms'][0]['groups'][0]['apiKey'] = ''
    saved = settings.save_settings(edited)['platforms'][0]
    assert model_connection(saved, {}, model_group(saved, 'text'))['apiKey'] == ''


def test_platform_address_change_preserves_legacy_model_connection(services):
    settings, _, upstream = services
    model_base = 'https://model.example.invalid/v1'
    installed = settings.normalize_settings({'platforms': [platform(modelSettings={'text': {'baseURL': model_base}})]})
    settings._write_settings(installed)
    draft = settings.public_settings(installed)
    edited = draft['platforms'][0]
    edited['baseURL'] = 'https://new-supplier.example.invalid/v1'
    with pytest.raises(HTTPException, match='重新填写'):
        settings.save_settings(draft)

    edited['apiKey'] = 'fixture-new-platform'
    validation = ModelConnectionDraft(model='text', modelType='text', baseURL=edited['baseURL'], apiKey=edited['apiKey'])
    assert upstream.resolve_model_validation_draft('supplier', validation)[:2] == (model_base, 'fixture-platform')
    saved = settings.save_settings(draft)['platforms'][0]
    assert saved['apiKey'] == 'fixture-new-platform'
    assert saved['modelSettings']['text']['apiKey'] == 'fixture-platform'
    assert saved['modelSettings']['text']['baseURL'] == model_base


def test_model_with_no_key_keeps_its_address_on_import(services):
    settings, storage, _ = services
    settings._write_settings(settings.normalize_settings({'platforms': [platform()]}))
    model_base = 'https://model.example.invalid/v1'
    archive = platform('https://archive.example.invalid/v1', apiKey='', textModels=['second'],
                       modelSettings={'second': {'baseURL': model_base}})
    import_platform(storage, archive)
    restored = settings.load_settings()
    saved = settings.save_settings(settings.public_settings(restored))['platforms'][0]
    resolved = model_connection(saved, saved['modelSettings']['second'], model_group(saved, 'second'))
    assert (resolved['baseURL'], resolved['apiKey']) == (model_base, '')


def test_preferred_text_requests_have_a_default_deadline(services, monkeypatch):
    settings, _, upstream = services
    candidates = settings.normalize_settings({'platforms': [platform()]})
    budgets = []

    async def request(*args):
        return 'text'

    async def wait_for(request, timeout):
        budgets.append(timeout)
        return await request

    monkeypatch.setattr(upstream, 'request_openai_text', request)
    monkeypatch.setattr(asyncio, 'wait_for', wait_for)
    assert asyncio.run(upstream.request_text_with_preferences(candidates, 'fixture')) == 'text'
    assert len(budgets) == 1 and 0 < budgets[0] <= 60
