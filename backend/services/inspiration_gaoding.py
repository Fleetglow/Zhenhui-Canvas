"""Gaoding inspiration sitemap and anonymous Explore listings."""

import asyncio
import json
import re
from html.parser import HTMLParser
from urllib.parse import urlsplit
from xml.etree import ElementTree


GAODING_SOURCE = 'gaoding-ai'
GAODING_ORIGIN = 'https://www.gaoding.art'
CASE_URL = re.compile(r'https://www\.gaoding\.art/inspirations/([0-9]{1,20})')
SITEMAP_NS = '{http://www.sitemaps.org/schemas/sitemap/0.9}'
SITEMAP_PART_URL = re.compile(r'https://www\.gaoding\.art/sitemap/inspirations-[0-9]+\.xml')
EXPLORE_CATEGORIES = (
    ('精选', 6314007), ('商品场景图', 6285157), ('电商主图', 6698595), ('美容美妆', 6711070),
    ('数码家电', 6309671), ('形象照', 6279978), ('证件照', 6285168), ('展台背景', 6279976),
    ('营销素材', 6697585), ('详情页', 6285230), ('小红书封面', 6712508),
)
EXPLORE_ROOT = 6279975
EXPLORE_PAGE_SIZE = 60
# Keep each sync within the first three public pages per category.
EXPLORE_PAGES = range(1, 4)
IMAGE_PREFIXES = {
    'gd-cms.dancf.com': '/gd-cms/',
    'gaoding-market.dancf.com': '/market-operations/',
}
SIGNED_IMAGE_HOST = 'gd-filems.dancf.com'
SIGNED_IMAGE_PATH = re.compile(r'/[0-9]{1,20}/presigned/[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp|gif|avif|bmp)', re.I)
IMAGE_AUTH_QUERY = re.compile(r'auth_key=([0-9]{10})-[a-fA-F0-9]{32}-0-[a-fA-F0-9]{32}')


def parse_sitemap(text):
    # No DTD or custom entities are needed by the sitemap format.
    if re.search(r'<!\s*(?:DOCTYPE|ENTITY)', text, re.I):
        raise ValueError('稿定目录包含不支持的声明')
    try:
        return ElementTree.fromstring(text)
    except ElementTree.ParseError as error:
        raise ValueError('稿定目录格式已变化') from error


def sitemap_parts(root):
    if root.tag != SITEMAP_NS + 'sitemapindex':
        return ()
    rows = root.findall(SITEMAP_NS + 'sitemap')
    if not rows:
        raise ValueError('稿定目录没有分卷')
    urls = {}
    for row in rows:
        locations = row.findall(SITEMAP_NS + 'loc')
        url = (locations[0].text or '').strip() if len(locations) == 1 else ''
        if not SITEMAP_PART_URL.fullmatch(url):
            raise ValueError('稿定目录分卷地址无效')
        urls[url] = None
    return tuple(urls)


def sitemap_entries(root):
    if root.tag != SITEMAP_NS + 'urlset':
        raise ValueError('稿定目录格式已变化')
    for row in root.findall(SITEMAP_NS + 'url'):
        url = row.findtext(SITEMAP_NS + 'loc', '').strip()
        if match := CASE_URL.fullmatch(url):
            yield match[1], (url, row.findtext(SITEMAP_NS + 'lastmod', ''))


def gaoding_image(value):
    if not isinstance(value, str) or len(value) > 2000:
        return ''
    try:
        url = urlsplit(value)
        if url.scheme != 'https' or url.username is not None or url.port not in (None, 443):
            return ''
        if url.hostname == SIGNED_IMAGE_HOST:
            if SIGNED_IMAGE_PATH.fullmatch(url.path) and IMAGE_AUTH_QUERY.fullmatch(url.query):
                return url._replace(fragment='').geturl()
        elif ((prefix := IMAGE_PREFIXES.get(url.hostname)) and url.path.startswith(prefix) and not url.query
                and re.fullmatch(r'/[A-Za-z0-9_./-]+', url.path)
                and not any(part in ('.', '..') for part in url.path.split('/'))):
            return url._replace(fragment='').geturl()
    except ValueError:
        pass
    return ''


