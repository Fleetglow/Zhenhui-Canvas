"""Offline regressions for public inspiration catalog and media routes."""
import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from routes.inspiration import build_router
from services.inspiration_sources import ACTIVE_SOURCES, LEADER_CDN, decode_catalog

SOURCE = ACTIVE_SOURCES['leader-image']
CASE = 'leader-image:demo'
IMAGE = f'{LEADER_CDN}/image_prompt/imgs_src/d/demo/cover.png'


def test_valid_empty_public_catalog_can_replace_previous_content():
    header = ['uuid', 'public', 'title', 'imgs']
    assert decode_catalog(SOURCE, json.dumps([header]).encode()) == []
    assert decode_catalog(SOURCE, json.dumps([header, ['demo', False, 'private', []]]).encode()) == []
    for invalid in ([], [['unexpected']], [header, ['demo', 'false', 'private', []]]):
        with pytest.raises(ValueError):
            decode_catalog(SOURCE, json.dumps(invalid).encode())


def test_media_version_and_absent_prompt_are_distinct_from_transient_errors():
    async def scenario():
        status = 404
        calls = []

        def upstream(request):
            calls.append(str(request.url))
            return httpx.Response(status)

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as media_client:
            library = SimpleNamespace(items=lambda source: {'items': [], 'version': 17},
                                      image_url=lambda item: IMAGE, thumbnail_client=media_client)
            app = FastAPI()
            app.include_router(build_router(library))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                for kind in ('preview', 'thumbnail', 'prompt'):
                    assert (await client.get(f'/api/inspiration/{kind}/{CASE}?v=16')).status_code == 409
                assert not calls
                url = f'/api/inspiration/prompt/{CASE}?v=17'
                assert (await client.get(url)).status_code == 404
                status = 503
                assert (await client.get(url)).status_code == 502
                assert calls == [f'{LEADER_CDN}/image_prompt/imgs_src/d/demo/meta.json'] * 2

    asyncio.run(scenario())
