import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { Search } from './Search';
import { thumbnailUrl } from './CanvasImageManager.js';
import { icons } from './icons.js';
import { createImageLightboxLoader } from './image-lightbox-loader.js';
import { createHistoryCreation } from './history-creation.js';
import { downloadDesktopImages, downloadImage, imageDownloadExtension } from './imageDownload.js';
import { createZipBlob } from './zip-archive.js';
import { escapeHtml, scopedImageAsset } from './utils.js';
import { prefersReducedMotion } from './settingsStore.js';
import { openCanvasUrl } from './desktop-canvas.js';
import './inspiration-page.css';
import './history-page.css';

const PAGE_SIZE = 60;
const MAX_DELETE_ITEMS = 1000;
const fullDate = new Intl.DateTimeFormat('zh-CN');
const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const icon = (name) => icons[name].replace(/(fill|stroke)="(?:var\([^"]+\)|#1C2024|#1F2533)"/gi, '$1="currentColor"');
const sortOptions = [['newest', '最新优先'], ['oldest', '最早优先']];
const batchButton = (action, label, name) => `<button type="button" data-action="${action}">${icon(name)}<span>${label}</span></button>`;

function imageUrl(value) {
  // 旧记录可能有内联图片或非本地地址。仅使用同源图片路径和内联图片。
  if (typeof value !== 'string') return '';
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) return value;
  try {
    const url = new URL(value, location.origin);
    if (url.origin === location.origin && /^\/api\/(?:[^/]+\/)*assets\//.test(url.pathname)) {
      return url.pathname + url.search;
    }
  } catch {}
  return '';
}

async function request(url, options, message) {
  const response = await fetch(url, options);
  if (response.ok) return response;
  const { detail } = await response.json().catch(() => ({}));
  throw new Error(typeof detail === 'string' ? detail : message);
}