def gaoding_image_expiry(validated_url):
    # Catalog entries use unsigned URLs or the exact signed query from the public detail.
    if match := IMAGE_AUTH_QUERY.fullmatch(validated_url.partition('?')[2]):
        return int(match[1])
    return None


def explore_item(row, public_templates=()):
    if not isinstance(row, dict):
        return None
    key = str(row.get('id_str') or row.get('id', ''))
    preview = row.get('preview')
    if not re.fullmatch(r'[0-9]{1,20}', key) or not isinstance(preview, dict):
        return None
    cover = gaoding_image(preview.get('url'))
    if not cover or not re.search(r'\.(?:jpe?g|png|webp|gif|avif|bmp)$', urlsplit(cover).path, re.I):
        return None
    title = row.get('title')
    author_info = row.get('author_info')
    author = author_info.get('name') if isinstance(author_info, dict) else ''
    permission = row.get('ugc_permission')
    ai_info = row.get('ai_info')
    slots = ai_info.get('input_field_values') if isinstance(ai_info, dict) else None
    inputs = [slot for slot in slots if isinstance(slot, dict)] if (
        isinstance(slots, list) and isinstance(permission, dict) and permission.get('show_input') is True
    ) else []
    prompt = next((value.strip()[:50000] for slot in inputs
                   if slot.get('type') == 'text' and slot.get('key') in ('prompt', 'image_prompt')
                   and isinstance(value := slot.get('value'), str) and value.strip()), '')
    references = [url for slot in inputs if slot.get('type') == 'image'
                  and (url := gaoding_image(slot.get('value'))) and url != cover][:32]
    result = {
        'id': f'{GAODING_SOURCE}:{key}', 'source': GAODING_SOURCE,
        'title': ' '.join(title.split())[:240] if isinstance(title, str) and title.strip() else f'稿定灵感 · {key}',
        'author': author.strip()[:240] if isinstance(author, str) else '',
        'url': f'{GAODING_ORIGIN}/posts/{key}', 'image': cover,
        'post': {'prompt': prompt, 'references': references},
    }
    if permission is None:
        # Legacy entries omit permissions. Use a separately published template, never the post's inputs.
        related = str(ai_info.get('relate_template_id', '')) if isinstance(ai_info, dict) else ''
        template = key if key in public_templates else related
        if template in public_templates:
            result['prompt_template'] = template
    if all(type(preview.get(name)) is int and preview[name] > 0 for name in ('width', 'height')):
        result.update(width=preview['width'], height=preview['height'])
    return result


async def load_explore_category(client, category_id, public_templates):
    node = {'id': category_id, 'type': 1}
    filters = [{'id': EXPLORE_ROOT, 'type': 1, 'children': [{**node, 'children': [node]}]}]
    for page in EXPLORE_PAGES:
        async with client.stream(
            'POST', f'{GAODING_ORIGIN}/api/v3/cp/recommend-contents/general', follow_redirects=False, timeout=6,
            headers={'x-business-id': '131', 'x-channel-id': '808'},
            json={'position': 'work_square', 'filter_nodes': filters, 'page_num': page, 'page_size': EXPLORE_PAGE_SIZE},
        ) as response:
            if response.status_code != 400 or page == 1:
                response.raise_for_status()
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > 8 * 1024 * 1024:
                    raise ValueError('稿定分类目录过大')
            rows = json.loads(body)
            if response.status_code == 400:
                if isinstance(rows, dict) and rows.get('code') == '53012001':
                    break
                response.raise_for_status()
        if not isinstance(rows, list) or len(rows) > EXPLORE_PAGE_SIZE:
            raise ValueError('稿定分类目录格式已变化')
        for row in rows:
            if (not isinstance(row, dict) or not re.fullmatch(r'[0-9]{1,20}', str(row.get('id_str') or row.get('id', '')))
                    or not isinstance(preview := row.get('preview'), dict)
                    or not isinstance(preview.get('url'), str) or not preview['url']):
                raise ValueError('稿定分类条目格式已变化')
            if item := explore_item(row, public_templates):
                yield item
        if len(rows) < EXPLORE_PAGE_SIZE:
            break


