"""Public inspiration catalogs. A repository's license does not license its contributors' examples."""

import asyncio
import hashlib
import json
import re
from pathlib import Path
from urllib.parse import quote, urljoin, urlsplit

import httpx


GITHUB_SOURCES = (
    ('youmind-seedance', 'YouMind Seedance 2.0', 'YouMind-OpenLab/awesome-seedance-2-prompts', 'README_zh.md', 'Seedance'),
    ('banana-quicker', 'Banana Prompt Quicker', 'glidea/banana-prompt-quicker', 'prompts.json', 'Nano Banana'),
    ('freestyle-gpt', 'Freestylefly GPT Image 2', 'freestylefly/awesome-gpt-image-2', 'data/cases.json', 'GPT Image'),
    ('zerolu-gpt', 'Awesome GPT Image', 'ZeroLu/awesome-gpt-image', 'README.zh-CN.md', 'GPT Image'),
    ('youmind-gpt', 'YouMind GPT Image 2', 'YouMind-OpenLab/awesome-gpt-image-2', 'README_zh.md', 'GPT Image'),
    ('youmind-banana', 'YouMind Nano Banana Pro', 'YouMind-OpenLab/awesome-nano-banana-pro-prompts', 'README_zh.md', 'Nano Banana'),
    ('zerolu-banana', 'Awesome Nano Banana Pro', 'ZeroLu/awesome-nanobanana-pro', 'README.md', 'Nano Banana'),
    ('picotrex-banana', 'PicoTrex Nano Banana', 'PicoTrex/Awesome-Nano-Banana-images', 'README.md', 'Nano Banana'),
    ('youmind-gemini', 'YouMind Gemini 3', 'YouMind-OpenLab/awesome-gemini-3-prompts', 'README_zh.md', 'Gemini'),
    ('youmind-grok', 'YouMind Grok Imagine', 'YouMind-OpenLab/awesome-grok-imagine-prompts', 'README_zh.md', 'Grok'),
)
SOURCES = {
    key: dict(id=key, name=name, url=f'https://github.com/{repo}',
              feed=f'https://raw.githubusercontent.com/{repo}/HEAD/{path}',
              fallback=f'https://api.github.com/repos/{repo}/contents/{path}',
              format='markdown' if path.endswith('.md') else key, tag=tag)
    for key, name, repo, path, tag in GITHUB_SOURCES
}
LEADER_CDN = 'https://cdn.leaderai.top/oss/moban-image'
for key, name, url, feed, format_name in (
    ('moke-skills', 'MOKE 创作精选', 'https://www.mokeaigc.com/skill.html', '', ''),
    ('leader-image', '立得生图提示词', 'https://www.leaderai.top/#/preset-prompt-page', f'{LEADER_CDN}/image_prompt/imgs_index.json', 'leader'),
    ('leader-video', '立得视频提示词', 'https://www.leaderai.top/#/preset-prompt-page?type=video', f'{LEADER_CDN}/video_prompt/vids_index.json', 'leader'),
    ('minimax-h3', 'MiniMax H3', 'https://design.minimax.io', 'https://raw.githubusercontent.com/MiniMax-AI/MiniMax-H3/HEAD/skills/README.md', 'minimax'),
    ('metaso-h3', '秘塔 H3', 'https://metaso.cn/minimax-h3', '', ''),
    ('flova-skills', 'Flova', 'https://flova.tv/zh-CN/skill/', '', ''),
    ('jimeng-skills', '即梦', 'https://jimeng.jianying.com/ai-tool/explore', '', ''),
    ('lovart-skills', 'Lovart', 'https://www.lovart.ai/zh/skills', '', ''),
):
    SOURCES[key] = dict(id=key, name=name, url=url, feed=feed, format=format_name, tag='')


def clean(value, limit=240):
    return value.strip()[:limit] if isinstance(value, str) else ''


def public_url(value):
    value = clean(value, 2000)
    try:
        parsed = urlsplit(value)
        if parsed.scheme == 'https' and parsed.hostname and parsed.username is None:
            return value
    except ValueError:
        pass
    return ''


def strings(value):
    return value if isinstance(value, list) else [value]