export function mountHistoryPage(container, { openConversation }) {
  const root = document.createElement('section');
  root.className = 'history-page';
  root.innerHTML = `<header class="history-tools">
    <div class="history-top-row">
      <div class="history-top-controls">
        <div class="history-filters" role="group" aria-label="历史范围">
          <button type="button" data-action="all" aria-pressed="true">生成历史</button>
          <button type="button" data-action="favorites" aria-pressed="false">收藏</button>
        </div>
        <details class="history-sort inspiration-target-dropdown">
          <summary><span>排序</span>${icon('arrow-down')}</summary>
          <div class="inspiration-target-menu" role="group" aria-label="排序方式">
            ${sortOptions.map(([value, name]) => `<button class="inspiration-target-option${value === 'newest' ? ' is-selected' : ''}" type="button" data-action="sort" data-value="${value}" aria-pressed="${value === 'newest'}">${name}</button>`).join('')}
          </div>
        </details>
      </div>
      <div class="history-search"></div>
      <div class="history-batch" role="group" aria-label="批量操作" hidden>
        <span class="history-selected-count" role="status"></span>
        <div class="history-batch-actions">
          ${batchButton('batch-download', '下载', 'preview-download')}
          ${batchButton('batch-favorite', '收藏', 'inspiration-favorite')}
          ${batchButton('batch-delete', '删除', 'template-delete')}
        </div>
        ${batchButton('clear-selection', '取消选择', 'template-close')}
      </div>
    </div>
  </header>
  <div class="history-scroll" tabindex="0" aria-label="历史图片">
    <div class="history-list"></div>
    <div class="app-page-notice history-status"><p role="status"></p><button type="button" data-action="retry" hidden>重试</button></div>
    <div class="history-list-end" aria-hidden="true"></div>
  </div>
  <button type="button" class="history-back-to-top" data-action="back-to-top" hidden>${icon('arrow-down')}<span>回到顶部</span></button>
  <div class="history-selection-box" aria-hidden="true" hidden></div>
  <p class="history-action-error" role="alert" hidden></p>`;
  container.append(root);

  const controller = new AbortController();
  const { signal } = controller;
  const scroll = root.querySelector('.history-scroll');
  const list = root.querySelector('.history-list');
  const status = root.querySelector('.history-status');
  const message = status.querySelector('p');
  const retry = status.querySelector('button');
  const listEnd = root.querySelector('.history-list-end');
  const backToTop = root.querySelector('.history-back-to-top');
  const searchHost = root.querySelector('.history-search');
  const searchRoot = createRoot(searchHost);
  const sortMenu = root.querySelector('.history-sort');
  const sortLabel = sortMenu.querySelector('summary span');
  const sortButtons = [...sortMenu.querySelectorAll('button')];
  const batch = root.querySelector('.history-batch');
  const selectedCount = batch.querySelector('.history-selected-count');
  const batchDownload = batch.querySelector('[data-action="batch-download"]');
  const batchFavorite = batch.querySelector('[data-action="batch-favorite"]');
  const batchDelete = batch.querySelector('[data-action="batch-delete"]');
  const selectionBox = root.querySelector('.history-selection-box');
  const all = root.querySelector('[data-action="all"]');
  const favoriteFilter = root.querySelector('[data-action="favorites"]');
  const notice = root.querySelector('.history-action-error');
  const items = new Map();
  const pendingFavorites = new Set();
  let selected = new Set();
  let batchRunning = false;
  let deleteConfirmation;
  let drag;
  let dragFrame;
  let sort = 'newest';
  let favorites = false;
  let query = '';
  let cursor = '';
  let loading = false;
  let hasMore = true;
  let listError = '';
  let listRequest;
  let searchTimer;
  let composing = false;
  let noticeTimer;
  let opening = false;
  let lastGroup;
  const today = fullDate.format(new Date());
  const edge = devicePixelRatio > 1 ? 512 : 256;

  function showError(error) {
    if (signal.aborted || error.name === 'AbortError') return;
    clearTimeout(noticeTimer);
    notice.textContent = error.name === 'TimeoutError' ? '操作超时，请重试' : error instanceof TypeError ? '连接失败，请重试' : error.message;
    notice.hidden = false;
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 5000);
  }

  const creation = createHistoryCreation({ signal, openConversation, onConfig: () => lightbox.refreshGenerationNames() });
  const lightbox = createImageLightboxLoader({
    icons,
    actionContent: creation.element,
    getPlatforms: creation.getPlatforms,
    allowedActions: ['favorite', 'img2img', 'source'],
    async onAction(action, { image, trigger }) {
      const item = items.get(image.id)?.item || image.item;
      if (action === 'source') return openSource(item);
      if (action === 'img2img') creation.open(item, trigger);
      if (action === 'favorite' && !pendingFavorites.has(item.id)) {
        await setFavorite(item, !item.favorite);
      }
      return false;
    },
  }, () => showError(new Error('图片预览加载失败，请重试')));

  const pageObserver = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting && !signal.aborted && !loading && hasMore && !listError) void loadPage();
  }, { root: scroll, rootMargin: '0px 0px 720px' });

  function updateStatus() {
    list.setAttribute('aria-busy', String(loading));
    status.hidden = !loading && !listError && (items.size > 0 || hasMore);
    retry.hidden = !listError;
    if (!loading && hasMore && !listError) {
      pageObserver.observe(listEnd);
    } else {
      // 每页结束后重新观察，列表末尾仍在预加载范围内时可以继续补页。
      pageObserver.unobserve(listEnd);
      pageObserver.takeRecords();
    }
    message.textContent = loading ? '正在加载…' : listError || (items.size || hasMore ? '' : query ? '没有匹配的图片' : favorites ? '暂无收藏' : '暂无生成历史');
    message.hidden = !message.textContent;
  }

  function appendPage(rows, { favoriteChanges, deletedIds }) {
    // 跨页的同一天继续追加到原网格，保留已经显示的图片和焦点。
    const groups = document.createDocumentFragment();
    let tiles = document.createDocumentFragment();
    for (const row of rows) {
      if (items.has(row.id) || deletedIds.has(row.id)) continue;
      const favorite = favoriteChanges.get(row.id) ?? row.favorite;
      if (favorites && !favorite) continue;
      const item = { ...row, favorite, url: imageUrl(row.url) };
      const date = new Date(item.createdAt);
      const knownDate = item.createdAt > 0 && Number.isFinite(date.getTime());
      const day = knownDate ? fullDate.format(date) : '';
      if (!lastGroup || lastGroup.dataset.day !== day) {
        lastGroup?.lastElementChild.append(tiles);
        tiles = document.createDocumentFragment();
        lastGroup = document.createElement('section');
        lastGroup.className = 'history-group';
        lastGroup.dataset.day = day;
        lastGroup.innerHTML = `<h2>${day === today ? '今天' : knownDate ? shortDate.format(date) : '时间未知'}</h2><div class="history-grid"></div>`;
        groups.append(lastGroup);
      }
      const thumbnail = thumbnailUrl(item.url, edge) || imageUrl(row.thumbnailUrl) || item.url;
      const label = item.prompt || '生成图片';
      const favoriteLabel = favorite ? '取消收藏' : '收藏';
      const tile = document.createElement('div');
      tile.className = 'history-item';
      tile.dataset.id = item.id;
      tile.innerHTML = `<button type="button" class="history-image" data-action="preview" aria-label="${escapeHtml(`预览${label}`)}" ${item.url ? '' : 'disabled'}>${icon('template-image')}${thumbnail ? `<img src="${escapeHtml(thumbnail)}" alt="" loading="lazy" fetchpriority="low" decoding="async" draggable="false">` : ''}</button>
        <button type="button" class="history-thumb-retry" data-action="retry-thumbnail" hidden>重试加载</button>
        <label class="history-select"><input type="checkbox" aria-label="${escapeHtml(`选择${label}`)}"><span aria-hidden="true">${icon('template-check')}</span></label>
        <button class="history-item-favorite inspiration-card-fav" type="button" data-action="favorite" title="${favoriteLabel}" aria-label="${favoriteLabel}" aria-pressed="${favorite}" ${pendingFavorites.has(item.id) ? 'disabled' : ''}>${icon('inspiration-favorite')}</button>`;
      tiles.append(tile);
      items.set(item.id, { item, tile, checkbox: tile.querySelector('input') });
    }
    lastGroup?.lastElementChild.append(tiles);
    list.append(groups);
  }

  async function loadPage() {
    clearTimeout(searchTimer);
    listRequest?.controller.abort();
    const current = { controller: new AbortController(), favoriteChanges: new Map(), deletedIds: new Set() };
    listRequest = current;
    loading = true;
    listError = '';
    updateStatus();
    const params = new URLSearchParams({ limit: PAGE_SIZE, search: query, sort, favorites });
    if (cursor) params.set('cursor', cursor);
    try {
      const response = await request(`/api/history?${params}`, {
        priority: 'high',
        signal: AbortSignal.any([current.controller.signal, signal, AbortSignal.timeout(30000)]),
      }, '历史加载失败');
      const data = await response.json();
      if (signal.aborted || listRequest !== current) return;
      if (!Array.isArray(data.items) || data.hasMore && (!data.nextCursor || data.nextCursor === cursor)) {
        throw new Error('暂时无法加载更多历史');
      }
      appendPage(data.items, current);
      cursor = data.nextCursor;
      hasMore = data.hasMore;
    } catch (error) {
      if (!signal.aborted && listRequest === current) listError = error.name === 'TimeoutError' ? '历史加载超时' : error instanceof TypeError ? '连接失败，请重试' : error.message;
    } finally {
      if (!signal.aborted && listRequest === current) {
        listRequest = undefined;
        loading = false;
        updateStatus();
      }
    }
  }

  function resetList(delay = 0, { keepPreview = false } = {}) {
    clearTimeout(searchTimer);
    listRequest?.controller.abort();
    listRequest = undefined;
    if (!keepPreview) lightbox.close();
    endDrag();
    setSelection(new Set());
    cursor = '';
    hasMore = true;
    listError = '';
    lastGroup = undefined;
    items.clear();
    list.replaceChildren();
    scroll.scrollTop = 0;
    if (delay) {
      loading = true;
      updateStatus();
      searchTimer = setTimeout(loadPage, delay);
    } else void loadPage();
  }

  function updateBatch() {
    root.classList.toggle('has-selection', selected.size > 0);
    batch.hidden = !selected.size;
    searchHost.classList.toggle('is-selection-hidden', selected.size > 0);
    selectedCount.textContent = `已选择 ${selected.size} 项内容${selected.size > MAX_DELETE_ITEMS ? `，单次最多删除 ${MAX_DELETE_ITEMS} 项` : ''}`;
    batchDownload.disabled = batchRunning || ![...selected].some((id) => items.get(id)?.item.url);
    batchFavorite.disabled = batchRunning || [...selected].some((id) => pendingFavorites.has(id) || !items.has(id));
    batchDelete.disabled = batchRunning || !selected.size || selected.size > MAX_DELETE_ITEMS;
    batchFavorite.lastElementChild.textContent = favorites ? '取消收藏' : '收藏';
  }

  function closeDeleteConfirmation() {
    deleteConfirmation?.remove();
    deleteConfirmation = undefined;
  }

  function setSelection(next) {
    closeDeleteConfirmation();
    for (const id of selected) {
      if (!next.has(id) && items.has(id)) items.get(id).checkbox.checked = false;
    }
    for (const id of next) {
      if (!selected.has(id)) items.get(id).checkbox.checked = true;
    }
    selected = next;
    updateBatch();
  }

  function selectTile(id, checked) {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setSelection(next);
  }

  function dragBounds() {
    const viewport = scroll.getBoundingClientRect();
    const startX = drag.startX;
    const startY = drag.startY;
    return {
      left: Math.max(viewport.left, Math.min(startX, drag.x)),
      right: Math.min(viewport.left + scroll.clientWidth, Math.max(startX, drag.x)),
      top: Math.max(viewport.top, Math.min(startY, drag.y)),
      bottom: Math.min(viewport.top + scroll.clientHeight, Math.max(startY, drag.y)),
    };
  }

  function queueDragFrame() {
    if (!drag?.active || dragFrame !== undefined) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = undefined;
      const { left, right, top, bottom } = dragBounds();
      selectionBox.style.left = `${left}px`;
      selectionBox.style.top = `${top}px`;
      selectionBox.style.width = `${Math.max(0, right - left)}px`;
      selectionBox.style.height = `${Math.max(0, bottom - top)}px`;
      selectionBox.hidden = false;
    });
  }

  function endDrag(event) {
    if (!drag || event && event.pointerId !== drag.id) return;
    const { id, active } = drag;
    if (active && event?.type === 'pointerup') {
      drag.x = event.clientX;
      drag.y = event.clientY;
      const bounds = dragBounds();
      const next = new Set(selected);
      // 只量框选范围内日期组的图片，避免拖动时反复读取长列表布局。
      for (const group of list.children) {
        const rect = group.getBoundingClientRect();
        if (rect.bottom <= bounds.top) continue;
        if (rect.top >= bounds.bottom) break;
        for (const tile of group.lastElementChild.children) {
          const box = tile.getBoundingClientRect();
          if (box.left < bounds.right && box.right > bounds.left && box.top < bounds.bottom && box.bottom > bounds.top) next.add(tile.dataset.id);
        }
      }
      setSelection(next);
    }
    drag = undefined;
    if (root.hasPointerCapture(id)) root.releasePointerCapture(id);
    cancelAnimationFrame(dragFrame);
    dragFrame = undefined;
    selectionBox.hidden = true;
    root.classList.remove('is-selecting');
  }

  async function setFavorite(item, favorite) {
    pendingFavorites.add(item.id);
    const currentButton = () => items.get(item.id)?.tile.querySelector('[data-action="favorite"]');
    const trigger = currentButton();
    if (trigger) trigger.disabled = true;
    if (selected.has(item.id)) updateBatch();
    try {
      const response = await request(`/api/history/${encodeURIComponent(item.id)}/favorite`, {
        method: 'PUT', signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ favorite }),
      }, '收藏更新失败');
      const result = await response.json();
      favorite = result.favorite;
      if (signal.aborted) return;
      item.favorite = favorite;
      listRequest?.favoriteChanges.set(item.id, favorite);
      lightbox.updateFavorite(item.id, favorite);
      const entry = items.get(item.id);
      if (!entry) {
        if (favorites && favorite) resetList(0, { keepPreview: true });
        return favorite;
      }
      entry.item.favorite = favorite;
      const button = currentButton();
      if (favorites && !favorite) {
        if (button === document.activeElement) favoriteFilter.focus();
        if (selected.has(item.id)) selectTile(item.id, false);
        const group = entry.tile.closest('.history-group');
        entry.tile.remove();
        items.delete(item.id);
        if (!group.lastElementChild.childElementCount) {
          if (lastGroup === group) lastGroup = group.previousElementSibling;
          group.remove();
        }
        updateStatus();
      } else {
        button.setAttribute('aria-pressed', String(favorite));
        button.title = button.ariaLabel = favorite ? '取消收藏' : '收藏';
      }
      return favorite;
    } finally {
      pendingFavorites.delete(item.id);
      const button = currentButton();
      if (button) button.disabled = false;
      if (selected.has(item.id)) updateBatch();
    }
  }

  async function downloadSelected(rows) {
    const urls = rows.map((item) => item.url).filter(Boolean);
    if (urls.length === 1) return downloadImage(urls[0], AbortSignal.any([signal, AbortSignal.timeout(30000)]));
    if (window.zhenhuiDesktop) {
      return downloadDesktopImages(urls.map((url) => ({ url })), (_item, index) => `image-${index + 1}`, signal);
    }
    async function* images() {
      for (const [index, url] of urls.entries()) {
        signal.throwIfAborted();
        const response = await request(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) }, '图片下载失败，请重试');
        const blob = await response.blob();
        const ext = await imageDownloadExtension(blob, url);
        yield [`image-${index + 1}${ext ? `.${ext}` : ''}`, blob];
      }
    }
    const archive = await createZipBlob(images(), signal);
    signal.throwIfAborted();
    const link = document.createElement('a');
    const archiveUrl = URL.createObjectURL(archive);
    try {
      link.href = archiveUrl;
      link.download = `history-${Date.now()}.zip`;
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(archiveUrl), 1000);
    }
  }

  async function changeSelectedFavorites(rows) {
    const favorite = !favorites;
    const changes = rows.filter((item) => item.favorite !== favorite);
    let failed = 0;
    for (let offset = 0; offset < changes.length && !signal.aborted; offset += 3) {
      const outcomes = await Promise.allSettled(changes.slice(offset, offset + 3)
        .filter((item) => !pendingFavorites.has(item.id)).map((item) => setFavorite(item, favorite)));
      failed += outcomes.filter(({ status }) => status === 'rejected').length;
    }
    if (failed) throw new Error(`${failed} 张图片的收藏更新失败，请重试`);
  }

  function preview(item, trigger) {
    const images = [...items.values()].map(({ item }) => ({
      id: item.id,
      url: item.url,
      favorite: item.favorite,
      item,
      meta: { prompt: item.prompt, createdAt: item.createdAt, request: item.parameters, platform: item.parameters?.platform },
    })).filter((image) => image.url);
    lightbox.open({ imageId: item.id, images, trigger, returnFocusFallback: () => all }, () => !signal.aborted);
  }

  async function openSource(item) {
    if (opening) return false;
    if (!item) throw new Error('图片来源已不可用');
    const { sourceId, sourceType, url } = item;
    if (!/^[a-f0-9]{32}$/.test(sourceId) || !['conversation', 'project'].includes(sourceType)) throw new Error('图片来源无效');
    if (sourceType === 'conversation') {
      const params = new URLSearchParams({ conversationId: sourceId });
      const asset = scopedImageAsset(url, 'conversations', sourceId);
      if (asset) params.set('asset', asset);
      location.hash = `#/chat?${params}`;
    } else if (sourceType === 'project') {
      opening = true;
      try {
        await request(`/api/projects/${sourceId}/activate`, { method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) }, '画布无法打开');
        if (signal.aborted) return;
        const params = new URLSearchParams({ projectId: sourceId });
        const asset = scopedImageAsset(url, 'projects', sourceId);
        if (asset) params.set('asset', asset);
        await openCanvasUrl(`/canvas.html?${params}`);
      } finally { opening = false; }
    }
  }

  function searchHistory(value) {
    const next = value.trim();
    if (composing || next === query) return;
    query = next;
    resetList(250);
  }
  searchHost.addEventListener('compositionstart', () => { composing = true; }, { signal });
  searchHost.addEventListener('compositionend', (event) => {
    composing = false;
    searchHistory(event.target.value);
  }, { signal });
  searchRoot.render(createElement(Search, {
    scope: '生成历史', inputLabel: '搜索历史图片', onQueryChange: searchHistory,
  }));
  document.addEventListener('pointerdown', (event) => {
    if (!sortMenu.contains(event.target)) sortMenu.open = false;
  }, { signal });
  sortMenu.addEventListener('focusout', (event) => {
    if (!sortMenu.contains(event.relatedTarget)) sortMenu.open = false;
  }, { signal });
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (deleteConfirmation) {
      event.preventDefault();
      closeDeleteConfirmation();
      batchDelete.focus();
    } else if (sortMenu.open) {
      sortMenu.open = false;
      sortMenu.querySelector('summary').focus();
    } else if (drag) {
      endDrag();
    } else if (selected.size) {
      setSelection(new Set());
      scroll.focus({ preventScroll: true });
    }
  }, { signal });
  root.addEventListener('pointerdown', (event) => {
    if (drag || batchRunning || event.button !== 0 || event.pointerType !== 'mouse') return;
    if (!items.size || event.target.closest('button:not(.history-image), .history-select, input, textarea, [contenteditable="true"], summary, [role="menu"], [role="alertdialog"]')) return;
    const viewport = scroll.getBoundingClientRect();
    if (event.clientX < viewport.left || event.clientX >= viewport.left + scroll.clientWidth || event.clientY >= viewport.bottom) return;
    const { clientX: x, clientY: y } = event;
    drag = { id: event.pointerId, startX: x, startY: y, x, y };
  }, { signal });
  window.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    if (!(event.buttons & 1)) {
      endDrag();
      return;
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.active) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 4) return;
      // 超过拖动阈值再捕获，让图片按钮保留原生点击。
      root.setPointerCapture(event.pointerId);
      drag.active = true;
      root.classList.add('is-selecting');
      scroll.focus({ preventScroll: true });
    }
    queueDragFrame();
  }, { signal });
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, endDrag, { signal });
  }
  root.addEventListener('lostpointercapture', endDrag, { signal });
  window.addEventListener('blur', () => endDrag(), { signal });
  root.addEventListener('selectstart', (event) => { if (drag?.active) event.preventDefault(); }, { signal });
  function updateBackToTop() {
    backToTop.toggleAttribute('hidden', scroll.scrollTop <= scroll.clientHeight * 2);
  }
  const scrollResize = new ResizeObserver(updateBackToTop);
  scrollResize.observe(scroll);
  scroll.addEventListener('scroll', () => {
    updateBackToTop();
    queueDragFrame();
  }, { passive: true, signal });
  list.addEventListener('change', (event) => {
    const id = event.target.closest('.history-item')?.dataset.id;
    if (id && event.target.matches('.history-select input')) selectTile(id, event.target.checked);
  }, { signal });
  list.addEventListener('error', (event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    const tile = image.closest('.history-item');
    if (!tile) return;
    const item = items.get(tile.dataset.id)?.item;
    if (item?.url && image.src !== new URL(item.url, location.origin).href && !image.dataset.originalFallback) {
      image.dataset.originalFallback = 'true';
      image.src = item.url;
    } else {
      image.hidden = true;
      tile.querySelector('.history-thumb-retry').hidden = false;
    }
  }, { capture: true, signal });
  root.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const { action } = button.dataset;
    if (action === 'back-to-top') {
      scroll.focus({ preventScroll: true });
      scroll.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
      return;
    }
    if (action === 'retry') {
      if (!loading && listError) {
        scroll.focus({ preventScroll: true });
        void loadPage();
      }
      return;
    }
    if (action === 'retry-thumbnail') {
      const tile = button.closest('.history-item');
      const image = tile?.querySelector('.history-image img');
      if (image) {
        image.hidden = false;
        button.hidden = true;
        const item = items.get(tile.dataset.id)?.item;
        const thumbnail = thumbnailUrl(item?.url, edge) || imageUrl(item?.thumbnailUrl) || item?.url;
        if (thumbnail) image.src = thumbnail.startsWith('data:') ? thumbnail : `${thumbnail}${thumbnail.includes('?') ? '&' : '?'}retry=${Date.now()}`;
        delete image.dataset.originalFallback;
      }
      return;
    }
    if (action === 'all' || action === 'favorites') {
      if (favorites === (action === 'favorites')) return;
      favorites = action === 'favorites';
      all.setAttribute('aria-pressed', String(!favorites));
      favoriteFilter.setAttribute('aria-pressed', String(favorites));
      resetList();
      return;
    }
    if (action === 'sort') {
      sortMenu.open = false;
      sortMenu.querySelector('summary').focus();
      if (sort === button.dataset.value) return;
      sort = button.dataset.value;
      sortLabel.textContent = sort === 'newest' ? '排序' : button.textContent;
      for (const option of sortButtons) {
        const active = option === button;
        option.classList.toggle('is-selected', active);
        option.setAttribute('aria-pressed', String(active));
      }
      resetList();
      return;
    }
    if (action === 'clear-selection') {
      setSelection(new Set());
      scroll.focus({ preventScroll: true });
      return;
    }
    if (action === 'batch-delete') {
      if (batchRunning || deleteConfirmation || !selected.size || selected.size > MAX_DELETE_ITEMS) return;
      const ids = [...selected];
      const rect = button.getBoundingClientRect();
      const popover = document.createElement('section');
      popover.className = 'project-delete-popover history-delete-popover';
      popover.setAttribute('role', 'alertdialog');
      popover.setAttribute('aria-label', '删除历史图片');
      popover.style.left = `${Math.max(8, Math.min(innerWidth - 296, rect.right - 280))}px`;
      popover.style.top = `${Math.max(8, Math.min(innerHeight - 190, rect.top - 150))}px`;
      popover.innerHTML = `<h3>删除历史图片</h3><p>将删除选中的历史记录及本地图片素材。来源记录会保留，来源中可能无法再加载这些图片。</p><div><button type="button" class="danger">删除</button><button type="button" class="cancel">取消</button></div>`;
      root.append(popover);
      deleteConfirmation = popover;
      const confirm = popover.querySelector('.danger');
      const cancel = popover.querySelector('.cancel');
      cancel.onclick = () => { closeDeleteConfirmation(); batchDelete.focus(); };
      confirm.onclick = async () => {
        if (deleteConfirmation !== popover || batchRunning) return;
        confirm.disabled = true;
        cancel.disabled = true;
        batchRunning = true;
        updateBatch();
        try {
          await request('/api/history', { method: 'DELETE', signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }, '历史删除失败');
          if (signal.aborted) return;
          const next = new Set(selected);
          const restoreFocus = deleteConfirmation === popover;
          for (const id of ids) {
            listRequest?.deletedIds.add(id);
            next.delete(id);
            const entry = items.get(id);
            const group = entry?.tile.closest('.history-group');
            entry?.tile.remove();
            items.delete(id);
            if (group && !group.lastElementChild.childElementCount) {
              if (lastGroup === group) lastGroup = group.previousElementSibling;
              group.remove();
            }
          }
          setSelection(next);
          updateStatus();
          if (restoreFocus) scroll.focus({ preventScroll: true });
        } catch (error) { showError(error); confirm.disabled = false; cancel.disabled = false; }
        finally { batchRunning = false; if (!signal.aborted) updateBatch(); }
      };
      cancel.focus();
      return;
    }
    if (action === 'batch-download' || action === 'batch-favorite') {
      if (batchRunning || !selected.size) return;
      const rows = [...selected].map((id) => items.get(id).item);
      batchRunning = true;
      updateBatch();
      try {
        if (action === 'batch-download') await downloadSelected(rows);
        else await changeSelectedFavorites(rows);
      } catch (error) { showError(error); }
      finally {
        batchRunning = false;
        if (!signal.aborted) updateBatch();
      }
      return;
    }
    const { item } = items.get(button.closest('.history-item')?.dataset.id) || {};
    if (!item) return;
    try {
      if (action === 'preview') {
        if (selected.size) selectTile(item.id, !selected.has(item.id));
        else preview(item, button);
      }
      if (action === 'favorite' && !batchRunning && !pendingFavorites.has(item.id)) await setFavorite(item, !item.favorite);
    } catch (error) { showError(error); }
  }, { signal });

  void loadPage();
  return () => {
    controller.abort();
    endDrag();
    pageObserver.disconnect();
    scrollResize.disconnect();
    clearTimeout(searchTimer);
    clearTimeout(noticeTimer);
    lightbox.destroy();
    searchRoot.unmount();
    root.remove();
  };
}
