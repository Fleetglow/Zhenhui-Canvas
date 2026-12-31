import asyncio
import gzip
import io
import json
import re
import time
from collections import OrderedDict
from hashlib import sha256
from weakref import WeakValueDictionary

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from PIL import Image, ImageOps
from pydantic import BaseModel

from models import InspirationPreferences
from services.inspiration_gaoding import (
    GAODING_ORIGIN, GAODING_SOURCE, gaoding_image, gaoding_image_expiry, load_detail, refresh_explore_item,
)
from services.inspiration_sources import ACTIVE_SOURCES as SOURCES, LEADER_CDN, allowed_image_url, clean
from utils.file_utils import atomic_write_text
from utils.media import sniff_image_mime

THUMBNAIL_LIMIT = 12 * 1024 * 1024
THUMBNAIL_TTL = 6 * 60 * 60


def reference_info(references):
    info = {'referenceCount': len(references)}
    if references:
        info['referenceVersion'] = sha256(json.dumps(references, separators=(',', ':')).encode()).hexdigest()
    return info


def encode_catalog(catalog):
    items = [
        {key: row[key] for key in ('id', 'title', 'tags', 'author', 'url', 'prompt', 'width', 'height') if key in row and row[key]}
        | {'image': bool(row.get('image') or row['id'].startswith(f'{GAODING_SOURCE}:'))}
        | ({'imageCount': 1 + len(row['extra_images'])} if row.get('image') and row.get('extra_images') else {})
        | ({'prompt': row['post']['prompt'], **reference_info(row['post']['references'])}
           if 'post' in row and not row.get('prompt_template')
           and not any(gaoding_image_expiry(url) for url in row['post']['references']) else {})
        for row in catalog['items']
    ]
    body = json.dumps({'items': items, 'version': catalog['version']}, ensure_ascii=False, separators=(',', ':')).encode()
    return body, gzip.compress(body, compresslevel=3, mtime=0)


def accepts_gzip(value):
    qualities = {}
    for token in value.lower().split(','):
        coding, _, params = token.strip().partition(';')
        try:
            qualities[coding.strip()] = float(params.strip().removeprefix('q=')) if params else 1
        except ValueError:
            continue
    return 0 < qualities.get('gzip', qualities.get('*', 0)) <= 1


def resize_thumbnail(body):
    with Image.open(io.BytesIO(body)) as image, io.BytesIO() as output:
        if image.width * image.height > 24_000_000:
            return None
        image.thumbnail((480, 480))
        ImageOps.exif_transpose(image, in_place=True)
        image.save(output, format='WEBP', quality=76, method=2)
        return output.getvalue()


async def read_thumbnail(client, url, validate=allowed_image_url):
    for _ in range(3):
        if not (url := validate(url)):
            return None
        async with client.stream('GET', url, follow_redirects=False) as response:
            if response.is_redirect and response.next_request:
                url = str(response.next_request.url)
                continue
            response.raise_for_status()
            body = bytearray()
            async for chunk in response.aiter_bytes():
                if len(body) + len(chunk) > THUMBNAIL_LIMIT:
                    return None
                body.extend(chunk)
            if mime := sniff_image_mime(bytes(body[:12])):
                return bytes(body), mime
            return None
    return None


async def while_connected(request, operation):
    async def wait_for_disconnect():
        while (await request.receive())['type'] != 'http.disconnect':
            pass

    tasks = (work := asyncio.create_task(operation), asyncio.create_task(wait_for_disconnect()))
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        return work.result() if work in done else Response(status_code=499)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


class SyncRequest(BaseModel):
    source: str | None = None


