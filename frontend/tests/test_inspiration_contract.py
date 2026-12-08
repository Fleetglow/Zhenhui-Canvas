"""Offline regressions for public inspiration catalog and media routes."""
import asyncio
import json
import sys
from html import escape
from pathlib import Path
from time import time
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from routes.inspiration import build_router
from services import inspiration_library
from services.inspiration_gaoding import GAODING_SOURCE, explore_item, load_explore_category
from services.inspiration_sources import ACTIVE_SOURCES, LEADER_CDN, decode_catalog, load_source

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


def test_unchanged_sync_keeps_catalog_version_and_advances_checked_at(tmp_path, monkeypatch):
    async def scenario():
        rows = [{'id': f'{GAODING_SOURCE}:123', 'title': '示例'}]

        async def load_source(client, source, etag):
            return [dict(row) for row in rows], 'new-etag'

        monkeypatch.setattr(inspiration_library, 'load_source', load_source)
        library = inspiration_library.InspirationLibrary(SimpleNamespace(data_dir=tmp_path))
        try:
            library._use_current_dir()
            library.results[GAODING_SOURCE] = {
                'items': [dict(row) for row in rows], 'schema': inspiration_library.CATALOG_SCHEMA,
                'checkedAt': 1, 'updatedAt': 1, 'version': 17,
            }
            await library._refresh(None, GAODING_SOURCE)
            result = library.results[GAODING_SOURCE]
            assert result['version'] == 17
            assert result['updatedAt'] == 1
            assert result['checkedAt'] > 1
            assert result['etag'] == 'new-etag'
            rows[0]['title'] = '更新后的示例'
            await library._refresh(None, GAODING_SOURCE)
            assert library.items(GAODING_SOURCE)['version'] > 17
            assert library.items(GAODING_SOURCE)['items'] == rows
        finally:
            await library.thumbnail_client.aclose()

    asyncio.run(scenario())


@pytest.mark.parametrize('indexed', [False, True])
def test_gaoding_sync_reads_public_cases_from_flat_or_split_sitemap(indexed):
    origin = 'https://www.gaoding.art'
    namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9'

    def entries(*ids):
        rows = ''.join(f'<url><loc>{origin}/inspirations/{key}</loc></url>' for key in ids)
        return f'<urlset xmlns="{namespace}">{rows}</urlset>'

    index = f'''<sitemapindex xmlns="{namespace}">
      <sitemap><loc>{origin}/sitemap/inspirations-0001.xml</loc></sitemap>
      <sitemap><loc>{origin}/sitemap/inspirations-0002.xml</loc></sitemap>
    </sitemapindex>'''
    pages = {
        '/sitemap/inspirations.xml': index if indexed else entries(123, 456),
        '/sitemap/inspirations-0001.xml': entries(123),
        '/sitemap/inspirations-0002.xml': entries(456),
    }

    def upstream(request):
        if request.method == 'POST' and request.url.path == '/api/v3/cp/recommend-contents/general':
            return httpx.Response(200, json=[])
        return httpx.Response(200, text=pages[request.url.path])

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
            items, _ = await load_source(client, ACTIVE_SOURCES[GAODING_SOURCE], '')
            assert [row['id'] for row in items] == ['gaoding-ai:456', 'gaoding-ai:123']

    asyncio.run(scenario())


@pytest.mark.parametrize('bad_entry', ['<sitemap/>', '<sitemap><loc/></sitemap>', '<sitemap><loc> </loc></sitemap>'])
def test_gaoding_sync_rejects_an_incomplete_index(bad_entry):
    index = f'''<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>https://www.gaoding.art/sitemap/inspirations-0001.xml</loc></sitemap>
      {bad_entry}
    </sitemapindex>'''

    def upstream(request):
        assert request.url.path == '/sitemap/inspirations.xml'
        return httpx.Response(200, text=index)

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
            with pytest.raises(ValueError, match='目录分卷地址无效'):
                await load_source(client, ACTIVE_SOURCES[GAODING_SOURCE], '')

    asyncio.run(scenario())


