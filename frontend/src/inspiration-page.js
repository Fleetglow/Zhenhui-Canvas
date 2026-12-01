import { icons } from './icons.js';
import { mountCreationComposer } from './creation-composer.js';
import { createConversationStore, normalizeConversationAttachments } from './conversation-store.js';
import { createImageLightboxLoader } from './image-lightbox-loader.js';
import { createPromptTemplateLibraryLoader } from './prompt-template-library-loader.js';
import {
  createPromptTemplateState,
  mergePrompt,
  restorePromptTemplateState,
  toggleTemplateFavorite,
} from './promptTemplateState.js';
import { mountEyeTracker } from './mount-eye-tracker.js';
import { mountConversationBackground } from './conversation-background.js';
import { thumbnailUrl } from './CanvasImageManager.js';
import { STORAGE_KEYS } from './storageKeys.js';
import { trapFocus } from './focusTrap.js';
import { escapeHtml } from './utils.js';

const CHAT_SELECTION_KEY = 'zhenhui:chat:active-conversation';
const LOCAL_BATCH_SIZE = 36;
const EXTERNAL_BATCH_SIZE = 16;

const STAR_OUTLINE = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M8 1.75L9.86 5.52L14.02 6.12L11.01 9.05L11.72 13.2L8 11.24L4.28 13.2L4.99 9.05L1.98 6.12L6.14 5.52L8 1.75Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>`;
const STAR_FILLED = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M8 1.75L9.86 5.52L14.02 6.12L11.01 9.05L11.72 13.2L8 11.24L4.28 13.2L4.99 9.05L1.98 6.12L6.14 5.52L8 1.75Z" fill="currentColor" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>`;

const SOURCE_LABELS = {
  builtin: '甄绘内置',
  custom: '我的模板',
  local: '本地 Skills',
};

const icon = (name) => String(icons[name] || '').replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"').replace(/#(?:1C2024|1F2533|FCFCFD)/gi, 'currentColor');

function ratioDimensions(ratioText, base = 240) {
  const parts = String(ratioText || '').split('/').map((part) => Number(part.trim()));
  if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
    return { width: base, height: Math.max(120, Math.round((base * parts[1]) / parts[0])) };
  }
  return { width: base, height: base };
}

