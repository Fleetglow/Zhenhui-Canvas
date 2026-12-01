import asyncio
import gzip
import io
import json
import time
from collections import OrderedDict

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from PIL import Image, ImageOps
from pydantic import BaseModel

from services.inspiration_sources import SOURCES, allowed_image_url
from utils.media import sniff_image_mime

THUMBNAIL_LIMIT = 12 * 1024 * 1024
THUMBNAIL_TTL = 6 * 60 * 60


def encode_catalog(catalog):
    items = [
        {key: row[key] for key in ('id', 'title', 'tags', 'author', 'url', 'prompt') if key in row and row[key]}
        | {'image': bool(row.get('image'))}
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
        etag = f'W/"inspiration-v1-{source}-{version}"'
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

    @router.get('/thumbnail/{item_id}')
    async def thumbnail(item_id: str):
        url = library.image_url(item_id)
        if not allowed_image_url(url):
            raise HTTPException(404, '没有可用封面')
        cached = thumbnails.get(url)
        if cached and cached[0] > time.monotonic():
            thumbnails.move_to_end(url)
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
                thumbnails[url] = time.monotonic() + (THUMBNAIL_TTL if body else 60), body
                thumbnails.move_to_end(url)
                if len(thumbnails) > 256:
                    thumbnails.popitem(last=False)
        if not body:
            raise HTTPException(404, '没有可用封面')
        return Response(body, media_type='image/webp', headers={
            'Cache-Control': f'private, max-age={THUMBNAIL_TTL}', 'X-Content-Type-Options': 'nosniff',
        })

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