def build_router(library):
    router = APIRouter(prefix='/api/inspiration')
    thumbnail_slots = asyncio.Semaphore(6)
    preview_slots = asyncio.Semaphore(3)
    thumbnails = OrderedDict()
    catalogs = {}
    details = OrderedDict()
    thumbnail_detail_slots = asyncio.Semaphore(3)
    preview_detail_slots = asyncio.Semaphore(3)
    detail_locks = WeakValueDictionary()

    async def fetch_media(url, validate, slots, *, resize=False):
        async def fetch():
            async with slots:
                result = await read_thumbnail(library.thumbnail_client, url, validate)
                if not resize or not result:
                    return result
                try:
                    return await asyncio.to_thread(resize_thumbnail, result[0])
                except (OSError, ValueError, SyntaxError, EOFError, Image.DecompressionBombError):
                    return None

        try:
            return await asyncio.wait_for(fetch(), timeout=8)
        except httpx.HTTPStatusError as error:
            if error.response.status_code == 404:
                return None
            raise HTTPException(502, '原站图片暂时无法加载，请重试') from error
        except (httpx.HTTPError, asyncio.TimeoutError) as error:
            raise HTTPException(502, '原站图片暂时无法加载，请重试') from error

    @router.get('/sources')
    async def sources():
        return library.state()

    @router.get('/preferences')
    async def get_preferences():
        path = library.config.inspiration_preferences_file
        if path.is_file():
            try:
                prefs = InspirationPreferences.model_validate_json(path.read_text(encoding='utf-8'))
                return {'exists': True, **prefs.model_dump(exclude_unset=True)}
            except (OSError, ValueError):
                pass
        return {'exists': False, 'favorites': {'builtin': [], 'skills': []}, 'sources': []}

    @router.put('/preferences')
    async def put_preferences(payload: InspirationPreferences):
        data = payload.model_dump(exclude_unset=True)
        atomic_write_text(
            library.config.inspiration_preferences_file,
            json.dumps(data, ensure_ascii=False, indent=2),
        )
        return {'success': True, **data}

    @router.get('/items')
    async def items(source: str, request: Request):
        if source not in SOURCES:
            raise HTTPException(404, '找不到这个灵感来源')
        catalog = library.items(source)
        version = catalog['version']
        etag = f'W/"inspiration-v6-{source}-{version}"'
        headers = {'ETag': etag, 'Vary': 'Accept-Encoding', 'Cache-Control': 'private, no-cache'}
        tags = {tag.strip().removeprefix('W/') for tag in request.headers.get('if-none-match', '').split(',')}
        if '*' in tags or etag[2:] in tags:
            return Response(status_code=304, headers=headers)
        cached = catalogs.get(source)
        if cached is None or cached[0] != version:
            cached = version, *await asyncio.to_thread(encode_catalog, catalog)
            catalogs[source] = cached
        _, body, compressed = cached
        if len(compressed) < len(body) and accepts_gzip(request.headers.get('accept-encoding', '')):
            body = compressed
            headers['Content-Encoding'] = 'gzip'
        return Response(body, media_type='application/json', headers=headers)

    def check_media_version(item_id, v):
        source_id = item_id.partition(':')[0]
        if source_id not in SOURCES:
            raise HTTPException(404, '找不到这个灵感来源')
        if v is not None and v != library.items(source_id)['version']:
            raise HTTPException(409, '案例已更新，请重新打开预览')

    def gaoding_media_ttl(*urls):
        deadline = min((expiry for url in urls if (expiry := gaoding_image_expiry(url)) is not None), default=None)
        return THUMBNAIL_TTL if deadline is None else min(THUMBNAIL_TTL, max(0, int(deadline - time.time()) - 30))

    def media_headers(v, max_age=THUMBNAIL_TTL):
        return {
            'Cache-Control': f'private, max-age={max_age}' if v is not None and max_age else 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
        }

    async def gaoding_lookup(cache_key, loader, for_thumbnail):
        def cached_detail():
            cached = details.get(cache_key)
            if cached and cached[0] > time.monotonic():
                details.move_to_end(cache_key)
                return cached[1]
            return None

        async def fetch():
            if (cached := cached_detail()) is not None:
                return cached
            # Dedupe within each queue. A newly opened preview may overtake queued thumbnails.
            async with detail_locks.setdefault((cache_key, for_thumbnail), asyncio.Lock()):
                slots = thumbnail_detail_slots if for_thumbnail else preview_detail_slots
                async with slots:
                    if (cached := cached_detail()) is not None:
                        return cached
                    detail = await loader()
                ttl = gaoding_media_ttl(detail['cover'], *detail['references'])
                if any((expiry := gaoding_image_expiry(url)) is not None and expiry <= time.time()
                       for url in (detail['cover'], *detail['references'])):
                    raise ValueError('稿定图片签名已过期')
                details[cache_key] = time.monotonic() + ttl, detail
                details.move_to_end(cache_key)
                if len(details) > 256:
                    details.popitem(last=False)
                return detail

        try:
            return await asyncio.wait_for(fetch(), timeout=8)
        except (httpx.HTTPError, asyncio.TimeoutError, ValueError) as error:
            if isinstance(error, httpx.HTTPStatusError) and error.response.status_code == 404:
                raise HTTPException(404, '原站案例已下架') from error
            raise HTTPException(502, '稿定案例加载失败，请重试') from error

    async def gaoding_template(key, version, *, for_thumbnail=False):
        return await gaoding_lookup((version, 'template', key),
                                    lambda: load_detail(library.thumbnail_client, key), for_thumbnail)

    async def gaoding_detail(item_id, v, *, for_thumbnail=False):
        check_media_version(item_id, v)
        source, _, key = item_id.partition(':')
        catalog = library.items(GAODING_SOURCE)
        row = next((row for row in catalog['items'] if row['id'] == item_id), None)
        if source != GAODING_SOURCE or not re.fullmatch(r'[0-9]{1,20}', key) or row is None:
            raise HTTPException(404, '找不到这个案例')
        if 'post' not in row:
            detail = await gaoding_template(key, catalog['version'], for_thumbnail=for_thumbnail)
            return {**detail, 'tags': [*row['tags'], *detail['tags']]}

        def post_detail(post):
            return {**post['post'], 'cover': post['image'], 'title': post['title'], 'author': post['author'],
                    'tags': row['tags'], 'prompt_template': post.get('prompt_template')}

        detail = post_detail(row)
        if gaoding_media_ttl(detail['cover'], *detail['references']):
            return detail

        async def refresh():
            public_templates = {entry['id'].partition(':')[2] for entry in catalog['items']
                                if entry['url'].startswith(f'{GAODING_ORIGIN}/inspirations/')}
            if template := row.get('prompt_template'):
                public_templates.add(template)
            return post_detail(await refresh_explore_item(library.thumbnail_client, row, public_templates))

        return await gaoding_lookup((catalog['version'], 'post', key), refresh, for_thumbnail)

    async def reference_image(item_id, image, v, ref):
        detail = await gaoding_detail(item_id, v)
        references = detail['references']
        if references and ref != reference_info(references)['referenceVersion']:
            raise HTTPException(409, '案例参考图已更新，请重新加载')
        if not 0 <= image < len(references):
            raise HTTPException(404, '没有这张参考图')
        result = await fetch_media(references[image], gaoding_image, preview_slots)
        if not result:
            raise HTTPException(404, '没有可用参考图')
        body, mime = result
        return Response(body, media_type=mime, headers=media_headers(v, gaoding_media_ttl(references[image])))

    @router.get('/reference/{item_id}')
    async def reference(item_id: str, request: Request, image: int = 0, v: int | None = None, ref: str = ''):
        return await while_connected(request, reference_image(item_id, image, v, ref))

    async def thumbnail_image(item_id, v):
        check_media_version(item_id, v)
        gaoding = item_id.startswith(f'{GAODING_SOURCE}:')
        url = (await gaoding_detail(item_id, v, for_thumbnail=True))['cover'] if gaoding else library.image_url(item_id)
        validate = gaoding_image if gaoding else allowed_image_url
        if not validate(url):
            raise HTTPException(404, '没有可用封面')
        ttl = gaoding_media_ttl(url) if gaoding else THUMBNAIL_TTL
        cache_key = (item_id, v, url)
        cached = thumbnails.get(cache_key)
        if cached and cached[0] > time.monotonic():
            thumbnails.move_to_end(cache_key)
            body = cached[1]
        else:
            body = await fetch_media(url, validate, thumbnail_slots, resize=True)
            if (body is None and not gaoding) or (body and len(body) <= 128 * 1024):
                thumbnails[cache_key] = time.monotonic() + (ttl if body else 60), body
                thumbnails.move_to_end(cache_key)
                if len(thumbnails) > 256:
                    thumbnails.popitem(last=False)
        if not body:
            raise HTTPException(404, '没有可用封面')
        return Response(body, media_type='image/webp', headers=media_headers(v, ttl))

    @router.get('/thumbnail/{item_id}')
    async def thumbnail(item_id: str, request: Request, v: int | None = None):
        return await while_connected(request, thumbnail_image(item_id, v))

    async def preview_image(item_id, image, v):
        check_media_version(item_id, v)
        gaoding = item_id.startswith(f'{GAODING_SOURCE}:')
        if gaoding:
            url = (await gaoding_detail(item_id, v))['cover'] if image == 0 else ''
        else:
            url = library.image_url(item_id, image) if image else library.image_url(item_id)
        validate = gaoding_image if gaoding else allowed_image_url
        result = await fetch_media(url, validate, preview_slots) if validate(url) else None
        if not result:
            raise HTTPException(404, '没有可用的大图')
        body, mime = result
        return Response(body, media_type=mime, headers=media_headers(v, gaoding_media_ttl(url) if gaoding else THUMBNAIL_TTL))

    @router.get('/preview/{item_id}')
    async def preview(item_id: str, request: Request, image: int = 0, v: int | None = None):
        return await while_connected(request, preview_image(item_id, image, v))

    async def prompt_response(item_id, v):
        if item_id.startswith(f'{GAODING_SOURCE}:'):
            detail = await gaoding_detail(item_id, v)
            prompt = detail['prompt']
            prompt_source = {}
            template = detail.get('prompt_template')
            if not prompt and template and re.fullmatch(r'[0-9]{1,20}', template):
                try:
                    public_detail = await gaoding_template(template, library.items(GAODING_SOURCE)['version'])
                except HTTPException as error:
                    if error.status_code != 404:
                        raise
                else:
                    prompt = public_detail['prompt']
                    if prompt:
                        prompt_source = {'promptSource': f'{GAODING_ORIGIN}/inspirations/{template}'}
            return Response(json.dumps({
                'prompt': prompt, **reference_info(detail['references']), **prompt_source,
                'title': clean(detail['title']), 'author': clean(detail['author']),
                'tags': list(dict.fromkeys(tag for raw in detail['tags'] if (tag := clean(raw, 64))))[:20],
            }, ensure_ascii=False), media_type='application/json', headers=media_headers(v, gaoding_media_ttl(*detail['references'])))
        if not item_id.startswith('leader-image:'):
            raise HTTPException(404, '此案例未提供提示词')
        check_media_version(item_id, v)
        image = library.image_url(item_id)
        base = f'{LEADER_CDN}/image_prompt/imgs_src/'
        match = re.fullmatch(r'([a-z0-9_-])/([a-zA-Z0-9_-]+)/[^/]+', image.removeprefix(base)) if image.startswith(base) else None
        if not match:
            raise HTTPException(404, '此案例未提供提示词')
        shard, key = match.groups()
        async def load_leader_prompt():
            async with library.thumbnail_client.stream('GET', f'{base}{shard}/{key}/meta.json', follow_redirects=False) as response:
                if response.status_code == 404:
                    raise HTTPException(404, '此案例未提供提示词')
                response.raise_for_status()
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(body) + len(chunk) > 256 * 1024:
                        raise ValueError('案例详情过大')
                    body.extend(chunk)
                return json.loads(body)

        try:
            row = await asyncio.wait_for(load_leader_prompt(), timeout=8)
            if not isinstance(row, dict) or row.get('uuid') != key:
                raise ValueError('案例详情格式不匹配')
        except (httpx.HTTPError, asyncio.TimeoutError, ValueError) as error:
            raise HTTPException(502, '提示词加载失败，请重试') from error
        return Response(json.dumps({
            'prompt': clean(row.get('prompt_cn'), 50000) or clean(row.get('prompt_origin'), 50000),
        }, ensure_ascii=False), media_type='application/json', headers=media_headers(v))

    @router.get('/prompt/{item_id}')
    async def prompt(item_id: str, request: Request, v: int | None = None):
        return await while_connected(request, prompt_response(item_id, v))

    @router.post('/sync', status_code=202)
    async def sync(request: SyncRequest):
        if request.source is not None:
            if request.source not in SOURCES:
                raise HTTPException(404, '找不到这个灵感来源')
            if not SOURCES[request.source]['feed']:
                raise HTTPException(409, '此来源暂未提供可用的公开目录')
        library.request_sync(request.source)
        return library.state()

    return router
