import asyncio
import gzip
import io
import json
import re
import time
from collections import OrderedDict

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from PIL import Image, ImageOps
from pydantic import BaseModel

from services.inspiration_sources import ACTIVE_SOURCES as SOURCES, LEADER_CDN, allowed_image_url, clean
from utils.media import sniff_image_mime

THUMBNAIL_LIMIT = 12 * 1024 * 1024
THUMBNAIL_TTL = 6 * 60 * 60


def encode_catalog(catalog):
    items = [
        {key: row[key] for key in ('id', 'title', 'tags', 'author', 'url', 'prompt', 'width', 'height') if key in row and row[key]}
        | {'image': bool(row.get('image'))}
        | ({'imageCount': 1 + len(row['extra_images'])} if row.get('image') and row.get('extra_images') else {})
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


async def read_thumbnail(client, url):
    for _ in range(3):
        if not (url := allowed_image_url(url)):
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


class SyncRequest(BaseModel):
    source: str | None = None


def build_router(library):
    router = APIRouter(prefix='/api/inspiration')
    thumbnail_slots = asyncio.Semaphore(6)
    thumbnails = OrderedDict()
    catalogs = {}

    @router.get('/sources')
    async def sources():
        return library.state()

    @router.get('/items')
    async def items(source: str, request: Request):
        if source not in SOURCES:
            raise HTTPException(404, '找不到这个灵感来源')
        catalog = library.items(source)
        version = catalog['version']
        etag = f'W/"inspiration-v3-{source}-{version}"'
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

    def media_headers(v):
        return {
            'Cache-Control': f'private, max-age={THUMBNAIL_TTL}' if v is not None else 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
        }

    @router.get('/thumbnail/{item_id}')
    async def thumbnail(item_id: str, v: int | None = None):
        check_media_version(item_id, v)
        url = library.image_url(item_id)
        if not allowed_image_url(url):
            raise HTTPException(404, '没有可用封面')
        cache_key = (item_id, v, url)
        cached = thumbnails.get(cache_key)
        if cached and cached[0] > time.monotonic():
            thumbnails.move_to_end(cache_key)
            body = cached[1]
        else:
            body = None
            try:
                async with thumbnail_slots, asyncio.timeout(8):
                    result = await read_thumbnail(library.thumbnail_client, url)
                    if result:
                        body = await asyncio.to_thread(resize_thumbnail, result[0])
            except (httpx.HTTPError, TimeoutError, OSError, ValueError, SyntaxError, EOFError, Image.DecompressionBombError):
                pass
            if body is None or len(body) <= 128 * 1024:
                thumbnails[cache_key] = time.monotonic() + (THUMBNAIL_TTL if body else 60), body
                thumbnails.move_to_end(cache_key)
                if len(thumbnails) > 256:
                    thumbnails.popitem(last=False)
        if not body:
            raise HTTPException(404, '没有可用封面')
        return Response(body, media_type='image/webp', headers=media_headers(v))

    @router.get('/preview/{item_id}')
    async def preview(item_id: str, image: int = 0, v: int | None = None):
        check_media_version(item_id, v)
        url = library.image_url(item_id, image) if image else library.image_url(item_id)
        result = None
        if allowed_image_url(url):
            try:
                async with thumbnail_slots, asyncio.timeout(8):
                    result = await read_thumbnail(library.thumbnail_client, url)
            except (httpx.HTTPError, TimeoutError):
                pass
        if not result:
            raise HTTPException(404, '没有可用的大图')
        body, mime = result
        return Response(body, media_type=mime, headers=media_headers(v))

    @router.get('/prompt/{item_id}')
    async def prompt(item_id: str, v: int | None = None):
        if not item_id.startswith('leader-image:'):
            raise HTTPException(404, '此案例未提供提示词')
        check_media_version(item_id, v)
        image = library.image_url(item_id)
        base = f'{LEADER_CDN}/image_prompt/imgs_src/'
        match = re.fullmatch(r'([a-z0-9_-])/([a-zA-Z0-9_-]+)/[^/]+', image.removeprefix(base)) if image.startswith(base) else None
        if not match:
            raise HTTPException(404, '此案例未提供提示词')
        shard, key = match.groups()
        try:
            async with asyncio.timeout(8):
                async with library.thumbnail_client.stream('GET', f'{base}{shard}/{key}/meta.json', follow_redirects=False) as response:
                    if response.status_code == 404:
                        raise HTTPException(404, '此案例未提供提示词')
                    response.raise_for_status()
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(body) + len(chunk) > 256 * 1024:
                            raise ValueError('案例详情过大')
                        body.extend(chunk)
            row = json.loads(body)
            if not isinstance(row, dict) or row.get('uuid') != key:
                raise ValueError('案例详情格式不匹配')
        except (httpx.HTTPError, TimeoutError, ValueError) as error:
            raise HTTPException(502, '提示词加载失败，请重试') from error
        return {'prompt': clean(row.get('prompt_cn'), 50000) or clean(row.get('prompt_origin'), 50000)}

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
