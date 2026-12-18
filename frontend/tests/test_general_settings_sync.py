import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from routes.settings import build_router
from services.settings import SettingsService
from services.sse import SSEService
from state import RuntimeState


def test_general_settings_put_and_broadcast_share_a_revision(tmp_path):
    runtime = RuntimeState()
    config = SimpleNamespace(settings_file=tmp_path / 'settings.json', app_config_dir=tmp_path)
    settings = SettingsService(config, runtime)
    sse = SSEService(runtime)
    app = FastAPI()
    app.include_router(build_router(config, runtime, settings, sse))
    queue = asyncio.Queue()
    queue.client_id = 'other-window'
    runtime.general_settings_subscribers.add(queue)

    with TestClient(app) as client:
        initial = client.get('/api/settings/general').json()
        assert initial['initialized'] is False
        first = client.put('/api/settings/general', json={'reduceMotion': True}, headers={'X-Client-Id': 'window'})
        assert first.status_code == 200
        first_snapshot = json.loads(queue.get_nowait())
        second = client.put('/api/settings/general', json={'muteFeedback': True}, headers={'X-Client-Id': 'window'})
        assert second.status_code == 200
        second_snapshot = json.loads(queue.get_nowait())
        current = client.get('/api/settings/general').json()

    assert first_snapshot == {'settings': first.json(), 'initialized': True, 'revision': first.headers['X-Settings-Revision']}
    assert second_snapshot == current
    assert current['revision'] == second.headers['X-Settings-Revision']
    assert int(initial['revision']) < int(first_snapshot['revision']) < int(current['revision'])
    assert current['settings']['reduceMotion'] and current['settings']['muteFeedback']