def test_gaoding_catalog_only_includes_public_inputs_and_exact_public_template():
    cover = 'https://gd-cms.dancf.com/gd-cms/cover.png'
    reference = 'https://gaoding-market.dancf.com/market-operations/ref.png'
    row = {'id': 123, 'preview': {'url': cover}, 'ai_info': {
        'relate_template_id': 456, 'input_field_values': [
            {'type': 'text', 'key': 'prompt', 'value': '仅在公开时显示'},
            {'type': 'image', 'value': cover}, {'type': 'image', 'value': reference},
        ],
    }}
    public = explore_item({**row, 'ugc_permission': {'show_input': True}}, {'456'})
    assert public['post'] == {'prompt': '仅在公开时显示', 'references': [reference]}
    hidden = explore_item({**row, 'ugc_permission': {'show_input': False}}, {'456'})
    assert hidden['post'] == {'prompt': '', 'references': []}
    assert 'prompt_template' not in hidden
    assert 'prompt_template' not in explore_item(row, {'457'})
    legacy = explore_item(row, {'456'})
    assert legacy['prompt_template'] == '456' and legacy['post'] == hidden['post']


def test_gaoding_catalog_prompt_and_reference_routes_keep_case_inputs_separate():
    async def scenario():
        cover = 'https://gd-cms.dancf.com/gd-cms/cover.png'
        refs = [f'https://gd-cms.dancf.com/gd-cms/ref-{index}.png' for index in range(2)]
        row = {'id': f'{GAODING_SOURCE}:123', 'image': cover, 'title': '示例', 'author': '', 'tags': ['精选']}
        public = {**row, 'post': {'prompt': '示例提示词', 'references': refs}}
        legacy = {**row, 'id': f'{GAODING_SOURCE}:456', 'prompt_template': '789',
                  'post': {'prompt': '', 'references': []}}
        visits = []

        def upstream(request):
            url = str(request.url)
            visits.append(url)
            if url == 'https://www.gaoding.art/inspirations/789':
                detail = {'id': '789', 'prompt': '公开原模板提示词', 'originalImages': [refs[0]]}
                context = escape(json.dumps({'templateDetail': detail}), quote=True)
                return httpx.Response(200, text=f'<div contextdata="{context}"></div>')
            if url in refs:
                return httpx.Response(200, content=b'\x89PNG\r\n\x1a\n' + bytes([refs.index(url)]))
            return httpx.Response(404)

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as media_client:
            catalog = {'version': 17, 'items': [public, legacy]}
            library = SimpleNamespace(items=lambda source: catalog, thumbnail_client=media_client)
            app = FastAPI()
            app.include_router(build_router(library))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                listing = await client.get(f'/api/inspiration/items?source={GAODING_SOURCE}')
                first, second = listing.json()['items']
                assert first['prompt'] == '示例提示词' and first['referenceCount'] == 2
                assert 'referenceCount' not in second
                assert all(ref not in listing.text for ref in refs)
                assert not visits
                prompt = '/api/inspiration/prompt/'
                reference = '/api/inspiration/reference/'
                detail = (await client.get(f"{prompt}{public['id']}?v=17")).json()
                assert detail['referenceCount'] == 2
                assert detail['referenceVersion'] == first['referenceVersion']
                image_url = f"{reference}{public['id']}?v=17&image=1&ref={detail['referenceVersion']}"
                image = await client.get(image_url)
                assert image.headers['content-type'] == 'image/png' and image.content.endswith(b'\x01')
                public['post']['references'] = refs[::-1]
                assert (await client.get(image_url)).status_code == 409
                recovered = (await client.get(f"{prompt}{legacy['id']}?v=17")).json()
                assert recovered['prompt'] == '公开原模板提示词' and recovered['referenceCount'] == 0
                assert recovered['promptSource'] == 'https://www.gaoding.art/inspirations/789'
                assert (await client.get(f"{reference}{legacy['id']}?v=17")).status_code == 404
                assert visits == [refs[1], recovered['promptSource']]

    asyncio.run(scenario())