function createPlaceholderArtwork(a, b, c, accent, variant = 0, ratio = '1 / 1') {
  const { width, height } = ratioDimensions(ratio);
  const shapes = [
    `<circle cx="72" cy="68" r="54" fill="${c}" opacity=".75"/><circle cx="150" cy="148" r="68" fill="${accent}" opacity=".48"/><path d="M0 155 Q70 95 140 135 T240 110 L240 240 L0 240 Z" fill="${b}" opacity=".55"/>`,
    `<path d="M-20 120 C50 40, 140 180, 260 65 L260 260 L-20 260 Z" fill="${c}" opacity=".7"/><circle cx="168" cy="72" r="40" fill="${accent}" opacity=".62"/>`,
    `<rect x="28" y="34" width="144" height="144" rx="72" fill="${c}" opacity=".6"/><circle cx="148" cy="148" r="56" fill="${accent}" opacity=".55"/>`,
    `<path d="M0 80 Q90 20 160 95 T240 60 L240 240 L0 240 Z" fill="${b}" opacity=".65"/><path d="M0 150 Q110 110 240 170 L240 240 L0 240 Z" fill="${accent}" opacity=".45"/>`,
  ];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 240 240" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${a}"/><stop offset="55%" stop-color="${b}"/><stop offset="100%" stop-color="${c}"/></linearGradient></defs><rect width="240" height="240" fill="url(#g)"/>${shapes[variant % shapes.length]}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// 灵感首页占位内容：使用本地生成 SVG，不依赖外部链接
const PLACEHOLDER_INSPIRATIONS = [
  {
    id: 'builtin-ad-1',
    name: '极简流光产品海报',
    category: '广告营销',
    source: 'builtin',
    ratio: '4 / 5',
    image: createPlaceholderArtwork('#f4e2dc', '#e7a99b', '#b83b5e', '#f8d7a8', 0, '4 / 5'),
    content: '极简高端护肤品商业广告主视觉，磨砂玻璃瓶置于温润大理石台面，柔和清晨自然斜射光影，背景流光丝绸纹理，高级克制构图，8K 摄影质感',
  },
  {
    id: 'builtin-graphic-1',
    name: '渐变流体视觉背景',
    category: '平面设计',
    source: 'builtin',
    ratio: '4 / 3',
    image: createPlaceholderArtwork('#dbeafe', '#60a5fa', '#7c3aed', '#f472b6', 1, '4 / 3'),
    content: '抽象三维丝滑渐变流体曲面，天蓝、靛紫与珊瑚橙柔和过渡，细腻磨砂玻璃漫反射质感，适合现代品牌发布会主视觉背景',
  },
  {
    id: 'builtin-film-1',
    name: '深海蓝墨水扩散',
    category: '影视作品',
    source: 'builtin',
    ratio: '3 / 4',
    image: createPlaceholderArtwork('#e0f2fe', '#38bdf8', '#0369a1', '#bae6fd', 2, '3 / 4'),
    content: '高速摄影微距视角，纯白水中扩散的钴蓝与湖蓝墨水云团，丰富细腻的半透明层次与流体边缘张力，电影级片头定格画面',
  },
  {
    id: 'builtin-ad-2',
    name: '金沙流淌肌理插画',
    category: '广告营销',
    source: 'builtin',
    ratio: '1 / 1',
    image: createPlaceholderArtwork('#fef3c7', '#fbbf24', '#0284c7', '#fde68a', 3, '1 / 1'),
    content: '矿物颜料与金箔在蔚蓝釉面交织流动的抽象肌理画，微立体厚涂笔触，光线折射金色光泽，奢品节日礼盒包装延展视觉',
  },
  {
    id: 'builtin-graphic-2',
    name: '翡翠矿石水彩扩散',
    category: '平面设计',
    source: 'builtin',
    ratio: '4 / 5',
    image: createPlaceholderArtwork('#ecfdf5', '#34d399', '#0f766e', '#1d4ed8', 0, '4 / 5'),
    content: '手工棉浆纸水彩晕染效果，孔雀绿、普鲁士蓝与少量金粉自然渗透沉淀，留白通透，东方意境展览海报底图',
  },
  {
    id: 'builtin-film-2',
    name: '霓虹虹彩光线动态',
    category: '影视作品',
    source: 'builtin',
    ratio: '1 / 1',
    image: createPlaceholderArtwork('#ffe4e6', '#fb7185', '#9333ea', '#f97316', 1, '1 / 1'),
    content: '高速快门记录的霓虹光带动态模糊，洋红、暖橙与电光紫斜向交错，赛博都市夜色氛围感电影剧照',
  },
  {
    id: 'builtin-graphic-3',
    name: '柔雾球体三维构图',
    category: '平面设计',
    source: 'builtin',
    ratio: '3 / 4',
    image: createPlaceholderArtwork('#eef2ff', '#c4b5fd', '#93c5fd', '#fde68a', 2, '3 / 4'),
    content: '极简空间内悬浮的半透明虹彩磨砂球体，柔和三点布光与淡雅冷暖反光，干净几何秩序感，设计系统官网头图',
  },
  {
    id: 'builtin-ad-3',
    name: '云端日落玻璃建筑',
    category: '广告营销',
    source: 'builtin',
    ratio: '16 / 10',
    image: createPlaceholderArtwork('#fff7ed', '#fdba74', '#6366f1', '#f43f5e', 3, '16 / 10'),
    content: '悬崖上的极简玻璃美术馆，金色黄昏光线穿透落地窗洒入室内，远景柔雾海面与层叠云海，建筑杂志封面摄影',
  },
];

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

function safeTemplateImage(url) {
  return typeof url === 'string' && /^\/api\/templates\/assets\/|^data:image\//.test(url) ? url : '';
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
  if (width >= 1640) return 7;
  if (width >= 1380) return 6;
  if (width >= 1120) return 5;
  if (width >= 860) return 4;
  if (width >= 600) return 3;
  if (width >= 400) return 2;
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
    <section class="inspiration-discovery" aria-label="灵感与技能探索">
      <div class="inspiration-tabs" role="tablist" aria-label="灵感来源"></div>
      <div class="inspiration-toolbar">
        <label class="inspiration-search">
          ${icon('template-search')}
          <input type="search" placeholder="搜索内容" aria-label="搜索灵感或技能" maxlength="200">
          <button type="button" class="inspiration-search-clear" aria-label="清空搜索" hidden>${icon('template-close')}</button>
        </label>
        <button type="button" class="inspiration-favorites-btn" aria-pressed="false" data-action="toggle-favorites-filter">
          <span class="inspiration-fav-icon">${STAR_OUTLINE}</span>
          <span>我的收藏</span>
        </button>
        <div class="inspiration-sync-controls">
          <button type="button" data-action="sync-source" hidden>同步当前来源</button>
          <button type="button" data-action="sync-all">同步全部来源</button>
        </div>
      </div>
      <div class="inspiration-browser" id="inspiration-source-panel" role="tabpanel">
        <aside class="inspiration-filter-sidebar">
          <h2>标签</h2>
          <div class="inspiration-categories" role="group" aria-label="标签筛选"></div>
        </aside>
        <div class="inspiration-results">
          <div class="inspiration-source-status" role="status" hidden></div>
          <div class="inspiration-warnings" hidden></div>
          <div class="inspiration-waterfall-host"></div>
        </div>
      </div>
    </section>
    <div class="inspiration-dialog" hidden></div>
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
  let templateState = createPromptTemplateState();
  let persistedTemplateState = createPromptTemplateState();
  let templatesLoading = true;
  let templatesError = '';
  let templatePersistQueue = Promise.resolve();
  let templatePersistSeq = 0;
  let templatePersistPending = 0;
  const templateSeqById = new Map();
  let navigating = false;
  let skills = [];
  let skillsWarnings = [];
  let skillsLoading = true;
  let skillsError = '';
  let localFavorites = readLocalFavorites();
  let activeTab = 'inspiration';
  let searchQuery = '';
  let favoritesOnly = false;
  let selectedCategory = 'all';
  const localSources = [
    { id: 'builtin', name: '内置灵感' },
    { id: 'custom', name: '我的模板' },
    { id: 'local', name: '本地 Skills' },
  ];
  let selectedSource = 'builtin';
  let externalSources = [];
  const externalItems = new Map();
  const loadingItems = new Set();
  const itemErrors = new Map();
  let sourceError = '';
  let pendingSync = false;
  let sourceRequest = null;
  let sourceTimer = 0;
  let displayedCount = LOCAL_BATCH_SIZE;
  let activeDialog = null;
  let dialogTrigger = null;
  let dialogFocusTrap = null;
  let columnCount = columnCountForWidth(root.querySelector('.inspiration-waterfall-host').clientWidth || 1200);
  const pendingFiles = new Map();
  const imageRatios = new Map();
  const failedImages = new Set();
  let rebalanceFrame = 0;
  let renderedWaterfallKey = '';

  const notice = root.querySelector('.inspiration-notice');
  const noticeText = root.querySelector('.inspiration-notice-text');
  const targetDropdown = root.querySelector('.inspiration-target-dropdown');
  const targetLabel = root.querySelector('.inspiration-target-label');
  const targetMenu = root.querySelector('.inspiration-target-menu');
  const projectsHost = root.querySelector('.inspiration-projects');
  const searchInput = root.querySelector('.inspiration-search input');
  const searchClear = root.querySelector('.inspiration-search-clear');
  const favoritesButton = root.querySelector('.inspiration-favorites-btn');
  const categoriesHost = root.querySelector('.inspiration-categories');
  const sourceTabs = root.querySelector('.inspiration-tabs');
  const sourcePanel = root.querySelector('.inspiration-browser');
  const sourceStatus = root.querySelector('.inspiration-source-status');
  const syncSourceButton = root.querySelector('[data-action="sync-source"]');
  const syncAllButton = root.querySelector('[data-action="sync-all"]');
  const warningsHost = root.querySelector('.inspiration-warnings');
  const waterfallHost = root.querySelector('.inspiration-waterfall-host');
  const dialogHost = root.querySelector('.inspiration-dialog');

  const unmountEyeTracker = mountEyeTracker(root.querySelector('.inspiration-eye-tracker'), '.inspiration-page');
  mountConversationBackground(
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
    const response = await fetch(url, { ...options, signal });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.detail || body.error || `HTTP ${response.status}`);
    }
    return response.json();
  }

  const sourceName = (id) => externalSources.find((source) => source.id === id)?.name || SOURCE_LABELS[id] || id;
  const getExternalSource = () => externalSources.find((source) => source.id === selectedSource);
  const batchSize = () => getExternalSource() ? EXTERNAL_BATCH_SIZE : LOCAL_BATCH_SIZE;

  async function loadExternalItems(source) {
    if (loadingItems.has(source.id) || externalItems.get(source.id)?.version === source.version || !source.count) return;
    loadingItems.add(source.id);
    itemErrors.delete(source.id);
    try {
      const payload = await apiJson('/api/inspiration/items?source=' + encodeURIComponent(source.id));
      if (active) externalItems.set(source.id, payload);
    } catch (error) {
      if (active && error.name !== 'AbortError') itemErrors.set(source.id, error.message || '加载失败');
    } finally {
      loadingItems.delete(source.id);
      if (active && selectedSource === source.id) renderDiscovery();
    }
  }

  function refreshSources() {
    if (sourceRequest) return sourceRequest;
    sourceRequest = (async () => {
      try {
        const payload = await apiJson('/api/inspiration/sources');
        if (!active) return;
        const sourceBefore = getExternalSource();
        externalSources = payload.sources;
        sourceError = '';
        const source = getExternalSource();
        if (source && (source.version !== sourceBefore?.version || !itemErrors.has(source.id))) {
          void loadExternalItems(source);
        }
        renderSourceTabs();
        renderSourceStatus();
        if (source && !externalItems.get(source.id)?.items.length
          && (source.version !== sourceBefore?.version || source.syncing !== sourceBefore?.syncing)) {
          renderWaterfall(getDiscoveryData());
        }
      } catch (error) {
        if (active && error.name !== 'AbortError') {
          sourceError = error.message || '加载失败';
          renderSourceStatus();
        }
      } finally {
        sourceRequest = null;
        clearTimeout(sourceTimer);
        if (active) sourceTimer = setTimeout(refreshSources, externalSources.some((source) => source.syncing) ? 1800 : 30000);
      }
    })();
    return sourceRequest;
  }

  async function syncSources(source) {
    if (pendingSync) return;
    pendingSync = true;
    renderSourceStatus();
    try {
      await apiJson('/api/inspiration/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
      });
      if (source) itemErrors.delete(source);
      else itemErrors.clear();
      if (sourceRequest) await sourceRequest;
      if (active) await refreshSources();
    } catch (error) {
      if (active && error.name !== 'AbortError') sourceError = error.message || '同步请求失败';
    } finally {
      pendingSync = false;
      if (active) renderSourceStatus();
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
        await templatePersistQueue.catch(() => {});
        const response = await fetch('/api/prompt-templates', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!response.ok) throw new Error('模板保存失败');
        persistedTemplateState = restorePromptTemplateState(payload);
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

  async function openCanvas(projectId, isNew = false) {
    await apiJson(`/api/projects/${encodeURIComponent(projectId)}/activate`, { method: 'POST' });
    if (!active) return;
    location.href = `/canvas.html?projectId=${encodeURIComponent(projectId)}${isNew ? '&new=1' : ''}`;
  }

  function combinedInspirations() {
    const groupNames = new Map(templateState.groups.map((group) => [group.id, group.name]));
    const userItems = templateState.templates.map((template) => {
      const rawImage = safeTemplateImage(template.image);
      const image = rawImage && !failedImages.has(rawImage) ? rawImage : '';
      const measured = image ? imageRatios.get(image) : null;
      return {
        id: template.id,
        kind: 'template',
        name: template.name,
        category: groupNames.get(template.groupId) || '默认',
        source: template.source || 'custom',
        content: template.content,
        image,
        ratio: image ? (measured?.ratioText || '4 / 5') : '4 / 3',
        weight: image ? (measured?.weight || ratioWeight('4 / 5')) : 0.75,
        favorite: Boolean(template.favorite),
        updatedAt: Number(template.updatedAt) || 0,
      };
    });
    const builtinItems = PLACEHOLDER_INSPIRATIONS.map((item) => {
      const image = item.image && !failedImages.has(item.image) ? item.image : '';
      const measured = image ? imageRatios.get(image) : null;
      return {
        ...item,
        image,
        kind: 'builtin',
        ratio: image ? (measured?.ratioText || item.ratio) : '4 / 3',
        weight: image ? (measured?.weight || ratioWeight(item.ratio)) : 0.75,
        favorite: localFavorites.builtin.has(item.id),
        updatedAt: 0,
      };
    });
    return [...userItems, ...builtinItems];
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

  function scheduleWaterfallRebalance() {
    if (!active || rebalanceFrame) return;
    rebalanceFrame = requestAnimationFrame(() => {
      rebalanceFrame = 0;
      if (active && activeTab === 'inspiration') {
        renderWaterfall(getDiscoveryData(), { skipIfSameLayout: true });
      }
    });
  }

  function syncImageRatio(img) {
    if (!(img.naturalWidth > 0 && img.naturalHeight > 0)) return;
    const src = img.getAttribute('src') || '';
    if (!src) return;
    const weight = img.naturalHeight / img.naturalWidth;
    const ratioText = `${img.naturalWidth} / ${img.naturalHeight}`;
    const prev = imageRatios.get(src);
    if (prev && Math.abs(prev.weight - weight) <= 0.01) return;
    imageRatios.set(src, { width: img.naturalWidth, height: img.naturalHeight, ratioText, weight });
    const mediaBox = img.closest('.inspiration-card-media');
    if (mediaBox) mediaBox.style.aspectRatio = ratioText;
    scheduleWaterfallRebalance();
  }

  function handleImageError(img) {
    const src = img.getAttribute('src') || '';
    if (!src) return;
    failedImages.add(src);
    const openBtn = img.closest('.inspiration-card-open');
    const mediaBox = img.closest('.inspiration-card-media');
    if (openBtn) {
      const card = openBtn.closest('.inspiration-card');
      const item = card ? findItem(card.dataset.itemKind, card.dataset.itemId) : null;
      const cover = document.createElement('div');
      cover.className = 'inspiration-card-text-cover';
      const p = document.createElement('p');
      p.textContent = item?.content || '';
      cover.appendChild(p);
      openBtn.replaceChildren(cover);
    }
    if (mediaBox) mediaBox.style.aspectRatio = '4 / 3';
    scheduleWaterfallRebalance();
  }

  function combinedSkills() {
    return skills.map((skill) => ({
      ...skill,
      kind: 'skill',
      category: '全部',
      source: 'local',
      favorite: localFavorites.skills.has(skill.id),
    }));
  }

  function externalInspiration(row) {
    return {
      ...row,
      kind: 'external',
      source: row.id.split(':', 1)[0],
      name: row.title,
      content: row.prompt,
      image: row.image ? `/api/inspiration/thumbnail/${encodeURIComponent(row.id)}?size=480` : '',
      ratio: '4 / 3',
      favorite: localFavorites.builtin.has(row.id),
    };
  }

  function getDiscoveryData() {
    const source = getExternalSource();
    const allItems = source ? externalItems.get(source.id)?.items || []
      : activeTab === 'skills' ? combinedSkills()
        : combinedInspirations().filter((item) => selectedSource === 'custom' ? item.kind === 'template' : item.kind === 'builtin');
    const normalizedQuery = searchQuery.trim().toLocaleLowerCase('zh-CN');
    const categoryCounts = new Map();
    const filtered = [];
    let preCategoryCount = 0;
    for (const item of allItems) {
      const tags = item.tags || (item.category && item.category !== '全部' ? [item.category] : []);
      const favorite = source ? localFavorites.builtin.has(item.id) : item.favorite;
      const matches = (!favoritesOnly || favorite) && (!normalizedQuery
        || [item.title || item.name, item.prompt || item.content || item.description, item.author, ...tags]
          .join('\n').toLocaleLowerCase('zh-CN').includes(normalizedQuery));
      for (const tag of tags) categoryCounts.set(tag, (categoryCounts.get(tag) || 0) + Number(matches));
      if (!matches) continue;
      preCategoryCount++;
      if (selectedCategory === 'all' || tags.includes(selectedCategory)) filtered.push(item);
    }
    return { source, allItems, normalizedQuery, preCategoryCount, categoryCounts, filtered };
  }

  function renderWaterfall(discovery, { skipIfSameLayout = false } = {}) {
    const { source, allItems, normalizedQuery, filtered } = discovery;
    const isLoading = source ? loadingItems.has(source.id) || source.syncing
      : activeTab === 'skills' ? skillsLoading : selectedSource === 'custom' && templatesLoading;
    const loadError = source ? itemErrors.get(source.id)
      : activeTab === 'skills' ? skillsError : selectedSource === 'custom' ? templatesError : '';
    if (!allItems.length && isLoading) {
      renderedWaterfallKey = '';
      waterfallHost.innerHTML = '<div class="inspiration-empty"><p>正在加载内容…</p></div>';
      return;
    }
    if (!filtered.length) {
      renderedWaterfallKey = '';
      const hasFilters = Boolean(normalizedQuery || favoritesOnly || selectedCategory !== 'all');
      const message = loadError ? '内容加载失败：' + loadError
        : hasFilters && allItems.length ? '当前筛选条件下暂无内容'
          : source ? (source.canSync ? '暂未获取到案例' : '此来源暂未提供可用的公开目录')
            : activeTab === 'skills' ? '暂无可用本地 Skills' : '暂无灵感模板';
      const action = loadError ? '<button type="button" data-action="retry-discovery">重新加载</button>'
        : hasFilters && allItems.length ? '<button type="button" data-action="reset-filters">重置筛选</button>' : '';
      waterfallHost.innerHTML = `<div class="inspiration-empty"><p>${escapeHtml(message)}</p>${action}</div>`;
      return;
    }

    const cols = Math.max(1, activeTab === 'skills' ? Math.min(4, columnCount) : columnCount);
    const columns = Array.from({ length: cols }, () => ({ weight: 0, items: [] }));
    const visible = filtered.slice(0, displayedCount);
    const cards = source ? visible.map(externalInspiration) : visible;
    for (const item of cards) {
      let shortest = columns[0];
      for (const col of columns) {
        if (col.weight < shortest.weight) shortest = col;
      }
      shortest.items.push(item);
      shortest.weight += activeTab === 'skills' ? 1 : (item.weight ?? ratioWeight(item.ratio));
    }

    const layoutKey = `${selectedSource}:${cols}:${filtered.length}:${columns.map((col) => col.items.map((item) => `${item.kind}:${item.id}`).join(',')).join('|')}`;
    if (skipIfSameLayout && layoutKey === renderedWaterfallKey) return;

    const focusedDesc = describeWaterfallControl(document.activeElement);
    const triggerDesc = describeWaterfallControl(dialogTrigger);

    renderedWaterfallKey = layoutKey;
    const priorityImage = source ? cards.slice(0, cols).find((item) => item.image) : undefined;
    waterfallHost.innerHTML = `<div class="inspiration-waterfall">${columns.map((col) => `<div class="inspiration-column">${col.items.map((item) => renderCard(item, item === priorityImage)).join('')}</div>`).join('')}</div>`;
    if (filtered.length > displayedCount) {
      waterfallHost.insertAdjacentHTML('beforeend', '<button type="button" class="inspiration-load-more" data-action="load-more">加载更多</button>');
    }
    if (!source && activeTab === 'inspiration') {
      for (const img of waterfallHost.querySelectorAll('.inspiration-card-open img')) {
        if (img.complete) {
          if (img.naturalWidth > 0) syncImageRatio(img);
          else handleImageError(img);
        } else {
          img.addEventListener('load', () => syncImageRatio(img), { once: true, signal });
          img.addEventListener('error', () => handleImageError(img), { once: true, signal });
        }
      }
    }

    if (triggerDesc) {
      const rebound = findWaterfallControl(triggerDesc);
      if (rebound) dialogTrigger = rebound;
    }
    if (focusedDesc) {
      findWaterfallControl(focusedDesc)?.focus({ preventScroll: true });
    }
  }

  function renderSourceTabs() {
    const sources = [...localSources, ...externalSources];
    if (sourceTabs.children.length !== sources.length) {
      sourceTabs.innerHTML = sources.map(({ id, name }) => `
        <button type="button" class="inspiration-tab" role="tab" id="inspiration-tab-${escapeHtml(id)}"
          aria-controls="inspiration-source-panel" data-source="${escapeHtml(id)}">${escapeHtml(name)}</button>
      `).join('');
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

  function renderSourceStatus() {
    const current = getExternalSource();
    const syncing = externalSources.filter((source) => source.syncing).length;
    const syncable = externalSources.filter((source) => source.canSync);
    const failures = syncable.filter((source) => source.error).length;
    const missing = externalSources.length - syncable.length;
    syncSourceButton.hidden = !current?.canSync;
    syncSourceButton.disabled = pendingSync || Boolean(current?.syncing);
    syncSourceButton.textContent = current?.syncing ? '正在同步' : '同步当前来源';
    syncAllButton.disabled = pendingSync || !syncable.length || syncing === syncable.length;
    const lastCheck = Math.max(0, ...syncable.map((source) => source.checkedAt));
    const summary = syncing ? `正在同步 ${syncing} 个来源` : failures ? `${failures} 个来源更新失败`
      : !current && lastCheck ? '最近同步检查：' + new Date(lastCheck * 1000).toLocaleString('zh-CN') : '';
    const note = current ? [
      current.canSync ? (current.error ? current.error + (current.count ? '，已保留上次内容' : '')
        : current.syncing ? '正在同步目录' : current.checkedAt ? '已检查更新：' + new Date(current.checkedAt * 1000).toLocaleString('zh-CN') : '等待首次同步')
        : (current.count ? '参考目录 · 更新请到原站查看' : '此来源暂未提供可用的公开目录'),
      current.count ? `${current.count} 条` : '',
    ].filter(Boolean).join(' · ') : '';
    const status = [sourceError, note, summary, missing && (syncing || failures) ? `${missing} 个来源请到原站查看更新` : ''].filter(Boolean).join(' · ');
    const link = safeSourceLink(current?.url);
    sourceStatus.hidden = !status && !link;
    const html = `<span>${escapeHtml(status)}</span>${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">打开原站</a>` : ''}`;
    if (sourceStatus.innerHTML !== html) sourceStatus.innerHTML = html;
  }

  function renderDiscovery() {
    renderSourceTabs();
    renderSourceStatus();
    searchClear.hidden = !searchQuery;
    favoritesButton.classList.toggle('is-active', favoritesOnly);
    favoritesButton.setAttribute('aria-pressed', String(favoritesOnly));
    favoritesButton.querySelector('.inspiration-fav-icon').innerHTML = favoritesOnly ? STAR_FILLED : STAR_OUTLINE;

    const discovery = getDiscoveryData();
    const { preCategoryCount, categoryCounts } = discovery;
    const selected = document.activeElement?.dataset.category;
    const categoryNames = [...categoryCounts.keys()].sort((left, right) => categoryCounts.get(right) - categoryCounts.get(left) || left.localeCompare(right, 'zh-CN'));
    categoriesHost.innerHTML = ['all', ...categoryNames].map((name) => `
      <button type="button" class="inspiration-category${selectedCategory === name ? ' is-active' : ''}" aria-pressed="${selectedCategory === name}" data-category="${escapeHtml(name)}">
        <span>${name === 'all' ? '全部' : escapeHtml(name)}</span>
        <span class="inspiration-category-count">${name === 'all' ? preCategoryCount : categoryCounts.get(name)}</span>
      </button>
    `).join('');
    if (selected) [...categoriesHost.children].find((button) => button.dataset.category === selected)?.focus({ preventScroll: true });

    if (activeTab === 'skills' && skillsWarnings.length) {
      warningsHost.hidden = false;
      warningsHost.innerHTML = skillsWarnings.map((message) => `<span>${escapeHtml(message)}</span>`).join('');
    } else {
      warningsHost.hidden = true;
      warningsHost.replaceChildren();
    }

    renderWaterfall(discovery);
  }

  function renderCard(item, prioritizeImage = false) {
    if (item.kind === 'external') {
      const link = safeSourceLink(item.url);
      const cover = item.image && !failedImages.has(item.image) ? `
        <div class="inspiration-card-media inspiration-external-media">
          <button type="button" class="inspiration-card-open" data-action="open-detail" data-kind="external" data-id="${escapeHtml(item.id)}" aria-label="查看 ${escapeHtml(item.name)} 详情">
            <img class="inspiration-external-image" src="${escapeHtml(item.image)}" alt="" width="400" height="300" decoding="async" ${prioritizeImage ? 'fetchpriority="high"' : 'loading="lazy"'}>
            <span class="inspiration-external-cover-fallback" aria-hidden="true">封面暂无</span>
          </button>
        </div>` : '';
      return `
        <article class="inspiration-skill-card inspiration-external-card" data-item-kind="external" data-item-id="${escapeHtml(item.id)}">
          ${cover}
          <div class="inspiration-skill-head">
            <button type="button" class="inspiration-external-title" data-action="open-detail" data-kind="external" data-id="${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>
            <button type="button" class="inspiration-skill-fav${item.favorite ? ' is-active' : ''}" data-action="toggle-favorite" data-kind="external" data-id="${escapeHtml(item.id)}" aria-label="${item.favorite ? '取消收藏' : '收藏'}" aria-pressed="${item.favorite}">
              ${item.favorite ? STAR_FILLED : STAR_OUTLINE}
            </button>
          </div>
          ${item.author ? `<p class="inspiration-skill-desc">${escapeHtml(item.author)}</p>` : ''}
          <div class="inspiration-external-tags">${item.tags.slice(0, 3).map((tag) => `<span class="inspiration-card-source">${escapeHtml(tag)}</span>`).join('')}</div>
          ${link ? `<a class="inspiration-external-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">查看原站</a>` : ''}
        </article>
      `;
    }
    if (item.kind === 'skill') {
      return `
        <article class="inspiration-skill-card" data-item-kind="skill" data-item-id="${escapeHtml(item.id)}">
          <div class="inspiration-skill-head">
            <div class="inspiration-skill-ident">
              <span class="inspiration-skill-icon">${icon('skill')}</span>
              <h3 class="inspiration-skill-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h3>
            </div>
            <button type="button" class="inspiration-skill-fav${item.favorite ? ' is-active' : ''}" data-action="toggle-favorite" data-kind="skill" data-id="${escapeHtml(item.id)}" aria-label="${item.favorite ? '取消收藏' : '收藏'}" aria-pressed="${item.favorite}">
              ${item.favorite ? STAR_FILLED : STAR_OUTLINE}
            </button>
          </div>
          <p class="inspiration-skill-desc" title="${escapeHtml(item.description)}">${escapeHtml(item.description)}</p>
          <div class="inspiration-skill-foot">
            <span class="inspiration-card-source">${escapeHtml(SOURCE_LABELS.local)}</span>
            <button type="button" class="inspiration-skill-use" data-action="apply-skill" data-id="${escapeHtml(item.id)}">使用技能</button>
          </div>
        </article>
      `;
    }

    const media = item.image
      ? `<img loading="lazy" src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}">`
      : `<div class="inspiration-card-text-cover"><p>${escapeHtml(item.content)}</p></div>`;
    const ratioStyle = item.ratio ? ` style="aspect-ratio: ${escapeHtml(item.ratio)}"` : '';
    return `
      <article class="inspiration-card" data-item-kind="${escapeHtml(item.kind)}" data-item-id="${escapeHtml(item.id)}">
        <div class="inspiration-card-media"${ratioStyle}>
          <button type="button" class="inspiration-card-open" data-action="open-detail" data-kind="${escapeHtml(item.kind)}" data-id="${escapeHtml(item.id)}" aria-label="查看 ${escapeHtml(item.name)} 详情">
            ${media}
          </button>
          <button type="button" class="inspiration-card-fav${item.favorite ? ' is-active' : ''}" data-action="toggle-favorite" data-kind="${escapeHtml(item.kind)}" data-id="${escapeHtml(item.id)}" aria-label="${item.favorite ? '取消收藏' : '收藏'}" aria-pressed="${item.favorite}">
            ${item.favorite ? STAR_FILLED : STAR_OUTLINE}
          </button>
          <button type="button" class="inspiration-card-apply" data-action="apply-card" data-kind="${escapeHtml(item.kind)}" data-id="${escapeHtml(item.id)}">应用提示词</button>
        </div>
        <div class="inspiration-card-footer">
          <h3 class="inspiration-card-title" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h3>
          ${item.kind === 'template' ? `<span class="inspiration-card-source">${escapeHtml(SOURCE_LABELS[item.source] || item.source || '我的模板')}</span>` : ''}
        </div>
      </article>
    `;
  }

  function findItem(kind, id) {
    if (kind === 'external') {
      const row = externalItems.get(id.split(':')[0])?.items.find((item) => item.id === id);
      return row ? externalInspiration(row) : null;
    }
    if (kind === 'skill') return combinedSkills().find((item) => item.id === id) || null;
    return combinedInspirations().find((item) => item.kind === kind && item.id === id) || null;
  }

  function applyInspirationPrompt(content, mode = 'replace') {
    const current = composer.getValue();
    composer.setValue({ prompt: mergePrompt(current.prompt, content, mode) });
    root.querySelector('.inspiration-composer-shell')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    composer.focus();
  }

  function applySkill(skillId) {
    composer.setValue({ mode: 'agent', skillId });
    root.querySelector('.inspiration-composer-shell')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    composer.focus();
  }

  function toggleFavorite(kind, id) {
    if (kind === 'template') {
      const target = templateState.templates.find((item) => item.id === id);
      if (!target) return;
      toggleTemplateFavorite(templateState, id, !target.favorite);
      renderDiscovery();
      const seq = ++templatePersistSeq;
      templateSeqById.set(id, seq);
      templatePersistPending += 1;
      templatePersistQueue = templatePersistQueue
        .catch(() => {})
        .then(async () => {
          const snapshot = JSON.parse(JSON.stringify(templateState));
          const response = await fetch('/api/prompt-templates', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(snapshot),
          });
          if (!response.ok) throw new Error('收藏状态保存失败');
          persistedTemplateState = snapshot;
          if (seq === templatePersistSeq) {
            window.dispatchEvent(new CustomEvent('prompt-templates-changed', {
              detail: { state: snapshot, origin: 'inspiration' },
            }));
          }
        })
        .catch((error) => {
          if (!active) return;
          if (templateSeqById.get(id) === seq) {
            const persisted = persistedTemplateState.templates.find((item) => item.id === id);
            toggleTemplateFavorite(templateState, id, Boolean(persisted?.favorite));
            renderDiscovery();
            if (activeDialog?.id === id) renderDialog();
          }
          showNotice(error);
        })
        .finally(() => {
          templatePersistPending = Math.max(0, templatePersistPending - 1);
        });
      return;
    }

    const bucket = kind === 'skill' ? localFavorites.skills : localFavorites.builtin;
    if (bucket.has(id)) bucket.delete(id);
    else bucket.add(id);
    writeLocalFavorites(localFavorites);
    renderDiscovery();
  }

  function closeDialog() {
    if (!activeDialog) return;
    activeDialog = null;
    dialogFocusTrap?.release();
    dialogFocusTrap = null;
    dialogHost.hidden = true;
    dialogHost.replaceChildren();
    if (dialogTrigger?.isConnected) dialogTrigger.focus();
    dialogTrigger = null;
  }

  function renderDialog() {
    if (!activeDialog) return;
    const item = findItem(activeDialog.kind, activeDialog.id);
    if (!item) {
      closeDialog();
      return;
    }
    const isSkill = item.kind === 'skill';
    const link = safeSourceLink(item.url);
    dialogHost.hidden = false;
    dialogHost.innerHTML = `
      <section class="inspiration-dialog-card" role="dialog" aria-modal="true" aria-labelledby="inspiration-dialog-title">
        <div class="inspiration-dialog-head">
          <h2 id="inspiration-dialog-title">${escapeHtml(item.name)}</h2>
          <button type="button" class="inspiration-dialog-close" data-action="close-dialog" aria-label="关闭弹窗">${icon('template-close')}</button>
        </div>
        <div class="inspiration-dialog-meta">
          <span class="inspiration-card-source">${escapeHtml(sourceName(item.source) || '我的模板')}</span>
          ${item.author ? `<span>作者：${escapeHtml(item.author)}</span>` : ''}
          ${item.tags?.map((tag) => `<span>${escapeHtml(tag)}</span>`).join('') || ''}
          ${item.category && item.category !== '全部' ? `<span>分类：${escapeHtml(item.category)}</span>` : ''}
        </div>
        ${item.image && (item.kind !== 'external' || !failedImages.has(item.image)) ? `<img class="inspiration-dialog-image${item.kind === 'external' ? ' inspiration-external-image' : ''}" src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}">` : ''}
        <p class="inspiration-dialog-prompt">${escapeHtml(isSkill ? item.description : item.content || '前往原站查看案例和提示词。')}</p>
        <div class="inspiration-dialog-actions">
          <button type="button" data-action="toggle-favorite" data-kind="${escapeHtml(item.kind)}" data-id="${escapeHtml(item.id)}">
            ${item.favorite ? STAR_FILLED : STAR_OUTLINE}
            <span>${item.favorite ? '已收藏' : '收藏'}</span>
          </button>
          ${isSkill
            ? `<button type="button" class="is-primary" data-action="dialog-apply-skill" data-id="${escapeHtml(item.id)}">使用技能</button>`
            : item.content ? `<button type="button" data-action="dialog-copy" data-kind="${escapeHtml(item.kind)}" data-id="${escapeHtml(item.id)}">复制提示词</button>
               <button type="button" data-action="dialog-apply" data-mode="append" data-kind="${escapeHtml(item.kind)}" data-id="${escapeHtml(item.id)}">追加到创作框</button>
               <button type="button" class="is-primary" data-action="dialog-apply" data-mode="replace" data-kind="${escapeHtml(item.kind)}" data-id="${escapeHtml(item.id)}">替换到创作框</button>` : ''}
          ${link ? `<a class="inspiration-external-link" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">查看原站</a>` : ''}
        </div>
      </section>
    `;
    dialogFocusTrap?.release();
    dialogFocusTrap = trapFocus(dialogHost, { restoreFocus: false });
    requestAnimationFrame(() => dialogHost.querySelector('.inspiration-dialog-close')?.focus());
  }

  function openDialog(kind, id, trigger) {
    dialogTrigger = trigger;
    activeDialog = { kind, id };
    renderDialog();
  }

  async function loadTemplates() {
    templatesLoading = true;
    templatesError = '';
    if (selectedSource === 'custom') renderDiscovery();
    try {
      await templatePersistQueue.catch(() => {});
      const seqAtStart = templatePersistSeq;
      const payload = await apiJson('/api/prompt-templates');
      await templatePersistQueue.catch(() => {});
      if (!active || seqAtStart !== templatePersistSeq) return;
      templateState = restorePromptTemplateState(payload);
      persistedTemplateState = JSON.parse(JSON.stringify(templateState));
    } catch (error) {
      if (!active || error.name === 'AbortError') return;
      templatesError = error.message || '加载失败';
    } finally {
      if (active) {
        templatesLoading = false;
        if (selectedSource === 'custom') renderDiscovery();
      }
    }
  }

  async function loadSkills() {
    skillsLoading = true;
    skillsError = '';
    if (activeTab === 'skills') renderDiscovery();
    try {
      const payload = await apiJson('/api/agent/skills');
      if (!active) return;
      skills = Array.isArray(payload.skills) ? payload.skills : [];
      skillsWarnings = (Array.isArray(payload.warnings) ? payload.warnings : [])
        .slice(0, 5)
        .map((warning) => `技能目录警告：${warning?.entryName || warning?.skillId || '目录'} · ${warning?.message || '条目不可用'}`);
    } catch (error) {
      if (!active || error.name === 'AbortError') return;
      skillsError = error.message || '加载失败';
    } finally {
      if (active) {
        skillsLoading = false;
        if (activeTab === 'skills') renderDiscovery();
      }
    }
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
    async onFiles(files) {
      if (uploading || submitting) return;
      const next = files.map((file) => {
        const id = crypto.randomUUID();
        const url = URL.createObjectURL(file);
        pendingFiles.set(id, { file, url });
        return { id, name: file.name, url };
      });
      const current = composer.getValue();
      composer.setValue({ attachments: normalizeConversationAttachments([...current.attachments, ...next]).slice(0, 32) });
      clearPendingFiles(composer.getValue().attachments);
    },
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

  const resizeObserver = new ResizeObserver((entries) => {
    if (!active) return;
    const width = entries[0]?.contentRect?.width || waterfallHost.clientWidth;
    const nextColumns = columnCountForWidth(width);
    if (nextColumns !== columnCount) {
      columnCount = nextColumns;
      renderDiscovery();
    }
  });
  resizeObserver.observe(waterfallHost);

  function selectSource(id) {
    if (id === selectedSource) return;
    selectedSource = id;
    activeTab = id === 'local' ? 'skills' : 'inspiration';
    selectedCategory = 'all';
    displayedCount = batchSize();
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
      displayedCount = batchSize();
      renderDiscovery();
      return;
    }

    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) {
      if (event.target === dialogHost) closeDialog();
      return;
    }
    const { action, id, kind, mode, projectId } = actionButton.dataset;

    if (action === 'close-notice') {
      hideNotice();
    } else if (action === 'retry-projects') {
      void loadProjects();
    } else if (action === 'retry-discovery') {
      const current = getExternalSource();
      if (current) {
        void loadExternalItems(current);
        renderDiscovery();
      } else if (activeTab === 'skills') void loadSkills();
      else void loadTemplates();
    } else if (action === 'sync-source' || action === 'sync-all') {
      void syncSources(action === 'sync-source' ? selectedSource : null);
    } else if (action === 'load-more') {
      const oldCount = displayedCount;
      displayedCount += batchSize();
      const discovery = getDiscoveryData();
      renderWaterfall(discovery);
      const first = discovery.filtered[oldCount];
      const kindOfFirst = discovery.source ? 'external' : first?.kind;
      const control = first && (findWaterfallControl({ action: 'open-detail', kind: kindOfFirst, id: first.id })
        || findWaterfallControl({ action: 'apply-skill', kind: kindOfFirst, id: first.id }));
      control?.focus();
    } else if (action === 'reset-filters') {
      searchQuery = '';
      searchInput.value = '';
      favoritesOnly = false;
      selectedCategory = 'all';
      displayedCount = batchSize();
      renderDiscovery();
    } else if (action === 'toggle-favorites-filter') {
      favoritesOnly = !favoritesOnly;
      displayedCount = batchSize();
      renderDiscovery();
    } else if (action === 'new-project') {
      try {
        const index = projectsIndex || await apiJson('/api/projects');
        const workspaceId = index?.defaultWorkspaceId || index?.workspaces?.[0]?.id;
        if (!workspaceId) throw new Error('未找到可用项目目录');
        const created = await apiJson('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId, name: '' }),
        });
        await openCanvas(created.id, true);
      } catch (error) {
        if (active) showNotice(error);
      }
    } else if (action === 'open-project' && projectId) {
      try {
        await openCanvas(projectId);
      } catch (error) {
        if (active) showNotice(error);
      }
    } else if (action === 'toggle-favorite' && kind && id) {
      toggleFavorite(kind, id);
      if (activeDialog?.id === id) renderDialog();
    } else if (action === 'apply-card' && kind && id) {
      const item = findItem(kind, id);
      if (item?.content) applyInspirationPrompt(item.content, 'replace');
    } else if (action === 'apply-skill' && id) {
      applySkill(id);
    } else if (action === 'open-detail' && kind && id) {
      openDialog(kind, id, actionButton);
    } else if (action === 'close-dialog') {
      closeDialog();
    } else if (action === 'dialog-apply' && kind && id) {
      const item = findItem(kind, id);
      if (item?.content) {
        closeDialog();
        applyInspirationPrompt(item.content, mode || 'replace');
      }
    } else if (action === 'dialog-apply-skill' && id) {
      closeDialog();
      applySkill(id);
    } else if (action === 'dialog-copy' && kind && id) {
      const item = findItem(kind, id);
      if (item?.content) {
        try {
          await navigator.clipboard.writeText(item.content);
          showNotice('提示词已复制到剪贴板');
        } catch {
          showNotice('复制失败，请手动选中复制');
        }
      }
    }
  }, { signal });

  root.addEventListener('error', (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('inspiration-external-image')) return;
    failedImages.add(img.getAttribute('src'));
    img.remove();
  }, { capture: true, signal });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    displayedCount = batchSize();
    renderDiscovery();
  }, { signal });

  searchClear.addEventListener('click', () => {
    searchQuery = '';
    searchInput.value = '';
    displayedCount = batchSize();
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
    if (event.key !== 'Escape') return;
    if (activeDialog) {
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

  window.addEventListener('prompt-templates-changed', (event) => {
    if (!active || event.detail?.origin === 'inspiration') return;
    if (event.detail?.state) {
      if (templatePersistPending > 0) return;
      templateState = restorePromptTemplateState(event.detail.state);
      persistedTemplateState = JSON.parse(JSON.stringify(templateState));
      if (selectedSource === 'custom') renderDiscovery();
    } else {
      void loadTemplates();
    }
  }, { signal });

  renderTargetMenu();
  renderProjects();
  renderDiscovery();
  void loadConversations();
  void loadProjects();
  void loadTemplates();
  void loadSkills();
  void refreshSources();

  return function unmountInspirationPage() {
    if (!active) return;
    active = false;
    clearTimeout(sourceTimer);
    if (rebalanceFrame) cancelAnimationFrame(rebalanceFrame);
    closeDialog();
    resizeObserver.disconnect();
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