async def merge_explore_categories(client, sitemap):
    slots = asyncio.Semaphore(4)
    public_templates = {row['id'].partition(':')[2] for row in sitemap}

    async def load(category_id):
        async with slots:
            return [item async for item in load_explore_category(client, category_id, public_templates)]

    categorized = {}
    results = await asyncio.gather(*(load(category_id) for _, category_id in EXPLORE_CATEGORIES), return_exceptions=True)
    for (name, _), items in zip(EXPLORE_CATEGORIES, results):
        if isinstance(items, BaseException):
            raise items
        for item in items:
            row = categorized.setdefault(item['id'], {**item, 'tags': []})
            if name not in row['tags']:
                row['tags'].append(name)
    return [*categorized.values(), *(row for row in sitemap if row['id'] not in categorized)]


async def refresh_explore_item(client, row, public_templates):
    for name, category_id in EXPLORE_CATEGORIES:
        if name in row['tags']:
            async for item in load_explore_category(client, category_id, public_templates):
                if item['id'] == row['id']:
                    return item
    raise ValueError('稿定公开分类已找不到该案例')


class DetailParser(HTMLParser):
    def __init__(self, key):
        super().__init__()
        self.key = key
        self.detail = None
        self.cover = ''

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'meta' and attrs.get('property') == 'og:image':
            self.cover = gaoding_image(attrs.get('content'))
        if self.detail is not None:
            return
        context = attrs.get('contextdata')
        if not context or '"templateDetail"' not in context:
            return
        try:
            data = json.loads(context)
        except (ValueError, RecursionError):
            return
        detail = data.get('templateDetail') if isinstance(data, dict) else None
        if isinstance(detail, dict) and str(detail.get('id')) == self.key:
            self.detail = detail


def parse_detail(key, html):
    parser = DetailParser(key)
    parser.feed(html)
    detail = parser.detail
    if detail is None:
        raise ValueError('稿定案例详情格式已变化')
    info = detail.get('info')
    tags = detail.get('tags')
    cover = gaoding_image(detail.get('resultImage')) or parser.cover
    slots = detail.get('makeSimilarInputs')
    enabled = [slot for slot in slots if isinstance(slot, dict) and slot.get('enabled') is True] if isinstance(slots, list) else []
    presets = detail.get('presetConfigs')
    prompt_keys = ('prompt', 'image_prompt')
    prompt_values = [slot.get('value') for slot in enabled if slot.get('type') == 'text' and slot.get('key') in prompt_keys]
    prompt_values.append(detail.get('prompt'))
    if isinstance(presets, list):
        # Some templates publish their image prompt as a preset, separate from the input fields.
        prompt_values.extend(entry.get('default_value') for entry in presets if isinstance(entry, dict)
                             and entry.get('key') in prompt_keys and entry.get('type') == 'TEXT')
    prompt = next((value.strip()[:50000] for value in prompt_values if isinstance(value, str) and value.strip()), '')
    image_values = [slot.get('value') for slot in enabled if slot.get('type') == 'image']
    references = tuple(url for value in image_values if (url := gaoding_image(value)) and url != cover)
    originals = detail.get('originalImages')
    if not references and isinstance(originals, list):
        references = tuple(url for value in originals if (url := gaoding_image(value)) and url != cover)
    return {
        'title': info.get('name') if isinstance(info, dict) else '',
        'author': info.get('userName') if isinstance(info, dict) else '',
        'tags': [tag.get('name') for tag in tags if isinstance(tag, dict)] if isinstance(tags, list) else [],
        'cover': cover,
        'prompt': prompt,
        'references': references[:32],
    }


async def load_detail(client, key):
    async with client.stream('GET', f'{GAODING_ORIGIN}/inspirations/{key}', follow_redirects=False) as response:
        response.raise_for_status()
        body = bytearray()
        async for chunk in response.aiter_bytes():
            if len(body) + len(chunk) > 2 * 1024 * 1024:
                raise ValueError('稿定案例详情过大')
            body.extend(chunk)
    return parse_detail(key, body.decode('utf-8'))
