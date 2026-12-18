"""Conversation naming regressions with isolated storage and simulated model responses."""
import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from routes.conversations import build_router
from services.conversations import ConversationService
from services.upstream import UpstreamService


@pytest.fixture
def naming_client(tmp_path):
    config = SimpleNamespace(data_dir=tmp_path, settings_file=tmp_path / 'settings.json')
    upstream = UpstreamService(None, None, config, None)
    platform = dict(id='test', baseURL='https://example.invalid', apiKey='test-key', textModels=['second', 'first'])
    preferences = {'priority': [{'platformId': 'test', 'modelId': 'first'}]}
    settings = SimpleNamespace(load_settings=lambda _: {'platforms': [platform], 'modelPreferences': preferences})
    app = FastAPI()
    app.include_router(build_router(ConversationService(config), None, config, settings, upstream))
    with TestClient(app) as client:
        yield client, upstream, settings


def name_conversation(client):
    prompt = '请设计一个用于春季新品发布的简约海报，主色是浅蓝'
    created = client.post('/api/conversations', json={'prompt': prompt}).json()
    assert created['title'] == '请设计一个用于春季新品发布的简…'
    url = f"/api/conversations/{created['id']}"
    result = client.post(f'{url}/auto-title', json={'prompt': prompt})
    assert result.status_code == 200
    assert client.get(url).json() == result.json()
    assert client.post(f'{url}/auto-title', json={'prompt': prompt}).json() == {}
    return result.json()


@pytest.mark.parametrize('cause', [httpx.ConnectError, httpx.ReadTimeout, 502, 503, 504])
def test_naming_switches_to_backup_after_unavailable_primary(naming_client, monkeypatch, cause):
    client, upstream, _ = naming_client
    calls = []

    async def request(*args, json, **kwargs):
        calls.append(json['model'])
        if json['model'] == 'first':
            if isinstance(cause, int):
                return httpx.Response(cause, json={'error': {'message': 'Unavailable'}})
            raise cause('Unavailable')
        return httpx.Response(200, json={'choices': [{'message': {'content': '春季新品海报'}}]})

    monkeypatch.setattr(upstream, 'request', request)
    result = name_conversation(client)
    assert (result['title'], result['autoTitleState']) == ('春季新品海报', 'named')
    assert calls == ['first', 'second']


def test_naming_keeps_original_title_when_both_gateways_time_out(naming_client, monkeypatch):
    client, upstream, _ = naming_client
    calls = []

    async def request(*args, json, **kwargs):
        calls.append(json['model'])
        return httpx.Response(504, json={'error': {'message': 'Gateway Timeout'}})

    monkeypatch.setattr(upstream, 'request', request)
    result = name_conversation(client)
    assert result['autoTitleState'] == 'timed_out'
    assert result['title'] == '请设计一个用于春季新品发布的简…'
    assert calls == ['first', 'second']


def test_reasoning_only_response_falls_back(naming_client, monkeypatch):
    client, upstream, _ = naming_client
    calls = []

    async def request(*args, json, **kwargs):
        calls.append(json['model'])
        content = '<thinking>草稿</thinking>' if json['model'] == 'first' else '春季新品海报'
        return httpx.Response(200, json={'choices': [{'message': {'content': content}}]})

    monkeypatch.setattr(upstream, 'request', request)
    assert name_conversation(client)['title'] == '春季新品海报'
    assert calls == ['first', 'second']


def test_many_backups_do_not_divide_the_primary_budget(naming_client, monkeypatch):
    _, upstream, settings = naming_client
    data = settings.load_settings(None)
    data['platforms'][0]['textModels'].extend(f'backup-{i}' for i in range(6))
    budgets = []

    async def request(*args):
        return '标题'

    async def wait_for(request, timeout):
        budgets.append(timeout)
        return await request

    monkeypatch.setattr(upstream, 'request_openai_text', request)
    monkeypatch.setattr(asyncio, 'wait_for', wait_for)
    assert asyncio.run(upstream.request_text_with_preferences(data, '提示词', timeout=60)) == '标题'
    assert len(budgets) == 1 and 35 <= budgets[0] < 60


def test_slow_primary_cannot_use_the_backups_time_budget(naming_client, monkeypatch):
    _, upstream, settings = naming_client

    async def request(*args, json, **kwargs):
        if json['model'] == 'first':
            await asyncio.sleep(2)
            pytest.fail('The primary must time out before completing this request')
        return httpx.Response(200, json={'choices': [{'message': {'content': '备用标题'}}]})

    monkeypatch.setattr(upstream, 'request', request)
    result = asyncio.run(upstream.request_text_with_preferences(settings.load_settings(None), '提示词', timeout=0.2))
    assert result == '备用标题'
