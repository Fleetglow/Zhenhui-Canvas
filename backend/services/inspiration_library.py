"""A cache and a shared queue for automatic and manual inspiration updates."""

import asyncio
import json
import logging
import time

import httpx

from services.inspiration_gaoding import GAODING_SOURCE
from services.inspiration_sources import ACTIVE_SOURCES as SOURCES, load_source, reference_catalog
from utils.file_utils import atomic_write_text

logger = logging.getLogger(__name__)
SYNC_INTERVAL = 6 * 60 * 60
CATALOG_SCHEMA = 6


class InspirationLibrary:
    def __init__(self, config):
        self.config = config
        self.reference = reference_catalog()
        self.thumbnail_client = httpx.AsyncClient(timeout=6, headers={'User-Agent': 'ZhenHui-Canvas'})
        self.cache_dir = None
        self.results = {}
        self.image_indexes = {}
        self.errors = {}
        self.pending = set()
        self.revision = time.time_ns() // 1_000_000
        self.worker = None

    def _use_current_dir(self):
        cache_dir = self.config.data_dir / 'inspiration'
        if self.cache_dir != cache_dir:
            self.cache_dir = cache_dir
            self.results.clear()
            self.image_indexes.clear()
            self.errors.clear()
            self.revision += 1
        return cache_dir

    def _result(self, source_id):
        if source_id in self.reference:
            return {'items': self.reference[source_id], 'version': 1}
        cache_dir = self._use_current_dir()
        if source_id not in self.results:
            try:
                result = json.loads((cache_dir / f'{source_id}.json').read_text(encoding='utf-8'))
                self.results[source_id] = result if isinstance(result.get('items'), list) else {}
            except (OSError, ValueError, AttributeError):
                self.results[source_id] = {}
        return self.results[source_id]

    def state(self):
        sources = []
        for source_id, source in SOURCES.items():
            result = self._result(source_id)
            sources.append({
                'id': source_id, 'name': source['name'], 'url': source['url'],
                'canSync': bool(source['feed']), 'syncing': source_id in self.pending,
                'updatedAt': result.get('updatedAt', 0), 'checkedAt': result.get('checkedAt', 0),
                'count': len(result.get('items', [])), 'error': self.errors.get(source_id, ''),
                'version': result.get('version', 0),
                **({'categories': source['categories']} if 'categories' in source else {}),
            })
        return {'sources': sources, 'revision': self.revision}

    def items(self, source_id):
        result = self._result(source_id)
        return {'items': result.get('items', []), 'version': result.get('version', 0)}

    def image_url(self, item_id, image_index=0):
        source_id = item_id.partition(':')[0]
        if source_id not in SOURCES:
            return ''
        rows = self._result(source_id).get('items')
        if not rows:
            return ''
        cached_rows, index = self.image_indexes.get(source_id, (None, None))
        if cached_rows is not rows:
            index = {row['id']: (row['image'], *row.get('extra_images', ())) for row in rows if row.get('image')}
            self.image_indexes[source_id] = (rows, index)
        images = index.get(item_id, ())
        return images[image_index] if 0 <= image_index < len(images) else ''

    def request_sync(self, source_id=None, *, due_only=False):
        now = int(time.time())
        for key in (source_id,) if source_id else SOURCES:
            if not SOURCES[key]['feed']:
                continue
            if due_only:
                result = self._result(key)
                if result.get('schema') == CATALOG_SCHEMA and now - result.get('checkedAt', 0) < SYNC_INTERVAL:
                    continue
            self.pending.add(key)
        if self.pending and (not self.worker or self.worker.done()):
            self.worker = asyncio.create_task(self._drain())

    async def _drain(self):
        async with httpx.AsyncClient(timeout=15, headers={'User-Agent': 'ZhenHui-Canvas'}) as client:
            while self.pending:
                batch = tuple(key for key in SOURCES if key in self.pending)[:3]
                await asyncio.gather(*(self._refresh(client, key) for key in batch))

    async def _refresh(self, client, source_id):
        cache_dir = self._use_current_dir()
        previous = self._result(source_id)
        try:
            etag = previous.get('etag', '') if previous.get('schema') == CATALOG_SCHEMA else ''
            # 稿定需要分批拉取目录分卷和分类页，给完整刷新预留时间。
            timeout = 120 if source_id == GAODING_SOURCE else 45
            items, etag = await asyncio.wait_for(load_source(client, SOURCES[source_id], etag), timeout=timeout)
            now = int(time.time())
            result = {**previous, 'checkedAt': now}
            if items is not None:
                result.update(schema=CATALOG_SCHEMA, etag=etag)
                if previous.get('schema') != CATALOG_SCHEMA or items != previous.get('items'):
                    result.update(items=items, updatedAt=now,
                                  version=max(time.time_ns() // 1_000_000, previous.get('version', 0) + 1))
            if self._use_current_dir() == cache_dir:
                await asyncio.to_thread(self._save, cache_dir, source_id, result)
                if self._use_current_dir() == cache_dir:
                    self.results[source_id] = result
                    self.errors.pop(source_id, None)
        except (httpx.HTTPStatusError, httpx.RequestError, asyncio.TimeoutError, ValueError, KeyError, IndexError, TypeError, OSError) as error:
            if self._use_current_dir() == cache_dir:
                status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
                self.errors[source_id] = f'原站返回 {status}' if status else '暂时无法更新目录'
            logger.warning('灵感来源更新失败：%s（%s）', source_id, type(error).__name__)
        finally:
            self.pending.discard(source_id)
            self.revision += 1

    @staticmethod
    def _save(cache_dir, source_id, result):
        atomic_write_text(cache_dir / f'{source_id}.json', json.dumps(result, ensure_ascii=False, separators=(',', ':')))

    async def run(self):
        try:
            while True:
                self.request_sync(due_only=True)
                await asyncio.sleep(SYNC_INTERVAL)
        finally:
            if self.worker:
                self.worker.cancel()
                await asyncio.gather(self.worker, return_exceptions=True)
            self.pending.clear()
            await self.thumbnail_client.aclose()
