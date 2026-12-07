"""Canvas startup may omit generation logs without losing them on a save."""
import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
from fastapi import FastAPI

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from routes.projects import build_router


def project_app(path):
    index = {'activeProjectId': 'demo', 'projects': [{'id': 'demo', 'name': 'Demo'}]}
    index_service = SimpleNamespace(
        _require_indexed_project=lambda project_id: path,
        _project_path=lambda project_id: path,
        _read_index=lambda: index,
        _write_index=Mock(),
    )
    runtime = SimpleNamespace(project_subscribers=set())
    sse = SimpleNamespace(
        broadcast_project=AsyncMock(),
        _enforce_sse_limit=Mock(),
        _index_project_subscriber=Mock(),
        _unindex_project_subscriber=Mock(),
    )
    app = FastAPI()
    router = build_router(None, index_service, runtime, sse)
    app.include_router(router)
    return app, runtime, sse, router


def test_lean_canvas_saves_keep_old_logs_and_append_without_duplicates(tmp_path):
    path = tmp_path / 'project.json'
    old = {'id': 'old', 'prompt': 'older record'}
    new = {'id': 'new', 'prompt': 'new result'}
    path.write_text(json.dumps({'revision': 7, 'generationLogs': [old]}), encoding='utf-8')
    app, _, sse, _ = project_app(tmp_path)

    async def verify():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            url = '/api/projects/demo'
            lean = (await client.get(url + '?includeGenerationLogs=false')).json()
            assert lean['revision'] == 7 and 'generationLogs' not in lean
            assert (await client.get(url)).json()['generationLogs'] == [old]
            assert (await client.put(url, json=dict(lean, generationLogAdditions=[new, new]))).json()['revision'] == 8
            assert (await client.put(url, json=dict(lean, generationLogAdditions=[]))).status_code == 409
            invalid = dict(lean, revision=8, generationLogAdditions=[], generationLogs=[])
            assert (await client.put(url, json=invalid)).status_code == 422
            assert (await client.put(url, json=dict(lean, revision=8, generationLogAdditions=[new]))).is_success
            assert (await client.get(url + '/generation-logs')).json() == {'revision': 9, 'generationLogs': [new, old]}
            assert 'generationLogAdditions' not in json.loads(path.read_text(encoding='utf-8'))
            assert json.loads(sse.broadcast_project.await_args.args[0])['generationLogs'] == [new, old]
            assert (await client.put(url, json=dict(lean, revision=9, generationLogs=[old]))).is_success
            assert (await client.get(url + '/generation-logs')).json()['generationLogs'] == [old]

    asyncio.run(verify())


def test_lean_round_trip_keeps_logs_and_null_additions_are_rejected(tmp_path):
    path = tmp_path / 'project.json'
    old = {'id': 'old', 'prompt': 'keep me'}
    path.write_text(json.dumps({'revision': 7, 'generationLogs': [old]}), encoding='utf-8')
    app, _, _, _ = project_app(tmp_path)

    async def verify():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            url = '/api/projects/demo'
            lean = (await client.get(url + '?includeGenerationLogs=false')).json()
            assert (await client.put(url, json=dict(lean, generationLogAdditions=None))).status_code == 422
            assert (await client.put(url, json=lean)).json()['revision'] == 8
            assert (await client.get(url + '/generation-logs')).json() == {'revision': 8, 'generationLogs': [old]}
            assert (await client.put(url, json=dict(lean, revision=8, generationLogs=[]))).is_success
            assert (await client.get(url + '/generation-logs')).json()['generationLogs'] == []

    asyncio.run(verify())


def test_same_revision_stream_skips_initial_full_payload(tmp_path):
    (tmp_path / 'project.json').write_text(json.dumps({'revision': 7, 'generationLogs': [{'id': 'old'}]}), encoding='utf-8')
    _, runtime, _, router = project_app(tmp_path)
    endpoint = next(route.endpoint for route in router.routes if route.path == '/api/project/stream')

    async def verify():
        for revision in (None, 6, 7):
            response = await endpoint(SimpleNamespace(is_disconnected=AsyncMock(return_value=True)), projectId='demo', sinceRevision=revision)
            frames = [frame async for frame in response.body_iterator]
            if revision == 7:
                assert frames == [': up to date\n\n']
            else:
                assert json.loads(frames[0].removeprefix('data: '))['generationLogs'] == [{'id': 'old'}]
            assert not runtime.project_subscribers

    asyncio.run(verify())