def test_gaoding_explore_rejects_changed_row_shape_but_accepts_empty_page():
    async def scenario():
        rows = []
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json=rows))) as client:
            assert [item async for item in load_explore_category(client, 6314007, set())] == []
            rows.append({'id': 123, 'preview': {'image_url': 'https://gd-cms.dancf.com/gd-cms/cover.png'}})
            with pytest.raises(ValueError, match='条目格式已变化'):
                _ = [item async for item in load_explore_category(client, 6314007, set())]

    asyncio.run(scenario())


def test_expired_gaoding_explore_media_is_refreshed_and_transient_errors_are_retryable():
    async def scenario():
        cover = 'https://gd-cms.dancf.com/gd-cms/cover.png'
        signed = 'https://gd-filems.dancf.com/123/presigned/image.png?auth_key={}-' + 'a' * 32 + '-0-' + 'b' * 32
        expired, fresh = (signed.format(int(time()) + offset) for offset in (-60, 300))
        row = {'id': 123, 'preview': {'url': cover}, 'ugc_permission': {'show_input': True},
               'ai_info': {'input_field_values': [{'type': 'image', 'value': expired}]}}
        case = {**explore_item(row), 'tags': ['精选']}
        requests = []
        status = 503

        def upstream(request):
            url = str(request.url)
            requests.append(url)
            if request.method == 'POST':
                updated = {**row, 'ai_info': {'input_field_values': [{'type': 'image', 'value': fresh}]}}
                return httpx.Response(200, json=[updated])
            assert url in (cover, fresh)
            return httpx.Response(status)

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as media_client:
            library = SimpleNamespace(items=lambda source: {'version': 17, 'items': [case]}, thumbnail_client=media_client)
            app = FastAPI()
            app.include_router(build_router(library))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                root = '/api/inspiration'
                listing = await client.get(f'{root}/items?source={GAODING_SOURCE}')
                assert 'referenceCount' not in listing.json()['items'][0]
                detail = (await client.get(f"{root}/prompt/{case['id']}?v=17")).json()
                assert detail['referenceCount'] == 1
                for kind in ('reference', 'thumbnail', 'preview'):
                    response = await client.get(f"{root}/{kind}/{case['id']}?v=17&ref={detail['referenceVersion']}")
                    assert response.status_code == 502
                status = 404
                assert (await client.get(f"{root}/preview/{case['id']}?v=17")).status_code == 404
                assert requests.count('https://www.gaoding.art/api/v3/cp/recommend-contents/general') == 1
                assert fresh in requests and expired not in requests

    asyncio.run(scenario())


def test_duplicate_thumbnail_details_do_not_block_another_case():
    async def scenario():
        first_started, release_first = asyncio.Event(), asyncio.Event()
        cover = 'https://gd-cms.dancf.com/gd-cms/cover.png'
        visits = []

        async def upstream(request):
            key = request.url.path.rsplit('/', 1)[-1]
            if key == 'cover.png':
                return httpx.Response(404)
            visits.append(key)
            if key == '123':
                first_started.set()
                await release_first.wait()
            context = escape(json.dumps({'templateDetail': {'id': key, 'resultImage': cover}}), quote=True)
            return httpx.Response(200, text=f'<div contextdata="{context}"></div>')

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as media_client:
            rows = [{'id': f'{GAODING_SOURCE}:{key}', 'tags': []} for key in ('123', '456')]
            library = SimpleNamespace(items=lambda source: {'version': 17, 'items': rows}, thumbnail_client=media_client)
            app = FastAPI()
            app.include_router(build_router(library))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                root = '/api/inspiration/thumbnail'
                duplicates = [asyncio.create_task(client.get(f'{root}/{GAODING_SOURCE}:123')) for _ in range(5)]
                try:
                    await asyncio.wait_for(first_started.wait(), timeout=1)
                    distinct = await asyncio.wait_for(client.get(f'{root}/{GAODING_SOURCE}:456'), timeout=1)
                    assert distinct.status_code == 404 and visits == ['123', '456']
                finally:
                    release_first.set()
                    await asyncio.gather(*duplicates)
                assert visits.count('123') == 1

    asyncio.run(scenario())
