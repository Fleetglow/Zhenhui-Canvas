import { icons } from './icons.js';
import chatOutline from './assets/navigation/chat-outline.svg?raw';
import projectsOutline from './assets/navigation/projects-outline.svg?raw';
import { mountCreationComposer } from './creation-composer.js';
import { mountInspirationImageView } from './inspiration-image-view.js';
import { MORPHING_BUTTON_LABELS, mountMorphingButtonContent } from './MorphingButton.tsx';
import { createConversationStore, normalizeConversationAttachments } from './conversation-store.js';
import { createImageLightboxLoader } from './image-lightbox-loader.js';
import { createPromptTemplateLibraryLoader } from './prompt-template-library-loader.js';
import { mergePrompt } from './promptTemplateState.js';
import { mountEyeTracker } from './mount-eye-tracker.js';
import { mountConversationBackground } from './conversation-background.js';
import { thumbnailUrl } from './CanvasImageManager.js';
import { STORAGE_KEYS } from './storageKeys.js';
import { trapFocus } from './focusTrap.js';
import { escapeHtml } from './utils.js';

const CHAT_SELECTION_KEY = 'zhenhui:chat:active-conversation';
const EXTERNAL_BATCH_SIZE = 16;

const icon = (name) => String(icons[name] || '').replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"').replace(/#(?:1C2024|1F2533|FCFCFD)/gi, 'currentColor');
const FAVORITE_ICON = icon('inspiration-favorite');
const EXTERNAL_LINK = icon('external-link');
const SYNC_ICON = icon('template-replace');
const CHAT_ICON = chatOutline.replaceAll('#1C2024', 'currentColor');
const PROJECTS_ICON = projectsOutline.replaceAll('#1C2024', 'currentColor');
const TEST_SOURCE = { id: 'test-source', name: '占位来源', count: 0, canSync: false };
const SOURCE_LICENSE_FALLBACK = '按原站与作者许可使用';
const LEADER_CATEGORIES = new Map([
  ['建筑室内空间设计', '01_建筑室内空间设计'],
  ['电商产品虚拟摄影', '02_电商产品虚拟摄影'],
  ['创意广告品牌设计', '03_创意广告品牌设计'],
  ['创意脑洞特效合成', '04_创意脑洞特效合成'],
  ['人物肖像与写实摄影', '05_人物肖像与写实摄影'],
  ['平面设计视觉传达', '06_平面设计视觉传达'],
  ['艺术插画创意风格', '07_艺术插画创意风格'],
  ['图像分析信息拆解', '08_图像分析信息拆解'],
  ['故事分镜角色设定', '09_故事分镜角色设定'],
  ['卡通漫画电影游戏', '10_卡通漫画电影游戏'],
  ['图像编辑与修复增强', '11_图像编辑与修复增强'],
  ['手工玩具微缩手办', '12_手工玩具微缩手办'],
  ['特定场景环境生成', '13_特定场景环境生成'],
  ['社交媒体营销', '14_社交媒体营销'],
  ['表情包趣味拼图', '15_表情包趣味拼图'],
]);

function readSourcePreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.inspirationSourcePreferences) || 'null');
    if (Array.isArray(saved)) return saved.filter((entry) => typeof entry?.id === 'string');
    const hidden = localStorage.getItem(STORAGE_KEYS.inspirationHiddenSource);
    if (hidden) return [{ id: hidden, enabled: false }];
  } catch {}
  return [];
}

function editableDraft(value = {}) {
  const fields = [
    'prompt', 'mode', 'platformId', 'model', 'count', 'resolution', 'ratio', 'quality', 'background',
    'fitImage', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight', 'customSize', 'alignTo16',
    'textPlatformId', 'textModel', 'fallbackTextModels', 'imagePlatformId', 'imageModel', 'imageCandidates',
    'ratioAuto', 'autoModel', 'skillId',
  ];
  const draft = Object.fromEntries(fields.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]));
  for (const key of ['imageSpec', 'agentSpec']) {
    if (value[key]) draft[key] = { resolution: value[key].resolution, ratio: value[key].ratio };
  }
  return draft;
}

function readLocalFavorites() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.inspirationFavorites) || '{}');
    return {
      builtin: new Set(Array.isArray(parsed.builtin) ? parsed.builtin : []),
      skills: new Set(Array.isArray(parsed.skills) ? parsed.skills : []),
    };
  } catch {
    return { builtin: new Set(), skills: new Set() };
  }
}

function writeLocalFavorites(favorites) {
  try {
    localStorage.setItem(STORAGE_KEYS.inspirationFavorites, JSON.stringify({
      builtin: [...favorites.builtin],
      skills: [...favorites.skills],
    }));
  } catch {}
}

function formatProjectTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${pad(date.getMonth() + 1)}月${pad(date.getDate())}日`;
}

function projectAssetUrl(url, projectId) {
  return String(url || '').replace(/^\/api\/assets\//, `/api/projects/${projectId}/assets/`);
}

function safeSourceLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function columnCountForWidth(width) {
  if (width >= 1450) return 7;
  if (width >= 1230) return 6;
  if (width >= 1010) return 5;
  if (width >= 790) return 4;
  if (width >= 570) return 3;
  if (width >= 300) return 2;
  return 1;
}

function ratioWeight(ratioText) {
  const parts = String(ratioText || '').split('/').map((part) => Number(part.trim()));
  if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) return parts[1] / parts[0];
  return 1.1;
}

export function mountInspirationPage(container) {
  const root = document.createElement('section');
  root.className = 'inspiration-page';
  root.innerHTML = `
    <canvas class="inspiration-background" aria-hidden="true"></canvas>
    <button type="button" class="inspiration-background-toggle" aria-label="暂停背景动画" title="暂停背景动画" hidden>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4 3h3v10H4zM9 3h3v10H9z"/></svg>
    </button>
    <div class="inspiration-hero">
      <div class="inspiration-greeting">
        <div class="inspiration-eye-tracker greeting-eye-tracker">
          <div class="app-greeting-eyes" aria-hidden="true"><i></i><i></i></div>
        </div>
        <h1>你好，今天想要创作什么？</h1>
      </div>
      <div class="inspiration-composer-shell">
        <div class="inspiration-composer"></div>
        <div class="inspiration-target-bar">
          <details class="inspiration-target-dropdown">
            <summary aria-label="选择发送目标对话">
              ${icon('chat-history')}
              <span class="inspiration-target-label">新建对话</span>
              ${icon('arrow-down')}
            </summary>
            <div class="inspiration-target-menu" role="menu" aria-label="目标对话"></div>
          </details>
        </div>
      </div>
      <div class="inspiration-notice" role="status" aria-live="polite" hidden>
        <span class="inspiration-notice-text"></span>
        <button type="button" data-action="close-notice">关闭</button>
      </div>
      <div class="inspiration-projects" aria-label="最近项目"></div>
    </div>
    <section class="inspiration-discovery" aria-label="灵感探索">
      <div class="inspiration-toolbar">
        <div class="inspiration-heading">
          <h2>灵感</h2>
          <span>开源案例库</span>
          <span class="inspiration-catalog-count"></span>
        </div>
        <div class="inspiration-search">
          ${icon('template-search')}
          <input type="search" placeholder="搜索内容" aria-label="搜索灵感" maxlength="200">
          <button type="button" class="inspiration-search-clear" aria-label="清空搜索" hidden>${icon('template-close')}</button>
        </div>
        <button type="button" class="inspiration-favorites-btn" aria-pressed="false" data-action="toggle-favorites-filter">
          ${FAVORITE_ICON}
          <span>我的收藏</span>
        </button>
      </div>
      <div class="inspiration-source-row">
        <div class="inspiration-tabs" role="tablist" aria-label="灵感来源"></div>
        <div class="inspiration-sync-controls">
          <button type="button" data-action="manage-sources">${icon('inspiration-manage')}管理来源</button>
          <button type="button" class="inspiration-sync-button" data-action="sync-all" aria-label="同步" disabled><span aria-hidden="true"><span class="inspiration-sync-state">${SYNC_ICON}同步</span></span></button>
          <span class="inspiration-sync-announcement" role="status"></span>
        </div>
      </div>
      <div class="inspiration-browser" id="inspiration-source-panel" role="tabpanel">
        <aside class="inspiration-filter-sidebar" id="inspiration-filter-sidebar" aria-label="标签">
          <div class="inspiration-search inspiration-tag-search">
            ${icon('template-search')}
            <input type="search" placeholder="搜索标签" aria-label="搜索标签" maxlength="64">
            <button type="button" class="inspiration-search-clear" aria-label="清空标签搜索" hidden>${icon('template-close')}</button>
          </div>
          <div class="inspiration-categories" role="group" aria-label="标签筛选"></div>
          <div class="inspiration-sidebar-resize" role="separator" tabindex="0"
            aria-label="调整标签栏宽度" aria-orientation="vertical" aria-controls="inspiration-filter-sidebar"></div>
        </aside>
        <div class="inspiration-results">
          <div class="inspiration-source-status" hidden><span role="status"></span> <button type="button" data-action="retry-discovery" hidden>重新加载</button></div>
          <div class="inspiration-waterfall-host"></div>
          <div class="inspiration-waterfall-end" aria-hidden="true" hidden></div>
        </div>
      </div>
    </section>
    <div class="inspiration-dialog" hidden></div>
    <dialog class="inspiration-canvas-picker" closedby="any" aria-labelledby="inspiration-canvas-picker-title">
      <form>
        <header class="inspiration-dialog-head">
          <h2 id="inspiration-canvas-picker-title">选择画布</h2>
          <button type="button" class="inspiration-dialog-close" aria-label="关闭">${icon('template-close')}</button>
        </header>
        <div class="inspiration-canvas-picker-body">
          <div class="inspiration-canvas-picker-scroll" hidden>
            <fieldset class="inspiration-canvas-targets" aria-label="目标画布"></fieldset>
          </div>
          <p role="status" hidden></p>
          <button type="submit" disabled>发送</button>
        </div>
      </form>
    </dialog>
  `;
  container.replaceChildren(root);

  const controller = new AbortController();
  const { signal } = controller;
  let active = true;
  let composer;
  let uploading = false;
  let submitting = false;
  let targetConversationId = 'new';
  let conversations = [];
  let conversationsLoaded = false;
  let conversationsError = '';
  let projectsIndex = null;
  let projectsLoading = true;
  let projectsError = '';
  const projectPreviews = new Map();
  let navigating = false;
  const localFavorites = readLocalFavorites();
  let searchQuery = '';
  let tagQuery = '';
  let favoritesOnly = false;
  let selectedCategory = 'all';
  let selectedSource = 'all';
  let sourcePreferences = readSourcePreferences();
  let externalSources = [];
  let sourceDrag = null;
  const externalItems = new Map();
  const loadingItems = new Set();
  const itemErrors = new Map();
  let sourceError = '';
  let sourcesLoaded = false;
  let manualSync = null;
  let syncFeedback = null;
  let syncFeedbackTimer = 0;
  const syncViews = new Map();
  let sourceRequest = null;
  let sourceTimer = 0;
  let displayedCount = EXTERNAL_BATCH_SIZE;
  let waterfallBatch = null;
  let activeDialog = null;
  let dialogTrigger = null;
  let dialogFocusTrap = null;
  let columnCount = columnCountForWidth(root.querySelector('.inspiration-waterfall-host').clientWidth || 1200);
  const pendingFiles = new Map();
  const failedImages = new Set();

  const notice = root.querySelector('.inspiration-notice');
  const noticeText = root.querySelector('.inspiration-notice-text');
  const targetDropdown = root.querySelector('.inspiration-target-dropdown');
  const targetLabel = root.querySelector('.inspiration-target-label');
  const targetMenu = root.querySelector('.inspiration-target-menu');
  const projectsHost = root.querySelector('.inspiration-projects');
  const searchInput = root.querySelector('.inspiration-search input');
  const searchClear = searchInput.parentElement.querySelector('.inspiration-search-clear');
  const favoritesButton = root.querySelector('.inspiration-favorites-btn');
  const categoriesHost = root.querySelector('.inspiration-categories');
  const sourceTabs = root.querySelector('.inspiration-tabs');
  const sourcePanel = root.querySelector('.inspiration-browser');
  const sourceStatus = root.querySelector('.inspiration-source-status');
  const tagSearch = root.querySelector('.inspiration-tag-search');
  const tagSearchInput = tagSearch.querySelector('input');
  const tagSearchClear = tagSearch.querySelector('.inspiration-search-clear');
  const catalogCount = root.querySelector('.inspiration-catalog-count');
  const syncAllButton = root.querySelector('[data-action="sync-all"]');
  const waterfallHost = root.querySelector('.inspiration-waterfall-host');
  const waterfallEnd = root.querySelector('.inspiration-waterfall-end');
  const waterfallObserver = new IntersectionObserver(([entry]) => {
    if (!active || waterfallEnd.hidden || !entry?.isIntersecting) return;
    displayedCount += EXTERNAL_BATCH_SIZE;
    appendWaterfallCards();
  }, { root: container, rootMargin: '0px 0px 360px' });
  const dialogHost = root.querySelector('.inspiration-dialog');
  const canvasPicker = root.querySelector('.inspiration-canvas-picker');
  const canvasScroll = canvasPicker.querySelector('.inspiration-canvas-picker-scroll');
  const canvasTargets = canvasPicker.querySelector('.inspiration-canvas-targets');
  const canvasPickerStatus = canvasPicker.querySelector('[role="status"]');
  const canvasSendButton = canvasPicker.querySelector('[type="submit"]');
  const canvasPickerClose = canvasPicker.querySelector('.inspiration-dialog-close');
  let canvasPickerRequest = 0;
  const hero = root.querySelector('.inspiration-hero');
  const composerShell = root.querySelector('.inspiration-composer-shell');
  const previewBackground = root.querySelectorAll('.inspiration-background-toggle, .inspiration-hero, .inspiration-discovery');

  const unmountEyeTracker = mountEyeTracker(root.querySelector('.inspiration-eye-tracker'), '.inspiration-page');
  const showBackground = mountConversationBackground(
    root.querySelector('.inspiration-background'),
    root.querySelector('.inspiration-background-toggle'),
    signal,
  );

  function showNotice(message) {
    if (!active) return;
    noticeText.textContent = message instanceof Error ? message.message : String(message || '操作失败');
    notice.hidden = false;
  }

  function hideNotice() {
    notice.hidden = true;
    noticeText.textContent = '';
  }

  function clearPendingFiles(attachments = []) {
    const kept = new Set(attachments.map((item) => item.id));
    for (const [id, entry] of pendingFiles) {
      if (kept.has(id)) continue;
      URL.revokeObjectURL(entry.url);
      pendingFiles.delete(id);
    }
  }

  async function apiJson(url, options = {}) {
    const response = await fetch(url, { ...options, signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.detail || body.error || `HTTP ${response.status}`);
    }
    return response.json();
  }

  function managedSources() {
    const sources = new Map([...externalSources, TEST_SOURCE].map((source) => [source.id, source]));
    const ordered = [];
    for (const preference of sourcePreferences) {
      const source = sources.get(preference.id);
      if (!source) continue;
      ordered.push({ ...source, name: preference.name || source.name, enabled: preference.enabled !== false });
      sources.delete(source.id);
    }
    return [...ordered, ...[...sources.values()].map((source) => ({ ...source, enabled: true }))];
  }

  const visibleSources = () => managedSources().filter((source) => source.enabled);
  const getExternalSource = () => visibleSources().find((source) => selectedSource === 'all'
    ? source.id !== TEST_SOURCE.id : source.id === selectedSource);

  async function loadExternalItems(source) {
    if (!source.version || loadingItems.has(source.id) || externalItems.get(source.id)?.version === source.version) return;
    loadingItems.add(source.id);
    try {
      const payload = await apiJson('/api/inspiration/items?source=' + encodeURIComponent(source.id), { signal: AbortSignal.timeout(10000) });
      if (!active) return;
      externalItems.set(source.id, payload);
      itemErrors.delete(source.id);
    } catch (error) {
      if (active && error.name !== 'AbortError') itemErrors.set(source.id, error.message || '加载失败');
    } finally {
      loadingItems.delete(source.id);
      if (active && getExternalSource()?.id === source.id) renderDiscovery();
    }
  }

  function refreshSources() {
    if (sourceRequest) return sourceRequest;
    sourceRequest = (async () => {
      try {
        const payload = await apiJson('/api/inspiration/sources', { signal: AbortSignal.timeout(10000) });
        if (!active) return;
        const sourceBefore = getExternalSource();
        const wasLoaded = sourcesLoaded;
        externalSources = payload.sources;
        sourcesLoaded = true;
        sourceError = '';
        const source = getExternalSource();
        if (source) await loadExternalItems(source);
        if (!active) return;
        if (manualSync?.waiting) {
          const completed = manualSync.ids.map((id) => externalSources.find((source) => source.id === id));
          if (completed.every((source) => source && !source.syncing)) {
            finishSync(completed.filter((entry) => entry.error || itemErrors.has(entry.id)).map((entry) => entry.id));
          } else if (Date.now() >= manualSync.deadline) {
            sourceError = '暂时无法确认同步结果，请稍后再试';
            finishSync(manualSync.ids.filter((id, index) => !completed[index] || completed[index].syncing || completed[index].error));
          }
        }
        if (activeDialog?.kind === 'sources') insertMissingSourceRows();
        renderSourceTabs();
        renderSourceStatus();
        if ((!wasLoaded && selectedSource === 'all') || source?.id !== sourceBefore?.id || (source && !externalItems.get(source.id)?.items.length
          && (source.version !== sourceBefore?.version || source.syncing !== sourceBefore?.syncing))) {
          renderWaterfall(getDiscoveryData());
        }
      } catch (error) {
        if (active && error.name !== 'AbortError') {
          sourceError = error.message || '加载失败';
          if (manualSync?.waiting && Date.now() >= manualSync.deadline) {
            sourceError = '暂时无法确认同步结果，请稍后再试';
            finishSync(manualSync.ids);
          }
          if (sourcesLoaded) renderSourceStatus();
          else renderDiscovery();
        }
      } finally {
        sourceRequest = null;
        clearTimeout(sourceTimer);
        if (active) sourceTimer = setTimeout(refreshSources,
          manualSync?.waiting || externalSources.some((source) => source.syncing) ? 1800 : 30000);
      }
    })();
    return sourceRequest;
  }

  function finishSync(failedIds) {
    syncFeedback = { ids: manualSync.ids, failedIds };
    manualSync = null;
    syncFeedbackTimer = setTimeout(() => {
      syncFeedback = null;
      renderSourceStatus();
    }, 2400);
  }

  async function syncSources(source) {
    if (manualSync || externalSources.some((entry) => entry.syncing)) return;
    const ids = externalSources.filter((entry) => entry.canSync && (!source || source === entry.id)).map((entry) => entry.id);
    if (!ids.length) return;
    clearTimeout(syncFeedbackTimer);
    syncFeedback = null;
    sourceError = '';
    manualSync = { ids, waiting: false, deadline: 0 };
    renderSourceStatus();
    try {
      await apiJson('/api/inspiration/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
        signal: AbortSignal.timeout(10000),
      });
      for (const id of ids) itemErrors.delete(id);
      // Ignore any poll that was already in flight when the sync was queued.
      if (sourceRequest) await sourceRequest;
      if (!active) return;
      manualSync.waiting = true;
      manualSync.deadline = Date.now() + 60000;
      await refreshSources();
    } catch (error) {
      if (!active) return;
      sourceError = error.message || '同步请求失败';
      finishSync(ids);
      renderSourceStatus();
    }
  }

  let lightboxLoader;
  let templatesLoader;
  let templateHost;
  const lightbox = () => {
    lightboxLoader ||= createImageLightboxLoader({
      icons,
      getPlatforms: () => composer?.getPlatforms() || [],
      allowedActions: [],
      onAction: () => false,
    }, (cause) => showNotice(cause || '图片预览加载失败'));
    return lightboxLoader;
  };
  const templatesModal = () => {
    templatesLoader ||= createPromptTemplateLibraryLoader({
      icons,
      onLoadError: (message) => showNotice(message),
      onApplyPrompt: ({ content, mode }) => templateHost?.apply(content, mode) ?? false,
      onPersistState: async (payload) => {
        const response = await fetch('/api/prompt-templates', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!response.ok) throw new Error('模板保存失败');
      },
      onPersistImage: async (file, name) => {
        const body = new FormData();
        body.append('file', file);
        body.append('name', name || file.name);
        const response = await fetch('/api/templates/assets', { method: 'POST', body });
        if (!response.ok) throw new Error('模板图片上传失败');
        return (await response.json()).url;
      },
    });
    return templatesLoader;
  };

  const store = createConversationStore({
    onError: (error) => {
      if (active && !navigating) showNotice(error);
    },
  });

  function updateComposerBusy() {
    composer?.setBusy(false, { submitting: submitting || uploading });
  }

  function renderTargetMenu() {
    const selected = targetConversationId === 'new'
      ? null
      : conversations.find((item) => item.id === targetConversationId);
    if (targetConversationId !== 'new' && conversationsLoaded && !selected) {
      targetConversationId = 'new';
    }
    targetLabel.textContent = selected ? (selected.title || '未命名对话') : '新建对话';

    const sorted = [...conversations].sort((a, b) => (
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
      || String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
    ));
    const options = [
      `<button type="button" class="inspiration-target-option${targetConversationId === 'new' ? ' is-selected' : ''}" role="menuitemradio" aria-checked="${targetConversationId === 'new'}" data-target-id="new">${icon('template-add')}<span>新建对话</span></button>`,
    ];
    if (conversationsError) {
      options.push(`<div class="inspiration-target-divider"></div><div class="inspiration-target-empty">加载对话失败：${escapeHtml(conversationsError)}</div>`);
    } else if (!conversationsLoaded) {
      options.push(`<div class="inspiration-target-divider"></div><div class="inspiration-target-empty">正在读取对话…</div>`);
    } else if (sorted.length) {
      options.push(`<div class="inspiration-target-divider"></div>`);
      for (const item of sorted.slice(0, 20)) {
        const checked = item.id === targetConversationId;
        options.push(`<button type="button" class="inspiration-target-option${checked ? ' is-selected' : ''}" role="menuitemradio" aria-checked="${checked}" data-target-id="${escapeHtml(item.id)}" title="${escapeHtml(item.title || '未命名对话')}">${icon('chat-history')}<span>${escapeHtml(item.title || '未命名对话')}</span></button>`);
      }
    }
    targetMenu.innerHTML = options.join('');
  }

  async function loadConversations() {
    conversationsError = '';
    try {
      const data = await apiJson('/api/conversations?search=');
      if (!active) return;
      conversations = Array.isArray(data.items) ? data.items : [];
      conversationsLoaded = true;
    } catch (error) {
      if (!active || error.name === 'AbortError') return;
      conversationsError = error.message || '请求失败';
    }
    renderTargetMenu();
  }

  function renderProjects() {
    const newCard = `<button type="button" class="inspiration-project-card is-new" data-action="new-project">${icon('template-add')}<span>新建画布</span></button>`;
    if (projectsError) {
      projectsHost.innerHTML = `${newCard}<div class="inspiration-empty inspiration-projects-error"><p>最近画布加载失败：${escapeHtml(projectsError)}</p><button type="button" data-action="retry-projects">重试</button></div>`;
      return;
    }
    if (projectsLoading || !projectsIndex) {
      projectsHost.innerHTML = `${newCard}`;
      return;
    }
    const recent = [...(projectsIndex.projects || [])]
      .sort((a, b) => (Date.parse(b.lastOpenedAt || b.updatedAt || b.createdAt) || 0) - (Date.parse(a.lastOpenedAt || a.updatedAt || a.createdAt) || 0))
      .slice(0, 2);

    const cards = recent.map((meta) => {
      const preview = projectPreviews.get(meta.id);
      const rawImage = preview?.images?.[0] ? projectAssetUrl(preview.images[0], meta.id) : '';
      const validImage = rawImage && (rawImage.startsWith('/api/projects/') || rawImage.startsWith('/api/assets/')) ? rawImage : '';
      const thumb = validImage ? (thumbnailUrl(validImage, 512) || validImage) : '';
      const timeLabel = formatProjectTime(meta.updatedAt || meta.createdAt);
      const countText = preview && Number.isFinite(preview.nodeCount) ? `${preview.nodeCount}个节点 · ` : '';
      const metaText = `${countText}${timeLabel ? `${timeLabel} 修改` : '最近打开'}`;
      return `
        <button type="button" class="inspiration-project-card" data-action="open-project" data-project-id="${escapeHtml(meta.id)}">
          ${thumb ? `<img class="inspiration-project-thumb" loading="lazy" src="${escapeHtml(thumb)}" data-fallback-src="${escapeHtml(validImage)}" alt="">` : '<div class="inspiration-project-empty" aria-hidden="true"></div>'}
          <span class="inspiration-project-badge">最近</span>
          <span class="inspiration-project-overlay">
            <span class="inspiration-project-title">${escapeHtml(meta.name || '未命名画布')}</span>
            <span class="inspiration-project-meta">${escapeHtml(metaText)}</span>
          </span>
        </button>
      `;
    });
    projectsHost.innerHTML = [newCard, ...cards].join('');
    for (const img of projectsHost.querySelectorAll('.inspiration-project-thumb')) {
      img.addEventListener('error', () => {
        const fallback = img.dataset.fallbackSrc;
        if (fallback && img.getAttribute('src') !== fallback) {
          img.setAttribute('src', fallback);
        } else {
          img.replaceWith(Object.assign(document.createElement('div'), { className: 'inspiration-project-empty' }));
        }
      }, { once: true });
    }
  }

  async function loadProjects() {
    projectsLoading = true;
    projectsError = '';
    renderProjects();
    try {
      projectsIndex = await apiJson('/api/projects');
      if (!active) return;
      projectsLoading = false;
      renderProjects();
      const recent = [...(projectsIndex.projects || [])]
        .sort((a, b) => (Date.parse(b.lastOpenedAt || b.updatedAt || b.createdAt) || 0) - (Date.parse(a.lastOpenedAt || a.updatedAt || a.createdAt) || 0))
        .slice(0, 2);
      await Promise.all(recent.map(async (meta) => {
        try {
          const preview = await apiJson(`/api/projects/${encodeURIComponent(meta.id)}/preview`);
          if (!active) return;
          projectPreviews.set(meta.id, preview);
          renderProjects();
        } catch {}
      }));
    } catch (error) {
      if (!active || error.name === 'AbortError') return;
      projectsLoading = false;
      projectsError = error.message || '加载失败';
      renderProjects();
    }
  }

  async function openCanvas(projectId, isNew = false, preview = null, destination = window) {
    await apiJson(`/api/projects/${encodeURIComponent(projectId)}/activate`, { method: 'POST' });
    if (!active) return;
    const params = new URLSearchParams({ projectId });
    if (isNew) params.set('new', '1');
    if (preview) {
      params.set('inspiration', preview.id);
      if (preview.imageIndex) params.set('inspirationImage', preview.imageIndex);
      if (preview.version) params.set('inspirationVersion', preview.version);
      params.set('inspirationImport', crypto.randomUUID());
    }
    if (destination.closed) throw new Error('画布标签页已关闭');
    destination.location.href = new URL(`/canvas.html?${params}`, location.origin).href;
  }

  function describeWaterfallControl(el) {
    if (!(el instanceof Element) || !waterfallHost.contains(el)) return null;
    const action = el.getAttribute('data-action');
    if (!action) return null;
    return {
      action,
      kind: el.getAttribute('data-kind') || '',
      id: el.getAttribute('data-id') || '',
    };
  }

  function findWaterfallControl(desc) {
    if (!desc?.action) return null;
    for (const candidate of waterfallHost.querySelectorAll('[data-action]')) {
      if (
        candidate.getAttribute('data-action') === desc.action
        && (candidate.getAttribute('data-kind') || '') === desc.kind
        && (candidate.getAttribute('data-id') || '') === desc.id
      ) {
        return candidate;
      }
    }
    return null;
  }

  function externalInspiration(row) {
    const source = row.id.split(':', 1)[0];
    const version = externalItems.get(source)?.version;
    return {
      ...row,
      source,
      version,
      name: row.title,
      content: row.prompt,
      image: row.image ? inspirationMediaUrl('thumbnail', row.id, version) : '',
      ratio: Number.isInteger(row.width) && row.width > 0 && Number.isInteger(row.height) && row.height > 0
        ? `${row.width} / ${row.height}` : '4 / 3',
      favorite: localFavorites.builtin.has(row.id),
    };
  }

  function getDiscoveryData() {
    const source = getExternalSource();
    const allItems = source ? externalItems.get(source.id)?.items || [] : [];
    const normalizedQuery = searchQuery.trim().toLocaleLowerCase('zh-CN');
    const categoryCounts = new Map();
    const filtered = [];
    let preCategoryCount = 0;
    for (const item of allItems) {
      const tags = item.tags || [];
      const matches = (!favoritesOnly || localFavorites.builtin.has(item.id)) && (!normalizedQuery
        || [item.title, item.prompt, item.author, ...tags]
          .join('\n').toLocaleLowerCase('zh-CN').includes(normalizedQuery));
      for (const tag of tags) categoryCounts.set(tag, (categoryCounts.get(tag) || 0) + Number(matches));
      if (!matches) continue;
      preCategoryCount++;
      if (selectedCategory === 'all' || tags.includes(selectedCategory)) filtered.push(item);
    }
    return { source, allItems, normalizedQuery, preCategoryCount, categoryCounts, filtered };
  }

  function renderWaterfall({ source, allItems, normalizedQuery, filtered }) {
    waterfallObserver.unobserve(waterfallEnd);
    waterfallEnd.hidden = true;
    waterfallBatch = null;
    const isLoading = source && (loadingItems.has(source.id) || source.syncing);
    const loadError = source && itemErrors.get(source.id);
    if ((!sourcesLoaded && !sourceError) || (!allItems.length && isLoading)) {
      waterfallHost.innerHTML = '<div class="inspiration-empty"><p>正在加载内容…</p></div>';
      return;
    }
    if (!filtered.length) {
      const hasFilters = allItems.length && (normalizedQuery || favoritesOnly || selectedCategory !== 'all');
      const message = loadError ? '内容加载失败：' + loadError
        : hasFilters ? '当前筛选条件下暂无内容'
          : source?.id === TEST_SOURCE.id ? '此来源仅供测试'
            : source ? '暂未获取到案例' : '暂无可显示的来源';
      const action = !loadError && hasFilters ? '<button type="button" data-action="reset-filters">重置筛选</button>' : '';
      waterfallHost.innerHTML = `<div class="inspiration-empty"><p>${escapeHtml(message)}</p>${action}</div>`;
      return;
    }

    const cols = Math.max(1, columnCount);
    const focusedDesc = describeWaterfallControl(document.activeElement);
    const triggerDesc = describeWaterfallControl(dialogTrigger);
    waterfallHost.innerHTML = `<div class="inspiration-waterfall">${'<div class="inspiration-column"></div>'.repeat(cols)}</div>`;
    waterfallBatch = {
      filtered,
      renderedCount: 0,
      cards: [],
      columns: Array.from(waterfallHost.firstElementChild.children, (element) => ({ element, weight: 0 })),
    };
    appendWaterfallCards();
    if (triggerDesc) dialogTrigger = findWaterfallControl(triggerDesc) || dialogTrigger;
    if (focusedDesc) findWaterfallControl(focusedDesc)?.focus({ preventScroll: true });
  }

  function appendWaterfallCards() {
    const { filtered, renderedCount, columns } = waterfallBatch;
    const cards = filtered.slice(renderedCount, displayedCount).map(externalInspiration);
    const priorityImage = renderedCount === 0 ? cards.slice(0, columns.length).find((item) => item.image) : null;
    const html = columns.map(() => '');
    for (const [index, item] of cards.entries()) {
      let shortest = 0;
      for (let i = 1; i < columns.length; i += 1) {
        if (columns[i].weight < columns[shortest].weight) shortest = i;
      }
      columns[shortest].weight += ratioWeight(item.ratio);
      html[shortest] += renderCard(item, item === priorityImage, renderedCount + index);
    }
    columns.forEach(({ element }, i) => {
      if (!html[i]) return;
      const previous = element.children.length;
      element.insertAdjacentHTML('beforeend', html[i]);
      for (let j = previous; j < element.children.length; j += 1) {
        const card = element.children[j];
        waterfallBatch.cards[Number(card.dataset.itemIndex)] = card;
      }
    });
    const previousTail = waterfallBatch.cards[renderedCount - 1]?.querySelector('.inspiration-card-fav');
    if (previousTail) previousTail.tabIndex = -1;
    waterfallBatch.renderedCount += cards.length;
    const tail = waterfallBatch.cards[waterfallBatch.renderedCount - 1];
    if (tail) tail.querySelector('.inspiration-card-fav').tabIndex = 0;
    waterfallEnd.hidden = waterfallBatch.renderedCount >= filtered.length;
    waterfallObserver.unobserve(waterfallEnd);
    if (!waterfallEnd.hidden) waterfallObserver.observe(waterfallEnd);
  }

  function renderSourceTabs() {
    const sources = [{ id: 'all', name: '全部' }, ...visibleSources()];
    const focusedId = sourceTabs.contains(document.activeElement) ? document.activeElement.dataset.source : null;
    const currentTabs = [...sourceTabs.children];
    if (currentTabs.length !== sources.length || sources.some(({ id, name }, index) =>
      currentTabs[index].dataset.source !== id || currentTabs[index].textContent !== name)) {
      sourceTabs.innerHTML = sources.map(({ id, name }) => `
        <button type="button" class="inspiration-tab" role="tab" id="inspiration-tab-${escapeHtml(id)}"
          aria-controls="inspiration-source-panel" data-source="${escapeHtml(id)}">${escapeHtml(name)}</button>
      `).join('');
      if (focusedId) [...sourceTabs.children].find((tab) => tab.dataset.source === focusedId)?.focus({ preventScroll: true });
    }
    const focusedTab = sourceTabs.contains(document.activeElement) ? document.activeElement : null;
    for (const tab of sourceTabs.children) {
      const selected = tab.dataset.source === selectedSource;
      tab.classList.toggle('is-active', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = (focusedTab ? tab === focusedTab : selected) ? 0 : -1;
    }
    sourcePanel.setAttribute('aria-labelledby', `inspiration-tab-${selectedSource}`);
  }

  function renderSyncButton(button, source, syncing, available) {
    const loading = source ? source.syncing || manualSync?.ids.includes(source.id) : syncing;
    const feedback = syncFeedback && (!source || syncFeedback.ids.includes(source.id));
    const failed = feedback && (source ? syncFeedback.failedIds.includes(source.id) : syncFeedback.failedIds.length > 0);
    const state = feedback ? (failed ? 'error' : 'success') : loading ? 'loading' : 'idle';
    const label = MORPHING_BUTTON_LABELS[state];
    button.disabled = !available;
    button.setAttribute('aria-disabled', String(!available || syncing));
    if (button.dataset.state === state) return;
    button.dataset.state = state;
    button.setAttribute('aria-label', label);
    button.title = label;
    if (!syncViews.has(button)) {
      syncViews.set(button, mountMorphingButtonContent(button.firstElementChild, SYNC_ICON, Boolean(source)));
    }
    syncViews.get(button).render(state);
  }

  function renderSourceStatus() {
    const syncing = Boolean(manualSync) || externalSources.some((source) => source.syncing);
    const current = getExternalSource();
    const itemError = current && itemErrors.get(current.id);
    const status = itemError ? `新版目录加载失败${externalItems.get(current.id)?.items.length ? '，仍显示上次内容' : ''}：${itemError}`
      : sourceError || (current?.error && `${current.error}${current.count ? '，已保留上次内容' : ''}`) || '';
    sourceStatus.hidden = !status;
    sourceStatus.firstElementChild.textContent = status;
    sourceStatus.lastElementChild.hidden = !itemError;
    renderSyncButton(syncAllButton, null, syncing, externalSources.some((source) => source.canSync));
    const announcement = syncFeedback
      ? MORPHING_BUTTON_LABELS[syncFeedback.failedIds.length ? 'error' : 'success'] : '';
    const inManager = activeDialog?.kind === 'sources';
    for (const element of root.querySelectorAll('.inspiration-sync-announcement')) {
      const text = dialogHost.contains(element) === inManager ? announcement : '';
      if (element.textContent !== text) element.textContent = text;
    }
    const count = visibleSources().reduce((sum, source) => sum + source.count, 0);
    catalogCount.textContent = externalSources.length ? `· ${count.toLocaleString('zh-CN')} 个案例` : '';
    if (activeDialog?.kind !== 'sources') return;
    const managerStatus = dialogHost.querySelector('.inspiration-source-manager-status');
    managerStatus.textContent = sourceError || (sourcesLoaded ? '' : '正在加载来源…');
    managerStatus.hidden = !managerStatus.textContent;
    for (const row of dialogHost.querySelectorAll('[data-manage-source]')) {
      const source = row.dataset.manageSource === TEST_SOURCE.id ? TEST_SOURCE
        : externalSources.find((entry) => entry.id === row.dataset.manageSource);
      if (!source) continue;
      const note = source.id === TEST_SOURCE.id ? '仅供测试' : source.error || (source.checkedAt
        ? '同步于 ' + new Date(source.checkedAt * 1000).toLocaleString('zh-CN') : '等待首次同步');
      row.querySelector('.inspiration-managed-count').textContent = `${source.count.toLocaleString('zh-CN')} 条`;
      row.querySelector('.inspiration-managed-time').textContent = note;
      renderSyncButton(row.querySelector('[data-action="sync-source"]'), source, syncing, source.canSync);
    }
  }

  function renderCategories({ source, preCategoryCount, categoryCounts }) {
    tagSearchClear.hidden = !tagQuery;
    const selected = document.activeElement?.dataset.category;
    const normalizedTag = tagQuery.trim().toLocaleLowerCase('zh-CN');
    const leaderCategories = source?.id === 'leader-image' ? LEADER_CATEGORIES : null;
    const label = (name) => leaderCategories?.get(name) || name;
    const matches = (name) => name === selectedCategory || label(name).toLocaleLowerCase('zh-CN').includes(normalizedTag);
    const categoryNames = [
      ...[...(leaderCategories?.keys() || [])].filter((name) => categoryCounts.has(name) && matches(name)),
      ...[...categoryCounts.keys()]
        .filter((name) => !leaderCategories?.has(name) && matches(name))
        .sort((left, right) => categoryCounts.get(right) - categoryCounts.get(left) || left.localeCompare(right, 'zh-CN')),
    ];
    categoriesHost.innerHTML = ['all', ...categoryNames].map((name) => `
      <button type="button" class="inspiration-category${selectedCategory === name ? ' is-active' : ''}" aria-pressed="${selectedCategory === name}" data-category="${escapeHtml(name)}">
        <span>${name === 'all' ? '全部' : escapeHtml(label(name))}</span>
        <span class="inspiration-category-count">${name === 'all' ? preCategoryCount : categoryCounts.get(name)}</span>
      </button>
    `).join('');
    if (normalizedTag && !categoryNames.length) categoriesHost.insertAdjacentHTML('beforeend', '<p class="inspiration-tag-empty">没有匹配的标签</p>');
    if (selected) [...categoriesHost.children].find((button) => button.dataset.category === selected)?.focus({ preventScroll: true });
  }

  function renderDiscovery() {
    renderSourceTabs();
    renderSourceStatus();
    searchClear.hidden = !searchQuery;
    favoritesButton.classList.toggle('is-active', favoritesOnly);
    favoritesButton.setAttribute('aria-pressed', String(favoritesOnly));
    const discovery = getDiscoveryData();
    renderCategories(discovery);

    renderWaterfall(discovery);
  }

  function renderCard(item, prioritizeImage, index) {
    const image = item.image && !failedImages.has(item.image)
      ? `<img class="inspiration-external-image" src="${escapeHtml(item.image)}" alt="" decoding="async" ${prioritizeImage ? 'fetchpriority="high"' : 'loading="lazy"'}>` : '';
    return `
      <article class="inspiration-card inspiration-external-card" data-item-index="${index}" data-item-kind="external" data-item-id="${escapeHtml(item.id)}">
        <div class="inspiration-card-media inspiration-external-media" style="aspect-ratio: ${item.ratio}">
          <button type="button" class="inspiration-card-open" tabindex="${index === 0 ? 0 : -1}" data-action="open-detail" data-kind="external" data-id="${escapeHtml(item.id)}" aria-label="查看 ${escapeHtml(item.name)} 详情">
            ${image}<span class="inspiration-external-cover-fallback" aria-hidden="true">暂无封面</span>
          </button>
          <button type="button" class="inspiration-card-fav${item.favorite ? ' is-active' : ''}" tabindex="-1" data-action="toggle-favorite" data-kind="external" data-id="${escapeHtml(item.id)}" aria-label="${item.favorite ? '取消收藏' : '收藏'}" aria-pressed="${item.favorite}">${FAVORITE_ICON}</button>
        </div>
        <h3 class="inspiration-card-title" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h3>
      </article>
    `;
  }

  function findItem(id) {
    const row = externalItems.get(id.split(':')[0])?.items.find((item) => item.id === id);
    return row ? externalInspiration(row) : null;
  }

  function applyInspirationPrompt(content, mode = 'replace') {
    const current = composer.getValue();
    composer.setValue({ prompt: mergePrompt(current.prompt, content, mode) });
    if (activeDialog?.kind !== 'preview') composerShell.scrollIntoView({ behavior: 'smooth', block: 'center' });
    composer.focus();
  }

  function toggleFavorite(id) {
    const bucket = localFavorites.builtin;
    if (bucket.has(id)) bucket.delete(id);
    else bucket.add(id);
    writeLocalFavorites(localFavorites);
    renderDiscovery();
  }

  function closeDialog() {
    if (!activeDialog) return;
    const { kind } = activeDialog;
    if (kind === 'preview') {
      activeDialog.imageView?.destroy();
      clearTimeout(activeDialog.copyNoticeTimer);
      targetDropdown.open = false;
      hero.insertBefore(composerShell, projectsHost);
      hero.insertBefore(notice, projectsHost);
      setPreviewMode(false);
    }
    activeDialog = null;
    dialogFocusTrap?.release();
    dialogFocusTrap = null;
    dialogHost.hidden = true;
    dialogHost.classList.remove('is-preview');
    if (kind === 'sources') {
      clearSourceDrag();
      if (active) saveSourceManager();
    }
    for (const [button, view] of syncViews) {
      if (!dialogHost.contains(button)) continue;
      view.destroy();
      syncViews.delete(button);
    }
    dialogHost.replaceChildren();
    if (active) (dialogTrigger?.isConnected ? dialogTrigger : favoritesButton).focus({ preventScroll: true });
    dialogTrigger = null;
  }

  function focusDialog() {
    dialogFocusTrap?.release();
    dialogFocusTrap = trapFocus(dialogHost, { restoreFocus: false });
    dialogHost.querySelector('[data-action="close-dialog"]')?.focus();
  }

  function sourceManagerRow(source) {
    const url = safeSourceLink(source.url);
    const id = escapeHtml(source.id);
    const name = escapeHtml(source.name);
    return `<div class="inspiration-managed-source" data-manage-source="${id}">
      <button type="button" class="inspiration-managed-button inspiration-managed-grip" data-sort-source aria-label="调整${name}的顺序" title="拖动排序，或按上下方向键">⠿</button>
      <div class="inspiration-managed-info">
        <div class="inspiration-managed-title">
          <strong>${name}</strong>
          <input class="inspiration-managed-name" type="text" aria-label="来源名称" maxlength="64" value="${name}" hidden>
          ${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(url)}"><span>${escapeHtml(url)}</span>${EXTERNAL_LINK}</a>` : ''}
        </div>
        <div class="inspiration-managed-status" role="status">
          <span>${escapeHtml(source.license || SOURCE_LICENSE_FALLBACK)}</span><span class="inspiration-managed-count"></span><span class="inspiration-managed-time"></span>
        </div>
      </div>
      <button type="button" class="inspiration-managed-button inspiration-sync-button" data-action="sync-source" data-id="${id}" aria-label="同步" title="同步"><span aria-hidden="true">${SYNC_ICON}</span></button>
      <button type="button" class="inspiration-managed-button" data-action="rename-source" aria-label="编辑名称" title="编辑名称">${icon('template-edit')}</button>
      <label class="inspiration-source-toggle">
        <input type="checkbox" role="switch" aria-label="显示${name}" ${source.enabled ? 'checked' : ''}>
        <span aria-hidden="true"></span>
      </label>
    </div>`;
  }

  function insertMissingSourceRows() {
    const list = dialogHost.querySelector('.inspiration-managed-list');
    const rows = new Map([...list.children].map((row) => [row.dataset.manageSource, row]));
    const sources = managedSources();
    for (const [index, source] of sources.entries()) {
      if (rows.has(source.id)) continue;
      const following = sources.slice(index + 1).map(({ id }) => rows.get(id)).find(Boolean);
      if (following) following.insertAdjacentHTML('beforebegin', sourceManagerRow(source));
      else list.insertAdjacentHTML('beforeend', sourceManagerRow(source));
    }
  }

  function saveSourceManager() {
    const rows = [...dialogHost.querySelectorAll('[data-manage-source]')];
    const original = managedSources();
    const preferences = rows.map((row) => {
      const id = row.dataset.manageSource;
      const name = row.querySelector('.inspiration-managed-name').value.trim() || row.querySelector('strong').textContent;
      return { id, name, enabled: row.querySelector('[role="switch"]').checked };
    });
    const changed = preferences.some(({ id, name, enabled }, index) => {
      const previous = original[index];
      return previous?.id !== id || previous.name !== name || previous.enabled !== enabled;
    });
    if (!changed) return;
    const previousSourceId = getExternalSource()?.id;
    const updated = new Set(preferences.map(({ id }) => id));
    sourcePreferences = [...preferences, ...sourcePreferences.filter(({ id }) => !updated.has(id))];
    try { localStorage.setItem(STORAGE_KEYS.inspirationSourcePreferences, JSON.stringify(sourcePreferences)); } catch {}
    if (selectedSource !== 'all' && !visibleSources().some(({ id }) => id === selectedSource)) selectedSource = 'all';
    renderSourceTabs();
    renderSourceStatus();
    if (getExternalSource()?.id === previousSourceId) return;
    selectedCategory = 'all';
    displayedCount = EXTERNAL_BATCH_SIZE;
    // Close and paint the dialog before rebuilding the gallery.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!active) return;
      const current = getExternalSource();
      if (current) void loadExternalItems(current);
      renderDiscovery();
    }));
  }

  function finishSourceName(input, cancel = false) {
    const row = input.closest('[data-manage-source]');
    const title = row.querySelector('strong');
    const name = (!cancel && input.value.trim()) || title.textContent;
    input.value = title.textContent = name;
    row.querySelector('[role="switch"]').setAttribute('aria-label', '显示' + name);
    row.querySelector('[data-sort-source]').setAttribute('aria-label', '调整' + name + '的顺序');
    input.hidden = true;
    title.hidden = false;
  }

  function animateSourceRow(row, previousTop) {
    row.getAnimations().forEach((animation) => animation.cancel());
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const offset = previousTop - row.getBoundingClientRect().top;
    if (!offset) return;
    row.animate([{ transform: 'translateY(' + offset + 'px)' }, { transform: 'none' }], {
      duration: 320,
      easing: 'ease-out',
    });
  }

  function moveSourceRow(row, before) {
    if (before === row || before === row.nextElementSibling) return false;
    const list = row.parentElement;
    const moving = [...list.children].filter((entry) => !entry.classList.contains('is-dragging'));
    const previousTops = moving.map((entry) => entry.getBoundingClientRect().top);
    if (list.moveBefore) list.moveBefore(row, before);
    else list.insertBefore(row, before);
    moving.forEach((entry, index) => animateSourceRow(entry, previousTops[index]));
    return true;
  }

  function announceSourcePosition(row) {
    const position = [...row.parentElement.children].indexOf(row) + 1;
    dialogHost.querySelector('.inspiration-source-sort-status').textContent = row.querySelector('strong').textContent + '已移到第 ' + position + ' 项';
  }

  function clearSourceDrag(cancel = false, settle = false) {
    if (!sourceDrag) return;
    const { list, row, id, originalNext, started } = sourceDrag;
    sourceDrag = null;
    if (list.hasPointerCapture(id)) list.releasePointerCapture(id);
    if (!started) return;
    const previousTop = row.getBoundingClientRect().top;
    const positionChanged = row.nextElementSibling !== originalNext;
    if (cancel && positionChanged) moveSourceRow(row, originalNext);
    row.style.transform = '';
    row.classList.remove('is-dragging');
    list.classList.remove('is-sorting');
    if (settle) {
      animateSourceRow(row, previousTop);
      row.querySelector('[data-sort-source]').focus({ preventScroll: true });
      if (!cancel && positionChanged) announceSourcePosition(row);
    }
  }

  function updateSourceDrag(clientY) {
    const { list, row, pointerOffset } = sourceDrag;
    const listTop = list.getBoundingClientRect().top;
    // Compare layout positions to keep reordering steady while rows animate.
    const before = [...list.children].find((entry) => entry !== row
      && clientY < listTop + entry.offsetTop + entry.offsetHeight / 2);
    moveSourceRow(row, before || null);
    row.style.transform = 'translateY(' + (clientY - pointerOffset - listTop - row.offsetTop) + 'px)';
  }

  function openSourceManager(trigger) {
    dialogTrigger = trigger;
    activeDialog = { kind: 'sources' };
    dialogHost.hidden = false;
    dialogHost.innerHTML = `
      <section class="inspiration-source-manager" role="dialog" aria-modal="true" aria-labelledby="inspiration-dialog-title">
        <header class="inspiration-dialog-head">
          <h2 id="inspiration-dialog-title">灵感来源</h2>
          <button type="button" class="inspiration-dialog-close" data-action="close-dialog" aria-label="关闭弹窗">${icon('template-close')}</button>
        </header>
        <div class="inspiration-source-manager-body">
          <p>选择想浏览的来源，拖动可排序，关闭弹窗后生效。</p>
          <p class="inspiration-source-manager-status" role="status" hidden></p>
          <div class="inspiration-managed-list">${managedSources().map(sourceManagerRow).join('')}</div>
          <span class="inspiration-source-sort-status" role="status"></span>
          <span class="inspiration-sync-announcement" role="status"></span>
        </div>
      </section>`;
    renderSourceStatus();
    focusDialog();
  }

  function inspirationMediaUrl(kind, id, version, index = 0) {
    const params = new URLSearchParams();
    if (index) params.set('image', index);
    if (version) params.set('v', version);
    return `/api/inspiration/${kind}/${encodeURIComponent(id)}${params.size ? `?${params}` : ''}`;
  }

  function setPreviewMode(enabled) {
    container.classList.toggle('has-inspiration-preview', enabled);
    for (const element of previewBackground) element.inert = enabled;
    showBackground(!enabled && active);
  }

  function setPreviewComposer(expanded) {
    dialogHost.querySelector('.inspiration-preview-composer').classList.toggle('is-compact', !expanded);
    if (!expanded) targetDropdown.open = false;
  }

  function updatePreviewFavorite(button, id) {
    const favorite = localFavorites.builtin.has(id);
    const label = favorite ? '取消收藏' : '收藏';
    button.setAttribute('aria-pressed', favorite);
    button.setAttribute('aria-label', label);
    button.title = label;
  }



  function showPreviewImage(preview, index) {
    if (!preview.imageCount) return;
    preview.imageIndex = (index + preview.imageCount) % preview.imageCount;
    const box = dialogHost.querySelector('.inspiration-preview-image-box');
    box.querySelector('img')?.remove();
    box.querySelector('p').hidden = true;
    const img = document.createElement('img');
    img.alt = preview.title;
    img.decoding = 'async';
    img.draggable = false;
    if (preview.imageIndex === 0) img.dataset.thumbnail = preview.cover;
    const url = inspirationMediaUrl('preview', preview.id, preview.version, preview.imageIndex);
    const download = dialogHost.querySelector('.inspiration-preview-download');
    download.href = url;
    download.hidden = false;
    dialogHost.querySelector('[data-action="send-to-canvas"]').disabled = false;
    dialogHost.querySelector('.inspiration-preview-image-count').textContent = `${preview.imageIndex + 1} / ${preview.imageCount}`;
    box.append(img);
    preview.imageView.setImage(img);
    img.src = url;
  }

  function openPreview(id, trigger) {
    const item = findItem(id);
    if (!item) return;
    const title = escapeHtml(item.name);
    const fileName = item.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 100) || '灵感参考';
    const source = managedSources().find((entry) => entry.id === item.source);
    const site = safeSourceLink(source?.url);
    const origin = safeSourceLink(item.url);
    const imageCount = item.image ? item.imageCount || 1 : 0;
    const needsPrompt = !item.content && item.source === 'leader-image' && Boolean(imageCount);
    const preview = { kind: 'preview', id, version: item.version, title: item.name, cover: item.image, imageCount, imageIndex: 0, prompt: item.content || '' };
    const sourceLink = (url, label) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}${EXTERNAL_LINK}</a>`;
    dialogTrigger = trigger;
    activeDialog = preview;
    dialogHost.classList.add('is-preview');
    dialogHost.hidden = false;
    dialogHost.innerHTML = `
      <section class="inspiration-preview" aria-labelledby="inspiration-dialog-title">
        <div class="inspiration-preview-workspace">
          <div class="inspiration-preview-stage">
            <div class="inspiration-preview-image-box">
              <p class="inspiration-preview-unavailable" ${imageCount ? 'hidden' : ''}>暂无可预览的图片</p>
            </div>
            <button type="button" class="inspiration-preview-back" data-action="close-dialog" aria-label="返回灵感" title="返回灵感">${icon('arrow-left')}</button>
            ${imageCount ? `<a class="inspiration-preview-download" download="${escapeHtml(fileName)}" aria-label="下载图片">${icon('preview-download')}下载</a>
              ${imageCount > 1 ? `<button type="button" class="inspiration-preview-step is-previous" data-action="previous-preview-image" aria-label="上一张">${icon('previewArrowLeft')}</button>
                <button type="button" class="inspiration-preview-step is-next" data-action="next-preview-image" aria-label="下一张">${icon('previewArrowRight')}</button>` : ''}
              <div class="inspiration-preview-tools"><span class="inspiration-preview-image-count" aria-live="polite"></span><button type="button" data-action="zoom-preview" aria-label="切换原始大小或适应画面" title="切换原始大小或适应画面" disabled>—</button></div>` : ''}
          </div>
          <div class="inspiration-preview-composer is-compact">
            <button type="button" class="inspiration-preview-composer-collapse" data-action="collapse-preview-composer" aria-label="收起创作框" title="收起创作框">${icon('template-chevron-down')}</button>
          </div>
        </div>
        <aside class="inspiration-preview-details">
          <div class="inspiration-preview-heading">
            <h2 id="inspiration-dialog-title">${title}</h2>
            <button type="button" class="inspiration-preview-fav" data-action="toggle-favorite" data-id="${escapeHtml(id)}">${FAVORITE_ICON}</button>
          </div>
          <div class="inspiration-preview-details-body">
            ${item.author ? `<p class="inspiration-preview-author">${escapeHtml(item.author.startsWith('@') ? item.author : '@' + item.author)}</p>` : ''}
            <section class="inspiration-preview-prompt" aria-label="完整内容">
              <header>
                <span>${icon('inspiration-full-content')}完整内容</span>
                <div class="inspiration-preview-prompt-controls">
                  <span class="inspiration-preview-copy-notice" role="status"></span>
                  <button type="button" data-action="dialog-copy" ${preview.prompt ? '' : 'hidden'}>${icon('template-copy')}复制</button>
                  <button type="button" data-action="retry-preview-prompt" hidden>重试</button>
                </div>
              </header>
              <p tabindex="0">${escapeHtml(preview.prompt || (needsPrompt ? '正在加载提示词…' : '此案例未提供提示词。'))}</p>
            </section>
            ${item.tags?.length ? `<ul class="inspiration-preview-tags" aria-label="标签">${item.tags.map((tag) => `<li>${escapeHtml(tag)}</li>`).join('')}</ul>` : ''}
            ${origin || site ? `<div class="inspiration-preview-source">
              ${site ? sourceLink(site, '原站') : ''}
              ${origin && origin !== site ? sourceLink(origin, '当前内容') : ''}
            </div>` : ''}
            <footer class="inspiration-preview-actions">
              <button type="button" data-action="make-similar" ${preview.prompt ? '' : 'disabled'}>${CHAT_ICON}做同款</button>
              <button type="button" data-action="send-to-canvas" ${imageCount ? '' : 'disabled'}>${PROJECTS_ICON}发送到画布</button>
            </footer>
          </div>
        </aside>
      </section>`;
    dialogHost.querySelector('.inspiration-preview-composer').append(composerShell, notice);
    if (imageCount) preview.imageView = mountInspirationImageView(
      dialogHost.querySelector('.inspiration-preview-image-box'),
      dialogHost.querySelector('[data-action="zoom-preview"]'),
    );
    updatePreviewFavorite(dialogHost.querySelector('.inspiration-preview-fav'), id);
    setPreviewMode(true);
    showPreviewImage(preview, 0);
    dialogHost.querySelector('.inspiration-preview-back').focus({ preventScroll: true });
    if (needsPrompt) void loadPreviewPrompt(preview);
  }

  async function loadPreviewPrompt(preview) {
    const text = dialogHost.querySelector('.inspiration-preview-prompt p');
    const retry = dialogHost.querySelector('[data-action="retry-preview-prompt"]');
    text.textContent = '正在加载提示词…';
    retry.hidden = true;
    try {
      const response = await fetch(inspirationMediaUrl('prompt', preview.id, preview.version), { signal });
      if (response.status === 409) {
        if (activeDialog === preview) text.textContent = '案例已更新，请返回列表重新打开预览。';
        return;
      }
      if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
      const { prompt } = response.ok ? await response.json() : {};
      if (activeDialog !== preview) return;
      preview.prompt = typeof prompt === 'string' ? prompt : '';
      text.textContent = preview.prompt || '此案例未提供提示词。';
      dialogHost.querySelector('[data-action="dialog-copy"]').hidden = !preview.prompt;
      dialogHost.querySelector('[data-action="make-similar"]').disabled = !preview.prompt;
    } catch {
      if (activeDialog !== preview) return;
      text.textContent = '提示词加载失败，请重试。';
      retry.hidden = false;
    }
  }

  function addFiles(files) {
    if (uploading || submitting) return;
    const current = composer.getValue();
    const next = files.slice(0, Math.max(0, 32 - current.attachments.length)).map((file) => {
      const id = crypto.randomUUID();
      const url = URL.createObjectURL(file);
      pendingFiles.set(id, { file, url });
      return { id, name: file.name, url };
    });
    composer.setValue({ attachments: normalizeConversationAttachments([...current.attachments, ...next]) });
    clearPendingFiles(composer.getValue().attachments);
  }

  composer = mountCreationComposer(root.querySelector('.inspiration-composer'), {
    onError: (error) => showNotice(error),
    onChange(value) {
      clearPendingFiles(value.attachments);
    },
    onTemplates(trigger) {
      const isCurrent = () => active;
      templateHost = {
        apply(content, mode) {
          if (!isCurrent()) return false;
          applyInspirationPrompt(content, mode);
          return true;
        },
      };
      return templatesModal().open({ target: { nodeId: 'inspiration' }, trigger, isCurrent });
    },
    onPreview(image, trigger) {
      const imageId = typeof image === 'string' ? image : image.id;
      const attachments = composer.getValue().attachments
        .map((item) => ({ ...item, url: pendingFiles.get(item.id)?.url || item.url }))
        .filter((item) => item.url);
      if (!attachments.length) return;
      lightbox().open({
        imageId,
        images: attachments,
        trigger,
        resolveTrigger: () => (composer.getValue().attachments.some((item) => item.id === imageId) ? trigger : null),
        returnFocusFallback: () => (active ? root.querySelector('.creation-composer__prompt') : null),
      }, () => active);
    },
    onFiles: addFiles,
    async onSubmit(value, options = {}) {
      if (options.cancel || submitting || uploading) return;
      if (!value.prompt?.trim()) {
        showNotice('请输入创作内容');
        return;
      }
      const platformId = value.mode === 'agent' ? value.textPlatformId || value.platformId : value.platformId;
      const model = value.mode === 'agent' ? value.textModel || value.model : value.model;
      if (!platformId || !model) {
        showNotice('请先选择平台和模型');
        return;
      }
      submitting = true;
      updateComposerBusy();
      hideNotice();
      try {
        if (targetConversationId === 'new') {
          const created = await store.create();
          if (!active) return;
          targetConversationId = created.id;
          conversations = [created, ...conversations.filter((item) => item.id !== created.id)];
          conversationsLoaded = true;
          renderTargetMenu();
        } else {
          await store.open(targetConversationId);
          if (value.mode === 'agent' && store.agentBusy) {
            throw new Error('所选对话中仍有进行中的 Agent 任务，请切换为“新建对话”或等待其完成');
          }
        }
        if (!active) return;

        const conversationId = store.current.id;
        const resolvedAttachments = [];
        for (const attachment of value.attachments) {
          const pending = pendingFiles.get(attachment.id);
          if (!pending) {
            resolvedAttachments.push(attachment);
            continue;
          }
          let uploaded = pending.uploads?.get(conversationId);
          if (!uploaded) {
            [uploaded] = await store.upload([pending.file]);
            if (!active) return;
            pending.uploads ||= new Map();
            pending.uploads.set(conversationId, uploaded);
          }
          resolvedAttachments.push(uploaded);
        }

        try { sessionStorage.setItem(CHAT_SELECTION_KEY, conversationId); } catch {}

        await store.submit({ ...value, attachments: resolvedAttachments });
        if (!active) return;

        navigating = true;
        clearPendingFiles([]);
        composer.setValue({
          prompt: '',
          attachments: [],
          ...(value.mode === 'agent' ? { skillId: '' } : {}),
        });

        try {
          await store.save({
            draft: {
              ...editableDraft(value),
              prompt: '',
              attachments: [],
              ...(value.mode === 'agent' ? { skillId: '' } : {}),
            },
            mode: value.mode,
            attachments: [],
          });
        } catch {}
        try {
          await store.dispose();
        } catch {}
        if (!active) return;
        location.hash = '#/chat';
      } catch (error) {
        if (active && !navigating) showNotice(error);
      } finally {
        submitting = false;
        if (active) updateComposerBusy();
      }
    },
  });

  const filterSidebar = root.querySelector('.inspiration-filter-sidebar');
  const sidebarHandle = filterSidebar.querySelector('.inspiration-sidebar-resize');
  const sidebarMinWidth = 200;
  let sidebarMaxWidth = 400;
  let sidebarDrag = null;
  let sidebarDragFrame = 0;

  function updateSidebarRange() {
    if (!sidebarHandle.getClientRects().length) return;
    sidebarMaxWidth = Math.max(sidebarMinWidth, Math.min(400, Math.floor(sourcePanel.clientWidth * 0.45)));
    sidebarHandle.setAttribute('aria-valuemin', sidebarMinWidth);
    sidebarHandle.setAttribute('aria-valuemax', sidebarMaxWidth);
    sidebarHandle.setAttribute('aria-valuenow', Math.min(sidebarMaxWidth, filterSidebar.offsetWidth));
  }

  const clampSidebarWidth = (width) => Math.max(sidebarMinWidth, Math.min(sidebarMaxWidth, Math.round(width)));

  function setSidebarWidth(width) {
    const next = clampSidebarWidth(width);
    sourcePanel.style.setProperty('--inspiration-sidebar-width', `${next}px`);
    sidebarHandle.setAttribute('aria-valuenow', next);
  }

  sidebarHandle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || sidebarDrag) return;
    sidebarDrag = { id: event.pointerId, x: event.clientX, width: filterSidebar.offsetWidth };
    sidebarHandle.setPointerCapture(event.pointerId);
    sidebarHandle.classList.add('is-resizing');
  }, { signal });
  function clearSidebarDrag() {
    if (sidebarDragFrame) cancelAnimationFrame(sidebarDragFrame);
    sidebarDragFrame = 0;
    sidebarDrag = null;
    sidebarHandle.style.removeProperty('translate');
    sidebarHandle.classList.remove('is-resizing');
  }

  sidebarHandle.addEventListener('pointermove', (event) => {
    if (sidebarDrag?.id !== event.pointerId) return;
    sidebarDrag.previewWidth = clampSidebarWidth(sidebarDrag.width + event.clientX - sidebarDrag.x);
    if (sidebarDragFrame) return;
    sidebarDragFrame = requestAnimationFrame(() => {
      sidebarDragFrame = 0;
      sidebarHandle.style.translate = (sidebarDrag.previewWidth - sidebarDrag.width) + 'px';
    });
  }, { signal });
  sidebarHandle.addEventListener('pointerup', (event) => {
    if (sidebarDrag?.id !== event.pointerId) return;
    const width = clampSidebarWidth(sidebarDrag.width + event.clientX - sidebarDrag.x);
    if (width !== sidebarDrag.width) setSidebarWidth(width);
    clearSidebarDrag();
  }, { signal });
  sidebarHandle.addEventListener('lostpointercapture', (event) => {
    if (sidebarDrag?.id === event.pointerId) clearSidebarDrag();
  }, { signal });
  sidebarHandle.addEventListener('keydown', (event) => {
    if (sidebarDrag) return;
    const width = filterSidebar.offsetWidth;
    if (event.key === 'ArrowLeft') setSidebarWidth(width - 16);
    else if (event.key === 'ArrowRight') setSidebarWidth(width + 16);
    else if (event.key === 'Home') setSidebarWidth(sidebarMinWidth);
    else if (event.key === 'End') setSidebarWidth(sidebarMaxWidth);
    else return;
    event.preventDefault();
  }, { signal });

  const resizeObserver = new ResizeObserver(() => {
    if (!active) return;
    updateSidebarRange();
    const width = waterfallHost.clientWidth;
    const nextColumns = columnCountForWidth(width);
    if (nextColumns !== columnCount) {
      columnCount = nextColumns;
      renderDiscovery();
    }
  });
  resizeObserver.observe(waterfallHost);
  updateSidebarRange();

  function createCanvasInWorkspace(workspaceId) {
    return apiJson('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, name: '' }),
    });
  }

  async function createCanvas() {
    const index = projectsIndex || await apiJson('/api/projects');
    const workspaceId = index?.defaultWorkspaceId || index?.workspaces?.[0]?.id;
    if (!workspaceId) throw new Error('未找到可用项目目录');
    const created = await createCanvasInWorkspace(workspaceId);
    await openCanvas(created.id, true);
  }

  function renderCanvasChoice(id, name, isNew = false) {
    const label = escapeHtml(name);
    return `<label class="generation-param-option inspiration-canvas-option">
      <input type="radio" name="canvasTarget" value="${escapeHtml(id)}" ${isNew ? 'data-create-canvas' : ''} required>
      ${isNew ? `<span class="inspiration-canvas-option-icon" aria-hidden="true">${icon('template-add')}</span>` : ''}
      <span class="generation-option-label" title="${label}">${label}</span>
      <span class="generation-option-dot" aria-hidden="true"></span>
    </label>`;
  }

  async function openCanvasPicker() {
    if (canvasPicker.open || activeDialog?.kind !== 'preview') return;
    canvasTargets.replaceChildren();
    canvasScroll.hidden = true;
    canvasTargets.disabled = false;
    canvasSendButton.disabled = true;
    canvasPickerStatus.textContent = '正在加载画布…';
    canvasPickerStatus.hidden = false;
    const request = ++canvasPickerRequest;
    canvasPicker.showModal();
    try {
      const index = await apiJson('/api/projects');
      if (!active || !canvasPicker.open || request !== canvasPickerRequest) return;
      const projects = [...(index.projects || [])].sort((a, b) =>
        (Date.parse(b.lastOpenedAt) || 0) - (Date.parse(a.lastOpenedAt) || 0));
      const recent = projects.filter((project) => Number.isFinite(Date.parse(project.lastOpenedAt))).slice(0, 2);
      const groups = new Map((index.workspaces || []).map(({ id, name }) => [id, { name, entries: [] }]));
      for (const project of projects) {
        const group = groups.get(project.workspaceId);
        if (group) {
          group.entries.push(project);
        } else {
          if (!groups.has('')) groups.set('', { name: '其他画布', entries: [] });
          groups.get('').entries.push(project);
        }
      }
      const renderChoices = (entries) => entries.map(({ id, name }) => renderCanvasChoice(id, name || '未命名画布')).join('');
      canvasTargets.innerHTML = `
        <fieldset class="inspiration-canvas-group">
          <legend>最近打开</legend>
          ${recent.length ? renderChoices(recent) : '<p>暂无最近打开的画布</p>'}
        </fieldset>
        ${[...groups].map(([id, { name, entries }]) => `
          <fieldset class="inspiration-canvas-group">
            <legend>${escapeHtml(name || '未命名项目')}</legend>
            ${id ? renderCanvasChoice(id, '新建画布', true) : ''}
            ${renderChoices(entries)}
          </fieldset>
        `).join('')}`;
      canvasScroll.hidden = false;
      canvasPickerStatus.hidden = Boolean(groups.size);
      canvasPickerStatus.textContent = groups.size ? '' : '暂无可用项目。';
    } catch (error) {
      if (active && canvasPicker.open && request === canvasPickerRequest) {
        canvasPickerStatus.textContent = `画布加载失败：${error.message}`;
      }
    }
  }

  canvasPickerClose.addEventListener('click', () => canvasPicker.close(), { signal });
  canvasPicker.addEventListener('cancel', (event) => {
    if (canvasPickerClose.disabled) event.preventDefault();
  }, { signal });
  if (!('closedBy' in canvasPicker)) {
    let pressedBackdrop = false;
    const isBackdrop = (event) => {
      if (event.target !== canvasPicker) return false;
      const { left, right, top, bottom } = canvasPicker.getBoundingClientRect();
      return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
    };
    canvasPicker.addEventListener('pointerdown', (event) => {
      pressedBackdrop = event.button === 0 && isBackdrop(event);
    }, { signal });
    canvasPicker.addEventListener('click', (event) => {
      const dismiss = pressedBackdrop && isBackdrop(event);
      pressedBackdrop = false;
      if (dismiss && !canvasPickerClose.disabled) canvasPicker.close();
    }, { signal });
  }
  canvasTargets.addEventListener('change', () => { canvasSendButton.disabled = false; }, { signal });
  canvasPicker.addEventListener('submit', async (event) => {
    event.preventDefault();
    const target = canvasTargets.querySelector('input:checked');
    if (canvasSendButton.disabled || !target?.value || activeDialog?.kind !== 'preview') return;
    const canvasWindow = window.open('about:blank', '_blank');
    canvasPickerStatus.hidden = false;
    if (!canvasWindow) {
      canvasPickerStatus.textContent = '浏览器拦截了新标签页，请允许此站点打开新页面后重试。';
      return;
    }
    canvasWindow.opener = null;
    const preview = activeDialog;
    canvasSendButton.disabled = true;
    canvasTargets.disabled = true;
    canvasPickerClose.disabled = true;
    const isNew = target.hasAttribute('data-create-canvas');
    canvasPickerStatus.textContent = isNew && !target.dataset.createdProjectId ? '正在新建画布…' : '正在打开画布…';
    try {
      let projectId = target.value;
      if (isNew) {
        target.dataset.createdProjectId ||= (await createCanvasInWorkspace(target.value)).id;
        projectId = target.dataset.createdProjectId;
      }
      await openCanvas(projectId, isNew, preview, canvasWindow);
      if (active && canvasPicker.open) canvasPicker.close();
      else canvasWindow.close();
    } catch (error) {
      canvasWindow.close();
      if (active && canvasPicker.open) {
        const action = isNew && !target.dataset.createdProjectId ? '画布新建' : '画布打开';
        canvasPickerStatus.textContent = `${action}失败：${error.message}`;
      }
    } finally {
      canvasTargets.disabled = false;
      canvasSendButton.disabled = false;
      canvasPickerClose.disabled = false;
    }
  }, { signal });

  function selectSource(id) {
    if (id === selectedSource) return;
    selectedSource = id;
    selectedCategory = 'all';
    displayedCount = EXTERNAL_BATCH_SIZE;
    const current = getExternalSource();
    if (current) void loadExternalItems(current);
    renderDiscovery();
  }

  sourceTabs.addEventListener('keydown', (event) => {
    const tabs = [...sourceTabs.children];
    const from = tabs.indexOf(event.target);
    if (from < 0) return;
    const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : offset ? (from + offset + tabs.length) % tabs.length : -1;
    if (to < 0) return;
    event.preventDefault();
    tabs.forEach((tab, index) => { tab.tabIndex = index === to ? 0 : -1; });
    tabs[to].focus();
  }, { signal });
  sourceTabs.addEventListener('focusout', (event) => {
    if (!sourceTabs.contains(event.relatedTarget)) renderSourceTabs();
  }, { signal });

  root.addEventListener('click', async (event) => {
    const targetOption = event.target.closest('[data-target-id]');
    if (targetOption) {
      targetConversationId = targetOption.dataset.targetId || 'new';
      targetDropdown.open = false;
      renderTargetMenu();
      targetDropdown.querySelector('summary')?.focus();
      return;
    }

    const sourceOption = event.target.closest('.inspiration-tab');
    if (sourceOption) {
      selectSource(sourceOption.dataset.source);
      return;
    }

    const categoryButton = event.target.closest('[data-category]');
    if (categoryButton) {
      selectedCategory = categoryButton.dataset.category || 'all';
      displayedCount = EXTERNAL_BATCH_SIZE;
      renderDiscovery();
      return;
    }

    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) {
      if (event.target === dialogHost) closeDialog();
      return;
    }
    const { action, id, projectId } = actionButton.dataset;

    if (action === 'manage-sources') {
      openSourceManager(actionButton);
    } else if (action === 'close-notice') {
      hideNotice();
    } else if (action === 'retry-projects') {
      void loadProjects();
    } else if (action === 'retry-discovery') {
      const current = getExternalSource();
      if (current) {
        void loadExternalItems(current);
        renderDiscovery();
      } else void refreshSources();
    } else if (action === 'sync-source' || action === 'sync-all') {
      void syncSources(action === 'sync-source' ? id : null);
    } else if (action === 'rename-source') {
      const row = actionButton.closest('[data-manage-source]');
      const input = row.querySelector('.inspiration-managed-name');
      row.querySelector('strong').hidden = true;
      input.hidden = false;
      input.focus();
      input.select();
    } else if (action === 'reset-filters') {
      searchQuery = '';
      searchInput.value = '';
      tagQuery = '';
      tagSearchInput.value = '';
      favoritesOnly = false;
      selectedCategory = 'all';
      displayedCount = EXTERNAL_BATCH_SIZE;
      renderDiscovery();
    } else if (action === 'toggle-favorites-filter') {
      favoritesOnly = !favoritesOnly;
      displayedCount = EXTERNAL_BATCH_SIZE;
      renderDiscovery();
    } else if (action === 'new-project') {
      try {
        await createCanvas();
      } catch (error) {
        if (active) showNotice(error);
      }
    } else if (action === 'open-project' && projectId) {
      try {
        await openCanvas(projectId);
      } catch (error) {
        if (active) showNotice(error);
      }
    } else if (action === 'toggle-favorite' && id) {
      toggleFavorite(id);
      if (activeDialog?.id === id) updatePreviewFavorite(actionButton, id);
    } else if (action === 'open-detail' && id) {
      openPreview(id, actionButton);
    } else if (action === 'close-dialog') {
      closeDialog();
    } else if (action === 'zoom-preview') {
      activeDialog.imageView.toggleZoom();
    } else if (action === 'previous-preview-image' || action === 'next-preview-image') {
      showPreviewImage(activeDialog, activeDialog.imageIndex + (action === 'next-preview-image' ? 1 : -1));
    } else if (action === 'collapse-preview-composer') {
      setPreviewComposer(false);
      dialogHost.querySelector('.inspiration-preview-back').focus({ preventScroll: true });
    } else if (action === 'retry-preview-prompt' && activeDialog?.kind === 'preview') {
      void loadPreviewPrompt(activeDialog);
    } else if (action === 'make-similar') {
      if (activeDialog?.prompt && !submitting && !uploading) {
        setPreviewComposer(true);
        applyInspirationPrompt(activeDialog.prompt);
      }
    } else if (action === 'send-to-canvas') {
      void openCanvasPicker();
    } else if (action === 'dialog-copy') {
      const preview = activeDialog;
      if (!preview?.prompt) return;
      try {
        await navigator.clipboard.writeText(preview.prompt);
        if (activeDialog !== preview) return;
        const message = dialogHost.querySelector('.inspiration-preview-copy-notice');
        clearTimeout(preview.copyNoticeTimer);
        message.textContent = '已复制';
        preview.copyNoticeTimer = setTimeout(() => { message.textContent = ''; }, 3000);
      } catch {
        if (activeDialog === preview) showNotice('复制失败，请手动选中复制');
      }
    }
  }, { signal });

  root.addEventListener('error', (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.closest('.inspiration-preview-image-box')) {
      const thumbnail = img.dataset.thumbnail;
      if (thumbnail) {
        delete img.dataset.thumbnail;
        img.src = thumbnail;
        dialogHost.querySelector('.inspiration-preview-download').href = thumbnail;
      } else {
        img.parentElement.querySelector('.inspiration-preview-unavailable').hidden = false;
        img.remove();
        dialogHost.querySelector('.inspiration-preview-download').hidden = true;
        activeDialog.imageView.setImage(null);
        dialogHost.querySelector('[data-action="send-to-canvas"]').disabled = true;
      }
    } else if (img.classList.contains('inspiration-external-image')) {
      failedImages.add(img.getAttribute('src'));
      img.remove();
    }
  }, { capture: true, signal });

  composerShell.addEventListener('focusin', (event) => {
    if (event.target.matches('.creation-composer__prompt') && activeDialog?.kind === 'preview') setPreviewComposer(true);
  }, { signal });
  composerShell.addEventListener('click', (event) => {
    if (activeDialog?.kind !== 'preview' || !composerShell.closest('.is-compact') || event.target.closest('button')) return;
    setPreviewComposer(true);
    composer.focus();
  }, { signal });

  function updateTagSearch() {
    tagQuery = tagSearchInput.value;
    renderCategories(getDiscoveryData());
  }

  tagSearchInput.addEventListener('input', updateTagSearch, { signal });
  tagSearchClear.addEventListener('click', () => {
    tagSearchInput.value = '';
    updateTagSearch();
    tagSearchInput.focus();
  }, { signal });

  dialogHost.addEventListener('focusout', (event) => {
    if (event.target.matches('.inspiration-managed-name:not([hidden])')) finishSourceName(event.target);
  }, { signal });

  dialogHost.addEventListener('keydown', (event) => {
    if (event.target.matches('.inspiration-managed-name') && ['Enter', 'Escape'].includes(event.key)) {
      event.preventDefault();
      const editButton = event.target.closest('[data-manage-source]').querySelector('[data-action="rename-source"]');
      finishSourceName(event.target, event.key === 'Escape');
      editButton.focus();
      return;
    }
    if (!event.target.matches('[data-sort-source]')) return;
    if (sourceDrag && event.key === 'Escape') {
      event.preventDefault();
      clearSourceDrag(true, true);
    } else if (!sourceDrag && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const row = event.target.closest('[data-manage-source]');
      const neighbor = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
      if (neighbor && moveSourceRow(row, event.key === 'ArrowUp' ? neighbor : neighbor.nextElementSibling)) {
        row.querySelector('[data-sort-source]').focus({ preventScroll: true });
        announceSourcePosition(row);
      }
    }
  }, { signal });

  dialogHost.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('[data-sort-source]');
    if (!handle || event.button !== 0 || sourceDrag) return;
    const row = handle.closest('[data-manage-source]');
    const list = row.parentElement;
    if (list.children.length < 2) return;
    handle.focus({ preventScroll: true });
    // Keep capture on the list while cards move within it.
    list.setPointerCapture(event.pointerId);
    sourceDrag = {
      list, row, id: event.pointerId, start: event.clientY, originalNext: row.nextElementSibling,
      pointerOffset: event.clientY - row.getBoundingClientRect().top,
    };
  }, { signal });

  dialogHost.addEventListener('pointermove', (event) => {
    if (sourceDrag?.id !== event.pointerId) return;
    if (!sourceDrag.started) {
      if (Math.abs(event.clientY - sourceDrag.start) < 5) return;
      sourceDrag.started = true;
      sourceDrag.row.getAnimations().forEach((animation) => animation.cancel());
      sourceDrag.row.classList.add('is-dragging');
      sourceDrag.list.classList.add('is-sorting');
    }
    sourceDrag.clientY = event.clientY;
    updateSourceDrag(event.clientY);
  }, { signal });

  dialogHost.addEventListener('scroll', (event) => {
    if (sourceDrag?.started && event.target.contains(sourceDrag.list)) updateSourceDrag(sourceDrag.clientY);
  }, { capture: true, signal });

  dialogHost.addEventListener('pointerup', (event) => {
    if (sourceDrag?.id === event.pointerId) clearSourceDrag(false, true);
  }, { signal });

  for (const name of ['pointercancel', 'lostpointercapture']) {
    dialogHost.addEventListener(name, (event) => {
      if (sourceDrag?.id === event.pointerId) clearSourceDrag(true, true);
    }, { signal });
  }

  // Columns pack by height; keyboard traversal follows the catalogue, not the column DOM order.
  waterfallHost.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || !waterfallBatch) return;
    const card = event.target.closest('[data-item-index]');
    if (!card) return;
    const index = Number(card.dataset.itemIndex);
    const favorite = event.target.matches('.inspiration-card-fav');
    const next = index + (event.shiftKey === favorite ? 0 : event.shiftKey ? -1 : 1);
    if (next === waterfallBatch.renderedCount && next < waterfallBatch.filtered.length) {
      displayedCount += EXTERNAL_BATCH_SIZE;
      appendWaterfallCards();
    }
    const target = waterfallBatch.cards[next]?.querySelector(favorite ? '.inspiration-card-open' : '.inspiration-card-fav');
    if (target) {
      event.preventDefault();
      target.focus();
    }
  }, { signal });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    displayedCount = EXTERNAL_BATCH_SIZE;
    renderDiscovery();
  }, { signal });

  searchClear.addEventListener('click', () => {
    searchQuery = '';
    searchInput.value = '';
    displayedCount = EXTERNAL_BATCH_SIZE;
    renderDiscovery();
    searchInput.focus();
  }, { signal });

  targetDropdown.addEventListener('toggle', () => {
    if (targetDropdown.open) void loadConversations();
  }, { signal });

  document.addEventListener('pointerdown', (event) => {
    if (targetDropdown.open && !targetDropdown.contains(event.target)) targetDropdown.open = false;
  }, { signal });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || canvasPicker.open || dialogHost.closest('[inert]')) return;
    if (activeDialog) {
      if (targetDropdown.open) {
        event.preventDefault();
        targetDropdown.open = false;
        targetDropdown.querySelector('summary')?.focus();
        return;
      }
      event.preventDefault();
      closeDialog();
      return;
    }
    if (targetDropdown.open) {
      event.preventDefault();
      targetDropdown.open = false;
      targetDropdown.querySelector('summary')?.focus();

    }
  }, { signal });

  renderTargetMenu();
  renderProjects();
  renderDiscovery();
  void loadConversations();
  void loadProjects();
  void refreshSources();

  return function unmountInspirationPage() {
    if (!active) return;
    active = false;
    clearTimeout(sourceTimer);
    clearTimeout(syncFeedbackTimer);
    syncViews.get(syncAllButton)?.destroy();
    syncViews.delete(syncAllButton);
    if (canvasPicker.open) canvasPicker.close();
    closeDialog();
    waterfallObserver.disconnect();
    resizeObserver.disconnect();
    clearSidebarDrag();
    controller.abort();
    clearPendingFiles();
    composer.destroy();
    unmountEyeTracker();
    lightboxLoader?.close();
    templatesLoader?.close({ restoreFocus: false });
    templateHost = null;
    void store.dispose().catch(() => {});
    root.remove();
  };
}