IMAGE_PATHS = {
    'raw.githubusercontent.com': '/',
    'camo.githubusercontent.com': '/',
    'cdn.jsdelivr.net': '/gh/',
    'github.com': '/user-attachments/assets/',
    'private-user-images.githubusercontent.com': '/',
    'user-images.githubusercontent.com': '/',
    'objects.githubusercontent.com': '/github-production-repository-file-',
    'pbs.twimg.com': '/',
    'cms-assets.youmind.com': '/media/',
    'marketing-assets.youmind.com': '/',
    'customer-qs6wnyfuv0gcybzj.cloudflarestream.com': '/',
    'replicate.delivery': '/',
    'linux.do': '/uploads/',
    'i.mji.rip': '/',
    'storage.googleapis.com': '/',
    'cdn.leaderai.top': '/oss/moban-image/',
    'zcdn.rytesa.cn': '/moke-v3/',
    'metaso.cn': '/minimax-h3/',
    'web-static3.lovart.ai': '/',
    'a.lovart.ai': '/',
    'assets-persist.lovart.ai': '/',
    'models-test-persist.shakker.cloud': '/',
    'i.pinimg.com': '/',
}


def allowed_image_url(value):
    value = public_url(value)
    if not value:
        return ''
    try:
        parts = urlsplit(value)
        prefix = IMAGE_PATHS.get(parts.hostname)
        if prefix and parts.port in (None, 443) and parts.path.startswith(prefix):
            return parts._replace(fragment='').geturl()
    except ValueError:
        pass
    return ''


def catalog_image(source, value):
    value = clean(value, 2000).replace('&amp;', '&')
    if not value:
        return ''
    if source.get('fallback') and not re.match(r'^[a-z][a-z\d+.-]*:|^//', value, re.I):
        value = urljoin(source['feed'], value.lstrip('/'))
    match = re.fullmatch(r'https://github\.com/([^/]+/[^/]+)/blob/([^?]+)(?:\?raw=true)?', value)
    if match:
        value = f'https://raw.githubusercontent.com/{match[1]}/{match[2]}'
    return allowed_image_url(value)


def leader_image(source, row):
    previews = row.get('imgs')
    if not previews or not isinstance(previews, list):
        return ''
    name = previews[0][0] if isinstance(previews[0], list) and previews[0] else previews[0]
    name = clean(name)
    key = clean(row.get('uuid'))
    if not name or any(char in name for char in ('/', '\\', '..')) or not re.fullmatch(r'[a-zA-Z0-9_-]+', key):
        return ''
    folder = 'video_prompt/vids_src' if source['id'] == 'leader-video' else 'image_prompt/imgs_src'
    return f'{LEADER_CDN}/{folder}/{key[0].lower()}/{key}/{quote(name)}'


def item(source, title, tags=(), author='', url='', key='', prompt='', image=''):
    title = clean(title)
    if not title:
        return None
    url = public_url(url) or source['url']
    key = str(key or f'{url}\n{title}')
    digest = hashlib.sha256(key.encode()).hexdigest()[:20]
    tags = list(dict.fromkeys(clean(tag, 64) for tag in [*tags, source['tag']] if clean(tag, 64)))
    return dict(id=f"{source['id']}:{digest}", source=source['id'], title=title,
                tags=tags[:20], author=clean(author), url=url, prompt=clean(prompt, 50000),
                image=catalog_image(source, image))


MD_LINK = r'\[([^\]\n]+)\]\((https://[^\s)]+)\)'
SOURCE_LINK = re.compile(r'(?i)(?:来源|出处|案例来源|Source|Credit)\s*[:：]?\**\s*[:：]?\s*' + MD_LINK)
AUTHOR_LINK = re.compile(r'(?i)(?:作者|Author)\s*[:：]?\**\s*[:：]?\s*' + MD_LINK)
MD_IMAGE = re.compile(r'''(?i)(?:<img\b[^>]*?\bsrc\s*=\s*["']|!\[[^\]\n]*\]\()([^"'\s)]+)''')


def markdown_items(source, text):
    for section in re.split(r'(?m)^## ', text)[1:]:
        category, _, body = section.partition('\n')
        for part in re.split(r'(?m)^### ', body)[1:]:
            heading, _, details = part.partition('\n')
            original = SOURCE_LINK.search(details)
            author = AUTHOR_LINK.search(details)
            heading_link = re.search(MD_LINK, heading)
            if not re.search(r'(?m)^```|^#### .*提示词|\bPrompt\b|提示词', details) and not original:
                continue
            if re.search(r'(?i)赞助|sponsor|目录|table of contents|分类浏览', heading):
                continue
            title = heading_link[1] if heading_link else re.sub(r'^\s*(?:No\.\s*\d+\s*[:：]|例\s*\d+\s*[:：]|\d+(?:\.\d+)+\.?)\s*', '', heading)
            if not original and source['id'] == 'zerolu-banana':
                original = re.search(MD_LINK, details)
                # This repository uses direct attribution links instead of a dedicated Source field.
                if original and not re.match(r'^https://(?:x\.com|twitter\.com)/', original[2]):
                    original = None
            link = original or heading_link
            images = [match[1] for match in MD_IMAGE.finditer(details)]
            if source['id'] == 'picotrex-banana':
                images.sort(key=lambda value: '/output' not in value)
            image = next((value for value in images if catalog_image(source, value)), '')
            yield item(source, title, [category], author[1] if author else (original[1] if original else ''),
                       link[2] if link else '', image=image)


def parse_items(source, text):
    fmt = source['format']
    if fmt == 'markdown':
        yield from markdown_items(source, text)
        return
    if fmt == 'minimax':
        repo = 'https://github.com/MiniMax-AI/MiniMax-H3/blob/HEAD/skills'
        covers = set(re.findall(r'assets/([a-z0-9-]+)\.gif', text))
        for slug in dict.fromkeys(re.findall(r'\[SKILL\.md\]\(([a-z0-9-]+)/SKILL\.md\)', text)):
            image = f'https://raw.githubusercontent.com/MiniMax-AI/MiniMax-H3/HEAD/assets/{slug}.gif' if slug in covers else ''
            yield item(source, slug.replace('-', ' '), ['官方技能'], 'MiniMax', f'{repo}/{slug}/SKILL.md', slug, image=image)
        return
    rows = json.loads(text)
    if fmt == 'freestyle-gpt':
        rows = rows['cases']
    if not isinstance(rows, list):
        raise ValueError('目录格式已变化')
    if fmt == 'leader':
        keys = [column[0] if isinstance(column, list) else column for column in rows[0]]
        for row in sorted((dict(zip(keys, values)) for values in rows[1:]),
                          key=lambda row: row.get('timestamp') or 0, reverse=True):
            if row.get('public') is not True or not clean(row.get('uuid')):
                continue
            category = re.sub(r'^\d+_', '', clean(row.get('catalog')))
            yield item(source, row.get('title'), [category, *strings(row.get('model_tags')), *strings(row.get('tags'))],
                       row.get('author'), key=row['uuid'], image=leader_image(source, row))
        return
    for row in rows:
        if not isinstance(row, dict) or row.get('nsfw') is True or row.get('is_nsfw') is True:
            continue
        tags = [row.get('category'), row.get('sub_category'), *strings(row.get('styles')), *strings(row.get('scenes'))]
        yield item(source, row.get('title'), tags, row.get('sourceLabel') or row.get('author'),
                   row.get('sourceUrl') or row.get('link') or row.get('githubUrl'), row.get('id'),
                   image=row.get('image') if fmt == 'freestyle-gpt' else row.get('preview'))


def reference_catalog():
    # Reference catalogs store public titles, source links, and stable cover URLs.
    raw = json.loads(Path(__file__).with_name('inspiration_reference.json').read_text(encoding='utf-8'))
    return {
        source_id: list({row['id']: row for key, title, tags, author, url, *cover in entries
                         if (row := item(SOURCES[source_id], title, tags, author, url, key,
                                         image=cover[0] if cover else ''))}.values())
        for source_id, entries in raw.items()
    }


def decode_catalog(source, body):
    items = {row['id']: row for row in parse_items(source, body.decode('utf-8-sig')) if row}
    if not items:
        raise ValueError('未找到公开条目')
    return list(items.values())


async def load_source(client, source, etag):
    headers = {'If-None-Match': etag} if etag else {}
    try:
        return await read_feed(client, source, source['feed'], headers, etag)
    except httpx.HTTPError:
        if not source.get('fallback'):
            raise
        return await read_feed(client, source, source['fallback'],
                               {**headers, 'Accept': 'application/vnd.github.raw+json'}, etag)


async def read_feed(client, source, url, headers, etag):
    async with client.stream('GET', url, headers=headers) as response:
        if response.status_code == 304:
            return None, etag
        response.raise_for_status()
        body = bytearray()
        async for chunk in response.aiter_bytes():
            body.extend(chunk)
            if len(body) > 48 * 1024 * 1024:
                raise ValueError('目录超过大小限制')
    return await asyncio.to_thread(decode_catalog, source, body), response.headers.get('ETag', '')
