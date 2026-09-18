// 主入口 (PixiJS v8)
// 只负责画布渲染：网格、节点图形、连线
// UI 层（工具栏、菜单等）由 HTML/CSS 实现

import * as PIXI from 'pixi.js';
import { NodeManager } from './NodeManager.js';
import { ConnectionManager } from './ConnectionManager.js';
import { GenerationController } from './GenerationController.js';
import { icons as svgIcons } from './icons.js';
import { PromptTemplateLibrary } from './PromptTemplateLibrary.js';
import { ImageLightbox } from './ImageLightbox.js';
import { GenerationLog } from './GenerationLog.js';
import { SettingsPanel } from './SettingsPanel.js';
import { connectGeneralSettingsSync, loadGeneralSettings, readSetting } from './settingsStore.js';
import { mergePrompt } from './promptTemplateState.js';
import { AgentPanel } from './AgentPanel.js';
import { errorHandler } from './ErrorHandler.js';
import { EventRouter } from './EventRouter.js';
import { escapeHtml, migrateLegacyStorageKeys } from './utils.js';

migrateLegacyStorageKeys();

const GRID_SIZE = 24;
const GRID_DOT_RADIUS = 1;
const DEFAULT_NODE_WIDTH = 300;
const IMPORTED_NODE_GAP = 32;
const SUPPORTED_IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i;
const SUPPORTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);
const NODE_CLIPBOARD_TYPE = 'application/x-zhenhui-canvas-nodes';
const NODE_CLIPBOARD_TEXT = 'zhenhui-canvas:nodes';
const INTERACTION_MODE_STORAGE_KEY = 'zhenhui-canvas-interaction-mode';
const MINIMAP_VISIBLE_KEY = 'zhenhui-canvas-minimap-visible';
const GRID_VISIBLE_KEY = 'zhenhui-canvas-grid-visible';
const SNAP_ENABLED_KEY = 'zhenhui-canvas-snap-enabled';
const PENDING_PROJECT_SAVE_KEY = 'zhenhui-canvas-pending-project-save';

function readInteractionMode() {
  try {
    return localStorage.getItem(INTERACTION_MODE_STORAGE_KEY) === 'select' ? 'select' : 'pan';
  } catch {
    return 'pan';
  }
}

function readMinimapVisible() {
  try {
    const v = localStorage.getItem(MINIMAP_VISIBLE_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}

function readGridVisible() {
  try {
    const v = localStorage.getItem(GRID_VISIBLE_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}

function readSnapEnabled() {
  try {
    const v = localStorage.getItem(SNAP_ENABLED_KEY);
    return v === null ? false : v === '1';
  } catch {
    return false;
  }
}

// ===== 全局状态 =====
const state = {
  app: null,
  nodeManager: null,
  connectionManager: null,
  promptTemplateLibrary: null,
  imageLightbox: null,
  generationLog: null,
  settingsPanel: null,
  agentPanel: null,
  agentSessions: [],
  activeAgentSessionId: '',
  projectId: null,
  projectIndex: null,
  projectRevision: 0,
  generationLogs: [],
  persistAsset: null,
  persistImageUrl: null,
  focusSelection: null,
  scale: 1,
  position: { x: 0, y: 0 },
  isPanning: false,
  isSpacePanning: false,
  isBoxSelecting: false,
  didPan: false,
  clearSelectionOnClick: false,
  dragStartPos: null,
  dragStartCanvasPos: null,
  boxSelectStart: null,
  boxSelectEnd: null,
  boxSelectEl: null,
  selectedNodeId: null,
  selectedNodeIds: new Set(),
  // 地图控件状态
  showMinimap: readMinimapVisible(),
  showGrid: readGridVisible(),
  snapEnabled: readSnapEnabled(),
  gridSize: 12,
  // 网格纹理缓存
  gridSprite: null,
  gridCacheKey: null,
  // RAF 变换合帧
  transformPending: false,
  // 交互模式：'pan'（默认，空白处拖动=平移）| 'select'（空白处拖动=框选）
  interactionMode: readInteractionMode(),
  // 画布背景色自定义（亮/暗模式独立）
  canvasBgLight: null,
  canvasBgDark: null,
  recentColorsLight: [],
  recentColorsDark: [],
  // 小地图变换缓存（由 updateMinimap 实时更新）
  _mm: null,
  // 切割模式状态
  isKnifeCutting: false,
  knifeTrail: [],
  knifeChanged: false,
  knifeSvg: null,
};

const PROJECT_SAVE_DELAY = 300;
const CANVAS_HISTORY_LIMIT = 30;
// 项目实时同步（SSE）重连退避：非 200 响应时浏览器不会自动重连，必须自己接管；
// 1s→2s→4s…上限 30s，避免后端未就绪时的重连风暴。
const PROJECT_SYNC_RETRY_INITIAL = 1000;
const PROJECT_SYNC_RETRY_MAX = 30000;
const PROJECT_SYNC_NOTICE_AFTER = 3;
let projectReady = false;
let projectSaveBusy = false;
let projectRetryAt = 0;
let lastSavedProject = '';
let lastSavedDataHash = '';
let projectSaveTimer = null;
let projectSaveNoticeShown = false;
let projectSyncSource = null;
let projectSyncRetryTimer = null;
let projectSyncRetryDelay = PROJECT_SYNC_RETRY_INITIAL;
let projectSyncFailures = 0;
let canvasHistoryCurrent = '';
let canvasHistoryTimer = null;
let canvasHistoryRestoring = false;
let canvasHistoryBatchDepth = 0;
const canvasHistoryPendingActions = [];
const canvasUndoStack = [];
const canvasRedoStack = [];

// 成功音效
let successAudio = null;
let audioUnlocked = false;

function initSuccessAudio() {
  if (!successAudio) {
    successAudio = new Audio('/sounds/success.mp3');
    successAudio.volume = 0.5;
    successAudio.preload = 'auto';
  }
}

function unlockAudio() {
  if (audioUnlocked || !successAudio) return;
  successAudio.muted = true;
  successAudio.play().then(() => {
    successAudio.pause();
    successAudio.currentTime = 0;
    successAudio.muted = false;
    audioUnlocked = true;
  }).catch(() => {});
}

function playSuccessSound() {
  if (!successAudio || !audioUnlocked) return;
  try {
    successAudio.currentTime = 0;
    successAudio.play().catch(() => {});
  } catch (e) {}
}

// 暴露给 NodeManager 使用
window.playSuccessSound = playSuccessSound;

function setProjectSaveStatus(saved) {
  const dot = document.querySelector('.project-save-status');
  if (!dot) return;
  const label = saved ? '已保存' : '未保存';
  dot.classList.toggle('is-saved', saved);
  dot.setAttribute('aria-label', label);
  dot.title = label;
}

function canvasHistorySnapshot() {
  return JSON.stringify({
    nodes: state.nodeManager?.serializeNodes() || [],
    connections: state.connectionManager?.serializeConnections() || [],
  });
}

function resetCanvasHistory() {
  clearTimeout(canvasHistoryTimer);
  canvasHistoryTimer = null;
  canvasHistoryPendingActions.length = 0;
  canvasUndoStack.length = 0;
  canvasRedoStack.length = 0;
  canvasHistoryCurrent = canvasHistorySnapshot();
}

function captureCanvasHistory() {
  canvasHistoryTimer = null;
  if (canvasHistoryRestoring || canvasHistoryBatchDepth || !state.nodeManager || !state.connectionManager) return;
  const next = canvasHistorySnapshot();
  if (!canvasHistoryCurrent) {
    canvasHistoryCurrent = next;
    return;
  }
  if (next === canvasHistoryCurrent) return;
  canvasUndoStack.push(canvasHistoryCurrent);
  if (canvasUndoStack.length > CANVAS_HISTORY_LIMIT) canvasUndoStack.shift();
  canvasRedoStack.length = 0;
  canvasHistoryCurrent = next;
}

function scheduleCanvasHistory(delay = 0) {
  if (canvasHistoryRestoring || canvasHistoryBatchDepth) return;
  clearTimeout(canvasHistoryTimer);
  canvasHistoryTimer = setTimeout(captureCanvasHistory, delay);
}

function beginCanvasHistoryBatch() {
  canvasHistoryBatchDepth += 1;
  clearTimeout(canvasHistoryTimer);
  canvasHistoryTimer = null;
}

function endCanvasHistoryBatch() {
  canvasHistoryBatchDepth = Math.max(0, canvasHistoryBatchDepth - 1);
  if (canvasHistoryBatchDepth) return;
  captureCanvasHistory();
  const pending = canvasHistoryPendingActions.splice(0);
  pending.forEach((action) => action === 'undo' ? undoCanvas() : redoCanvas());
}

function restoreCanvasHistory(serialized) {
  const snapshot = JSON.parse(serialized);
  const selectedIds = [...(state.nodeManager?.selectedIds || [])];
  canvasHistoryRestoring = true;
  try {
    state.nodeManager?.finishTextEditing();
    state.nodeManager?.restoreNodes(snapshot.nodes || []);
    state.connectionManager?.restoreConnections(snapshot.connections || []);
    state.nodeManager?.resumeGenerations();
    state.nodeManager?.restoreSelection(selectedIds);
    canvasHistoryCurrent = serialized;
    scheduleMinimapRender();
  } finally {
    canvasHistoryRestoring = false;
  }
}

function undoCanvas() {
  if (canvasHistoryBatchDepth) {
    canvasHistoryPendingActions.push('undo');
    return true;
  }
  // 清除待处理的历史捕获定时器
  clearTimeout(canvasHistoryTimer);
  canvasHistoryTimer = null;
  // 如果当前状态还未成为历史，立即捕获
  const currentSnapshot = canvasHistorySnapshot();
  if (currentSnapshot !== canvasHistoryCurrent) {
    canvasUndoStack.push(canvasHistoryCurrent);
    if (canvasUndoStack.length > CANVAS_HISTORY_LIMIT) canvasUndoStack.shift();
    canvasRedoStack.length = 0;
    canvasHistoryCurrent = currentSnapshot;
  }
  if (!canvasUndoStack.length) return false;
  const target = canvasUndoStack.pop();
  canvasRedoStack.push(canvasHistoryCurrent);
  restoreCanvasHistory(target);
  return true;
}

function redoCanvas() {
  if (canvasHistoryBatchDepth) {
    canvasHistoryPendingActions.push('redo');
    return true;
  }
  // 清除待处理的历史捕获定时器
  clearTimeout(canvasHistoryTimer);
  canvasHistoryTimer = null;
  // 如果当前状态还未成为历史，立即捕获
  const currentSnapshot = canvasHistorySnapshot();
  if (currentSnapshot !== canvasHistoryCurrent) {
    canvasUndoStack.push(canvasHistoryCurrent);
    if (canvasUndoStack.length > CANVAS_HISTORY_LIMIT) canvasUndoStack.shift();
    canvasHistoryCurrent = currentSnapshot;
  }
  if (!canvasRedoStack.length) return false;
  const target = canvasRedoStack.pop();
  canvasUndoStack.push(canvasHistoryCurrent);
  restoreCanvasHistory(target);
  return true;
}

// 跨浏览器实时同步：本客户端唯一标识，用于后端广播时排除自身回声
const CLIENT_ID = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now() + Math.random());

function projectSnapshot() {
  return {
    version: 1,
    revision: state.projectRevision,
    nodes: state.nodeManager?.serializeNodes() || [],
    connections: state.connectionManager?.serializeConnections() || [],
    viewport: { x: state.position.x, y: state.position.y, scale: state.scale },
    theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    canvasBackground: { light: state.canvasBgLight, dark: state.canvasBgDark },
    generationLogs: state.generationLogs,
    agentSessions: state.agentSessions,
    activeAgentSessionId: state.activeAgentSessionId,
  };
}

function projectDataHash() {
  return JSON.stringify({
    nodes: state.nodeManager?.serializeNodes() || [],
    connections: state.connectionManager?.serializeConnections() || [],
    canvasBackground: { light: state.canvasBgLight, dark: state.canvasBgDark },
    generationLogs: state.generationLogs,
    agentSessions: state.agentSessions,
    activeAgentSessionId: state.activeAgentSessionId,
  });
}

function applyProject(project, remote = false) {
  const revision = Number(project?.revision) || 0;
  if (remote && revision <= state.projectRevision) return;
  const selectedIds = remote ? [...state.nodeManager.selectedIds] : [];
  const generationUi = remote ? state.nodeManager.getUiState() : null;
  state.projectRevision = revision;
  state.canvasBgLight = project?.canvasBackground?.light || null;
  state.canvasBgDark = project?.canvasBackground?.dark || null;
  if (!remote) {
    state.position.x = Number(project?.viewport?.x) || 0;
    state.position.y = Number(project?.viewport?.y) || 0;
    state.scale = Math.max(0.1, Math.min(4, Number(project?.viewport?.scale) || 1));
  }
  state.generationLogs.splice(0, state.generationLogs.length, ...JSON.parse(JSON.stringify(project?.generationLogs || [])));
  state.agentPanel?.loadProject(project?.agentSessions || [], project?.activeAgentSessionId || '');
  state.nodeManager.refreshTheme();
  state.nodeManager.restoreNodes(project?.nodes || []);
  state.connectionManager.restoreConnections(project?.connections || []);
  state.nodeManager.resumeGenerations();
  if (remote) {
    state.nodeManager.setUiState(generationUi);
    state.nodeManager.restoreSelection(selectedIds);
  }
  state.agentPanel?.resumeTasks();
  updateThemeButton();
  applyThemeToCanvas();
  updateTransform();
  updateColorPanel();
}

async function loadProjectIndex() {
  const response = await fetch('/api/projects');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  state.projectIndex = await response.json();
  const requestedProjectId = new URLSearchParams(location.search).get('projectId');
  state.projectId = state.projectIndex.projects?.some((item) => item.id === requestedProjectId)
    ? requestedProjectId
    : state.projectIndex.activeProjectId || state.projectIndex.projects?.[0]?.id;
  const current = state.projectIndex.projects?.find((item) => item.id === state.projectId);
  const label = document.querySelector('.project-name-display');
  if (label && current) label.textContent = current.name;
}

async function loadPromptTemplates() {
  try {
    const response = await fetch('/api/prompt-templates');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.promptTemplateLibrary?.restoreState(await response.json());
  } catch (error) {
    console.warn('模板库恢复失败，将使用内置模板：', error);
  }
}

async function savePromptTemplates(payload) {
  const response = await fetch('/api/prompt-templates', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

function pendingSaveKey() {
  return `${PENDING_PROJECT_SAVE_KEY}:${state.projectId || ''}`;
}

function stashPendingProject(serialized) {
  try { localStorage.setItem(pendingSaveKey(), serialized); } catch {}
}

function takePendingProject() {
  try {
    const key = pendingSaveKey();
    const value = localStorage.getItem(key);
    if (value != null) localStorage.removeItem(key);
    return value;
  } catch {
    return null;
  }
}

async function loadProject({ recoverPending = true } = {}) {
  let createdInitialNode = false;
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(state.projectId)}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const project = await response.json();
    applyProject(project);
    if (new URLSearchParams(location.search).get('new') === '1' && !project.nodes?.length) {
      const canvas = state.app.canvas.getBoundingClientRect();
      const nodeId = state.nodeManager.createNode('image-generation', (canvas.width / 2 - state.position.x) / state.scale - DEFAULT_NODE_WIDTH / 2, (canvas.height / 2 - state.position.y) / state.scale - 100);
      state.nodeManager.selectNode(nodeId);
      createdInitialNode = true;
    }
  } catch (error) {
    console.warn('项目恢复失败，将使用空白画布：', error);
  } finally {
    lastSavedProject = JSON.stringify(projectSnapshot());
    lastSavedDataHash = projectDataHash();
    projectReady = true;
    setProjectSaveStatus(true);
    if (createdInitialNode) await saveProject(true);
    if (recoverPending) {
      const pending = takePendingProject();
      if (pending && pending !== lastSavedProject) {
        try {
          applyProject(JSON.parse(pending));
          await saveProject(true);
        } catch (error) {
          console.warn('未保存草稿恢复失败：', error);
        }
      }
    }
  }
}

async function saveProject(force = false) {
  if (!projectReady || projectRetryAt === Infinity || (!force && (projectSaveBusy || Date.now() < projectRetryAt))) return;
  if (projectSaveBusy) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return saveProject(force);
  }
  const serialized = JSON.stringify(projectSnapshot());
  if (!force && serialized === lastSavedProject) {
    setProjectSaveStatus(true);
    return;
  }
  setProjectSaveStatus(false);
  projectSaveBusy = true;
  // 记录真实状态码：catch 里需要区分「4xx 请求本身有问题，重试不会自愈」与「5xx/网络错误」
  let saveStatus = 0;
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(state.projectId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
      body: serialized,
      keepalive: force && new Blob([serialized]).size <= 60 * 1024,
    });
    saveStatus = response.status;
    if (response.status === 404) {
      projectRetryAt = Infinity;
      try { localStorage.removeItem(pendingSaveKey()); } catch {}
      throw new Error('HTTP 404');
    }
    if (response.status === 409) {
      await loadProject({ recoverPending: false });
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.projectRevision = Number((await response.json()).revision) || state.projectRevision;
    lastSavedProject = serialized;
    lastSavedDataHash = projectDataHash();
    try { localStorage.removeItem(pendingSaveKey()); } catch {}
    projectRetryAt = 0;
    projectSaveNoticeShown = false;
    if (projectDataHash() !== lastSavedDataHash) scheduleProjectSave();
    else setProjectSaveStatus(true);
  } catch (error) {
    if (projectRetryAt !== Infinity) projectRetryAt = Date.now() + 5000;
    setProjectSaveStatus(false);
    // 4xx 说明请求本身不合法（如 422 字段校验失败），重试不会自愈：只靠保存点变「未保存」
    // 加 5s 静默空转，对用户等同丢数据，所以必须给一次可见提示。
    // 5xx / 网络错误仍按原策略静默重试，不打扰用户。重试策略本身不改。
    if (saveStatus >= 400 && saveStatus < 500 && saveStatus !== 409 && !projectSaveNoticeShown) {
      projectSaveNoticeShown = true;
      errorHandler.show(`项目保存失败（HTTP ${saveStatus}），数据未写入磁盘，请重新加载页面后重试`, 8000);
    }
    console.warn('项目自动保存失败：', error);
  } finally {
    projectSaveBusy = false;
  }
}

function closeProjectSyncSource() {
  if (!projectSyncSource) return;
  const source = projectSyncSource;
  projectSyncSource = null;
  source.onopen = null;
  source.onmessage = null;
  source.onerror = null;
  source.close();
}

function scheduleProjectSyncReconnect() {
  if (projectSyncRetryTimer) return;
  const delay = projectSyncRetryDelay;
  projectSyncRetryDelay = Math.min(projectSyncRetryDelay * 2, PROJECT_SYNC_RETRY_MAX);
  projectSyncRetryTimer = setTimeout(() => {
    projectSyncRetryTimer = null;
    connectProjectSync();
  }, delay);
}

function connectProjectSync() {
  if (projectSyncSource) return;
  const url = `/api/project/stream?clientId=${encodeURIComponent(CLIENT_ID)}&projectId=${encodeURIComponent(state.projectId || '')}`;
  const source = new EventSource(url);
  projectSyncSource = source;
  source.onopen = () => {
    // 连接恢复：退避与失败计数归零。后端的心跳是 SSE 注释行（`: ping`），
    // 注释不会触发任何回调，因此心跳不会被误判为错误。
    projectSyncRetryDelay = PROJECT_SYNC_RETRY_INITIAL;
    projectSyncFailures = 0;
  };
  source.onmessage = (event) => {
    try {
      const project = JSON.parse(event.data);
      if (projectDataHash() !== lastSavedDataHash) return;
      
      // 检测生成完成：任何节点从 generating 变为 success（在 applyProject 之前检测）
      const oldNodes = state.nodeManager?.nodes;
      let hasNewSuccess = false;
      if (oldNodes && Array.isArray(project?.nodes)) {
        for (const newNode of project.nodes) {
          const oldNode = oldNodes.get(newNode.id);
          const oldStatus = oldNode?.data?.status;
          const newStatus = newNode.data?.status;
          if (oldStatus === 'generating' && newStatus === 'success') {
            hasNewSuccess = true;
            break;
          }
        }
      }
      
      applyProject(project, true);
      resetCanvasHistory();
      if (new URLSearchParams(location.search).get('new') === '1' && project.nodes?.length === 1) state.nodeManager.selectNode(project.nodes[0].id);
      lastSavedProject = JSON.stringify(projectSnapshot());
      lastSavedDataHash = projectDataHash();
      setProjectSaveStatus(true);
      
      // 播放成功音效
      if (hasNewSuccess) playSuccessSound();
    } catch (error) {
      console.warn('项目实时同步应用失败：', error);
    }
  };
  source.onerror = () => {
    if (projectSyncSource !== source) return;
    const reason = source.readyState === EventSource.CLOSED ? '连接已关闭' : '连接中断';
    // 主动接管重连：非 200 响应（如后端未就绪/项目不存在）时浏览器不会自动重连，
    // 保留原实例又会与内置重连叠加出双连接，所以统一关闭后按退避重建。
    closeProjectSyncSource();
    projectSyncFailures += 1;
    if (projectSyncFailures === PROJECT_SYNC_NOTICE_AFTER) {
      errorHandler.show('项目实时同步已断开，正在自动重试…', 6000);
    }
    console.warn(`项目实时同步${reason}，${Math.round(projectSyncRetryDelay / 1000)} 秒后重连`);
    scheduleProjectSyncReconnect();
  };
}

function scheduleProjectSave() {
  clearTimeout(projectSaveTimer);
  const currentHash = projectDataHash();
  if (currentHash === lastSavedDataHash) {
    setProjectSaveStatus(true);
    return;
  }
  setProjectSaveStatus(false);
  projectSaveTimer = setTimeout(() => saveProject(), PROJECT_SAVE_DELAY);
}

function startProjectAutosave() {
  clearTimeout(projectSaveTimer);
  window.addEventListener('pagehide', () => {
    const serialized = JSON.stringify(projectSnapshot());
    if (serialized !== lastSavedProject) stashPendingProject(serialized);
    saveProject(true);
  });
}

const IMAGE_EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp' };

function blobWithImageType(blob, name) {
  let type = (blob.type || '').split(';', 1)[0].trim().toLowerCase();
  if (type === 'image/jpg') type = 'image/jpeg';
  if (!type.startsWith('image/')) type = IMAGE_EXT_MIME[String(name || '').split('.').pop()?.toLowerCase()] || type;
  return type && type !== blob.type ? new Blob([blob], { type }) : blob;
}

// persistAsset 接受 Blob 或 DataURL
async function persistAsset(blobOrDataUrl, kind = 'input', name = 'image') {
  if (!blobOrDataUrl) return null;
  try {
    let blob;
    if (typeof blobOrDataUrl === 'string') {
      if (!blobOrDataUrl.startsWith('data:image/')) return blobOrDataUrl;
      blob = await (await fetch(blobOrDataUrl)).blob();
    } else {
      blob = blobOrDataUrl;
    }
    blob = blobWithImageType(blob, name);
    const formData = new FormData();
    formData.append('file', blob, name);
    formData.append('name', name);
    formData.append('kind', kind);
    if (state.projectId) formData.append('projectId', state.projectId);
    const response = await fetch('/api/assets', { method: 'POST', body: formData });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()).url || null;
  } catch (error) {
    console.warn('图片资源保存失败：', error);
    return null;
  }
}

// persistTemplateImage 接受 Blob 或 DataURL
async function persistTemplateImage(blobOrDataUrl, _kind = 'input', name = 'template-image') {
  if (!blobOrDataUrl) return null;
  try {
    let blob;
    if (typeof blobOrDataUrl === 'string') {
      if (!blobOrDataUrl.startsWith('data:image/')) return blobOrDataUrl;
      blob = await (await fetch(blobOrDataUrl)).blob();
    } else {
      blob = blobOrDataUrl;
    }
    blob = blobWithImageType(blob, name);
    const formData = new FormData();
    formData.append('file', blob, name);
    formData.append('name', name);
    const response = await fetch('/api/templates/assets', { method: 'POST', body: formData });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()).url || null;
  } catch (error) {
    console.warn('模板图片保存失败：', error);
    return null;
  }
}

async function persistImageUrl(url, kind = 'output') {
  if (!url || url.startsWith('/api/assets/') || url.startsWith('/api/projects/')) return url;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const name = url.split(/[?#]/)[0].split('/').pop() || 'generated-image';
    return await persistAsset(blob, kind, name) || url;
  } catch (error) {
    console.warn('生成图片落盘失败：', error);
    return url;
  }
}

function localAssetParts(url) {
  const match = String(url || '').split(/[?#]/)[0].match(/^\/api\/projects\/([a-f0-9]{32})\/assets\/(input|output)\/([^/]+)$/);
  if (match) return { projectId: match[1], kind: match[2], filename: match[3] };
  const legacy = String(url || '').split(/[?#]/)[0].match(/^\/api\/assets\/(input|output)\/([^/]+)$/);
  return legacy ? { projectId: state.projectId, kind: legacy[1], filename: legacy[2] } : null;
}

async function deleteImageEverywhere(image) {
  const url = String(image?.url || '');
  if (!url) return false;
  const outputId = image?.logOutputId || image?.sourceResultId || null;
  const logId = image?.logId;
  const logs = state.generationLogs;
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const log = logs[index];
    const matchesLog = logId ? String(log.id) === String(logId) : true;
    const outputs = Array.isArray(log.outputs) ? log.outputs : [];
    const nextOutputs = outputs.filter((output) => {
      const matches = matchesLog && (outputId
        ? String(output.id) === String(outputId)
        : String(output.url) === url);
      return !matches;
    });
    if (nextOutputs.length !== outputs.length) log.outputs = nextOutputs;
    if (!log.outputs.length && (nextOutputs.length !== outputs.length || matchesLog && logId)) logs.splice(index, 1);
  }

  for (const node of state.nodeManager?.nodes?.values?.() || []) {
    if (node.type === 'preview') {
      const indexes = (node.data.images || []).map((item, index) => item?.url === url ? index : -1).filter((index) => index >= 0).reverse();
      indexes.forEach((index) => state.nodeManager.removePreviewImage(node.id, index));
    } else if (node.type === 'image-generation') {
      const data = state.nodeManager.ensureGenerationData(node);
      const indexes = data.results.map((result, index) => result?.url === url ? index : -1).filter((index) => index >= 0).reverse();
      const hadImage = data.image === url;
      const references = data.localReferences || [];
      data.localReferences = references.filter((reference) => reference !== url);
      if (hadImage) {
        data.image = null;
        data.idleImageRatio = null;
        data.idleImageWidth = null;
        data.idleImageHeight = null;
        if (!data.results.length) {
          node.w = node.minW || 300;
          node.h = node.minH || 300;
        }
      }
      indexes.forEach((index) => state.nodeManager.removeGenerationResult(node.id, index));
      if (!indexes.length && (hadImage || data.localReferences.length !== references.length)) {
        state.nodeManager.refreshGenerationNode(node);
      }
    }
  }

  const asset = localAssetParts(url);
  if (asset) {
    try {
      const assetUrl = asset.projectId ? `/api/projects/${asset.projectId}/assets/${asset.kind}/${encodeURIComponent(asset.filename)}` : `/api/assets/${asset.kind}/${encodeURIComponent(asset.filename)}`;
      const response = await fetch(assetUrl, { method: 'DELETE' });
      if (!response.ok) console.warn('本地图片删除失败：', response.status);
    } catch (error) {
      console.warn('本地图片删除失败：', error);
    }
  }
  state.generationLog?.render?.();
  await saveProject();
  return true;
}

async function deleteLogEverywhere(log) {
  const outputs = Array.isArray(log?.outputs) ? [...log.outputs] : [];
  if (!outputs.length) {
    const index = state.generationLogs.indexOf(log);
    if (index >= 0) state.generationLogs.splice(index, 1);
    state.generationLog?.render?.();
    await saveProject();
    return true;
  }
  for (const output of outputs) await deleteImageEverywhere({ ...output, logId: log.id, logOutputId: output.id });
  const index = state.generationLogs.indexOf(log);
  if (index >= 0) state.generationLogs.splice(index, 1);
  state.generationLog?.render?.();
  await saveProject();
  return true;
}

function imageFilesFromTransfer(transfer) {
  const directFiles = [...(transfer?.files || [])];
  const files = directFiles.length
    ? directFiles
    : [...(transfer?.items || [])].filter((item) => item.kind === 'file').map((item) => item.getAsFile()).filter(Boolean);
  return files.filter((file) => SUPPORTED_IMAGE_MIME.has(String(file.type).toLowerCase()) || SUPPORTED_IMAGE_FILE.test(file.name));
}

async function importImageFiles(files, canvasX, canvasY) {
  const images = (await Promise.all(files.map((file) => state.nodeManager.prepareGenerationImageFile(file, false)))).filter(Boolean);
  if (!images.length) return false;
  beginCanvasHistoryBatch();
  try {
    const columns = Math.ceil(Math.sqrt(images.length));
    const rows = Math.ceil(images.length / columns);
    const sizes = images.map((image) => state.nodeManager.getIdleGenerationSize(image.width, image.height));
    const columnWidths = Array(columns).fill(0);
    const rowHeights = Array(rows).fill(0);
    sizes.forEach((size, index) => {
      columnWidths[index % columns] = Math.max(columnWidths[index % columns], size.width);
      rowHeights[Math.floor(index / columns)] = Math.max(rowHeights[Math.floor(index / columns)], size.height);
    });
    const nodes = [];
    let y = canvasY - (rowHeights.reduce((sum, height) => sum + height, 0) + IMPORTED_NODE_GAP * (rows - 1)) / 2;
    for (let row = 0; row < rows; row += 1) {
      let x = canvasX - (columnWidths.reduce((sum, width) => sum + width, 0) + IMPORTED_NODE_GAP * (columns - 1)) / 2;
      for (let column = 0; column < columns; column += 1) {
        const index = row * columns + column;
        const image = images[index];
        if (!image) break;
        const id = createSingleNodeAt('image-generation', x, y);
        state.nodeManager.setGenerationNodeImage(id, image);
        nodes.push({ id });
        x += columnWidths[column] + IMPORTED_NODE_GAP;
      }
      y += rowHeights[row] + IMPORTED_NODE_GAP;
    }
    state.connectionManager?.redraw();
    nodes.forEach(({ id }, index) => state.nodeManager.selectNode(id, index > 0));
    scheduleMinimapRender();
    void Promise.all(nodes.map(({ id }, index) => state.nodeManager.persistGenerationImage(id, images[index])));
    return true;
  } finally {
    endCanvasHistoryBatch();
  }
}

let pendingConnectionCreate = null;
let suppressContextMenuCloseClick = false;

function cssVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function parseCssPaint(value, fallbackColor = 0x000000, fallbackAlpha = 1) {
  if (!value) return { color: fallbackColor, alpha: fallbackAlpha };
  const color = value.trim();
  if (color.startsWith('#')) {
    const hex = color.slice(1);
    if (hex.length === 3) {
      return {
        color: parseInt(hex.split('').map((c) => c + c).join(''), 16),
        alpha: 1,
      };
    }
    return { color: parseInt(hex.slice(0, 6), 16), alpha: 1 };
  }

  const rgb = color.match(/^rgba?\(([^)]+)\)$/i);
  if (!rgb) return { color: fallbackColor, alpha: fallbackAlpha };
  const [r, g, b, a] = rgb[1].split(',').map((part) => Number(part.trim()));
  return {
    color: (r << 16) + (g << 8) + b,
    alpha: Number.isFinite(a) ? a : 1,
  };
}

function readCanvasColors() {
  const background = parseCssPaint(cssVar('--Background-Canvas', '#F3F5F8'), 0xF3F5F8);
  const grid = parseCssPaint(cssVar('--Background-Grid', 'rgba(0, 9, 50, 0.1)'), 0x000932, 0.1);
  return {
    background,
    grid,
  };
}

function applyBoxSelectTheme() {
  if (!state.boxSelectEl) return;
  state.boxSelectEl.style.border = `1px solid ${cssVar('--Colors-Neutral-Neutral-Alpha-12', 'rgba(0, 5, 9, 0.8901960849761963)')}`;
  state.boxSelectEl.style.background = cssVar('--Colors-Neutral-Neutral-Alpha-3', 'rgba(0, 0, 51, 0.05882352963089943)');
}

function applyStoredTheme() {
  const storedTheme = localStorage.getItem('zhenhui-canvas-theme');
  if (storedTheme === 'dark') {
    document.documentElement.dataset.theme = 'dark';
  } else {
    delete document.documentElement.dataset.theme;
  }
}

const neutralSvgColors = new Set([
  '#1C2024',
  '#1F2533',
  '#000830',
  '#000714',
  '#000509',
  '#00002D',
]);

function normalizeSvgColor(value) {
  return value.trim().toUpperCase();
}

function themeInlineSvg(svgText, tone) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.nodeName.toLowerCase() !== 'svg') return '';
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  if (tone === 'neutral') {
    svg.querySelectorAll('[fill], [stroke]').forEach((el) => {
      for (const attr of ['fill', 'stroke']) {
        const value = el.getAttribute(attr);
        if (!value) continue;
        if (neutralSvgColors.has(normalizeSvgColor(value))) {
          el.setAttribute(attr, 'currentColor');
        }
      }
    });
  }

  return svg.outerHTML;
}

function inlineSvgIcons() {
  const icons = Array.from(document.querySelectorAll('[data-icon]'));
  icons.forEach((el) => {
    const name = el.dataset.icon;
    const tone = el.dataset.iconTone || 'neutral';
    const svg = svgIcons[name];
    if (!svg) {
      el.hidden = true;
      return;
    }
    el.innerHTML = themeInlineSvg(svg, tone);
  });
}

function updateNodeHoverMotion(enabled = readSetting('nodeHoverMotion')) {
  document.documentElement.classList.toggle('node-hover-motion-disabled', !enabled);
}

function updateNodeCardRadius(enabled = readSetting('nodeCardRadius')) {
  document.documentElement.classList.toggle('node-card-radius-disabled', !enabled);
  state.nodeManager?.refreshAllNodeVisuals();
}

// ===== 初始化 PixiJS =====
async function init() {
  // 初始化错误处理器
  errorHandler.init();

  await loadGeneralSettings();
  if (!readSetting('loadRecent') && !new URLSearchParams(location.search).get('projectId')) {
    location.replace('/');
    return;
  }
  applyStoredTheme();
  updateNodeHoverMotion();
  updateNodeCardRadius();
  loadCanvasBgState();
  inlineSvgIcons();
  const container = document.getElementById('canvas-container');

  const canvasColors = readCanvasColors();

  // PixiJS v8: 先构造，再 init
  state.app = new PIXI.Application();
  await state.app.init({
    width: container.clientWidth,
    height: container.clientHeight,
    backgroundColor: canvasColors.background.color,
    backgroundAlpha: 0,
    antialias: true,
    resolution: window.devicePixelRatio || 1,
    autoDensity: true,
  });
  const canvasBackgroundCss = cssVar('--Background-Canvas', '#F3F5F8');
  container.style.backgroundColor = canvasBackgroundCss;
  container.appendChild(state.app.canvas);
  state.app.canvas.style.backgroundColor = canvasBackgroundCss;
  state.app.canvas.style.position = 'absolute';
  state.app.canvas.style.top = '0';
  state.app.canvas.style.left = '0';
  state.app.renderer.events.cursorStyles.default = 'grab';
  state.app.canvas.style.cursor = 'grab';

  // 主容器（所有画布内容）
  state.world = new PIXI.Container();
  state.app.stage.addChild(state.world);

  // 连线层
  state.connectionLayer = new PIXI.Container();
  state.world.addChild(state.connectionLayer);

  // 节点层
  state.nodeLayer = new PIXI.Container();
  state.world.addChild(state.nodeLayer);

  // 初始化管理器
  state.focusSelection = focusSelection;
  state.resizeCanvas = resizeCanvas;
  state.persistAsset = persistAsset;
  state.persistImageUrl = persistImageUrl;
  state.saveProject = (force = false) => force ? saveProject(true) : scheduleProjectSave();
  state.scheduleHistoryCapture = scheduleCanvasHistory;
  state.beginHistoryBatch = beginCanvasHistoryBatch;
  state.endHistoryBatch = endCanvasHistoryBatch;
  state.connectionFlowEnabled = readSetting('connectionFlow');
  state.onDeleteImage = deleteImageEverywhere;
  state.onDeleteLog = deleteLogEverywhere;
  state.nodeManager = new NodeManager(state);
  const generationController = new GenerationController({ nodeManager: state.nodeManager, state });
  state.nodeManager.generationController = generationController;
  state.connectionManager = new ConnectionManager(state);
  state.imageLightbox = new ImageLightbox({
    icons: {
      ...svgIcons,
      previewArrowLeft: state.nodeManager.inlineIcon('previewArrowLeft'),
      previewArrowRight: state.nodeManager.inlineIcon('previewArrowRight'),
    },
    onAction: (action, context) => context.image?.logId
      ? state.generationLog?.handleImageAction(action, context)
      : state.nodeManager.handlePreviewImageAction(action, context),
  });
  state.generationLog = new GenerationLog({
    logs: state.generationLogs,
    icons: svgIcons,
    imageLightbox: state.imageLightbox,
    onDeleteImage: deleteImageEverywhere,
    onDeleteLog: deleteLogEverywhere,
    onImageAction: (action, context) => state.nodeManager.handlePreviewImageAction(action, context),
  });
  state.promptTemplateLibrary = new PromptTemplateLibrary({
    icons: svgIcons,
    onPersistImage: persistTemplateImage,
    onPersistState: savePromptTemplates,
    onApplyPrompt: ({ nodeId, content, mode }) => {
      const node = state.nodeManager.nodes.get(Number(nodeId));
      if (!node) return false;
      if (node.type === 'image-generation') {
        const current = state.nodeManager.getNodePrompt(nodeId);
        return state.nodeManager.setNodePrompt(nodeId, mergePrompt(current, content, mode));
      } else {
        const current = state.nodeManager.getNodeText(nodeId);
        return state.nodeManager.setNodeText(nodeId, mergePrompt(current, content, mode));
      }
    },
  });

  state.agentPanel = new AgentPanel(state, svgIcons);
  state.settingsPanel = new SettingsPanel({
    icons: svgIcons,
    onApiSettingsChange: (settings) => {
      state.nodeManager?.updateApiSettings(settings);
      state.agentPanel?.updateApiSettings(settings);
    },
    onChange: (name, enabled) => {
      if (name === 'showGenerationTime') state.nodeManager?.refreshAllNodeVisuals();
      if (name === 'nodeHoverMotion') updateNodeHoverMotion(enabled);
      if (name === 'nodeCardRadius') updateNodeCardRadius(enabled);
      if (name === 'connectionFlow') state.connectionManager?.setAnimationEnabled(enabled);
    },
  });

  try { await loadProjectIndex(); } catch (error) { console.warn('项目索引恢复失败：', error); }
  await loadPromptTemplates();
  await loadProject();
  resetCanvasHistory();
  startProjectAutosave();
  connectProjectSync();
  connectGeneralSettingsSync((settings) => state.settingsPanel?.applyGeneralSettings(settings));

  // 绘制网格
  drawGrid();

  // 事件
  bindEvents();

  // 初始变换
  updateInteractionMode();
  updateTransform();
}

// ===== 绘制网格 =====
function drawGrid() {
  if (!state.showGrid) {
    if (state.gridSprite) state.gridSprite.visible = false;
    return;
  }

  const width = state.app.screen.width;
  const height = state.app.screen.height;
  const offsetX = ((state.position.x % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
  const offsetY = ((state.position.y % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;

  // [R31] 网格颜色只由主题决定（--Background-Grid 仅在两份主题 CSS 中定义，
  // JS 运行时不改写），用主题标识做缓存键，readCanvasColors 的 getComputedStyle
  // 读取移到缓存未命中之后，滚动/缩放高频重绘不再重复读取。
  const cacheKey = `grid:${getCurrentThemeKey()}`;
  if (state.gridCacheKey === cacheKey && state.gridSprite) {
    state.gridSprite.visible = true;
    state.gridSprite.width = width;
    state.gridSprite.height = height;
    state.gridSprite.tilePosition.set(offsetX, offsetY);
    return;
  }

  const { grid } = readCanvasColors();

  state.gridSprite?.destroy({ texture: true, textureSource: true });

  const tileSize = GRID_SIZE * 8;
  const g = new PIXI.Graphics();
  g.setFillStyle({ color: grid.color, alpha: grid.alpha });
  for (let x = 0; x < tileSize; x += GRID_SIZE) {
    for (let y = 0; y < tileSize; y += GRID_SIZE) {
      g.circle(x, y, GRID_DOT_RADIUS);
      if (x === 0) g.circle(tileSize, y, GRID_DOT_RADIUS);
      if (y === 0) g.circle(x, tileSize, GRID_DOT_RADIUS);
      if (x === 0 && y === 0) g.circle(tileSize, tileSize, GRID_DOT_RADIUS);
    }
  }
  g.fill();

  const texture = state.app.renderer.generateTexture({
    target: g,
    frame: new PIXI.Rectangle(0, 0, tileSize, tileSize),
  });
  g.destroy();

  const sprite = new PIXI.TilingSprite({ texture, width, height });
  sprite.eventMode = 'none';
  sprite.tilePosition.set(offsetX, offsetY);
  state.app.stage.addChildAt(sprite, 0);

  state.gridSprite = sprite;
  state.gridCacheKey = cacheKey;
}

function applyThemeToCanvas() {
  const customColor = getCurrentCanvasBg();
  const fallbackColor = cssVar('--Background-Canvas', '#F3F5F8');
  const colorHex = customColor || fallbackColor;
  const parsed = parseCssPaint(colorHex);
  if (state.app?.renderer?.background) {
    state.app.renderer.background.color = parsed.color;
  }
  if (state.app?.canvas) {
    state.app.canvas.style.backgroundColor = colorHex;
  }
  drawGrid();
  scheduleMinimapRender();
}

// ===== 画布背景色设置 =====
const RECENT_COLORS_MAX = 8;
const PRESET_COLORS = {
  light: ['#FCFCFD', '#F0F0F3', '#F7F9FF', '#EDF2FE', '#E8E8EC', '#E0E1E6'],
  dark: ['#111113', '#212225', '#141726', '#182449', '#272A2D', '#2E3135'],
};

function loadCanvasBgState() {
  try {
    state.canvasBgLight = localStorage.getItem('zhenhui-canvas-bg-light') || null;
    state.canvasBgDark = localStorage.getItem('zhenhui-canvas-bg-dark') || null;
    const recentLight = localStorage.getItem('zhenhui-canvas-bg-recent-light');
    const recentDark = localStorage.getItem('zhenhui-canvas-bg-recent-dark');
    state.recentColorsLight = recentLight ? JSON.parse(recentLight) : [];
    state.recentColorsDark = recentDark ? JSON.parse(recentDark) : [];
  } catch {
    state.canvasBgLight = null;
    state.canvasBgDark = null;
    state.recentColorsLight = [];
    state.recentColorsDark = [];
  }
}

function getCurrentThemeKey() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function getCurrentCanvasBg() {
  return getCurrentThemeKey() === 'dark' ? state.canvasBgDark : state.canvasBgLight;
}

function getCurrentPresetColors() {
  return PRESET_COLORS[getCurrentThemeKey()];
}

function getCurrentRecentColors() {
  return getCurrentThemeKey() === 'dark' ? state.recentColorsDark : state.recentColorsLight;
}

function setCurrentRecentColors(colors) {
  if (getCurrentThemeKey() === 'dark') {
    state.recentColorsDark = colors;
    localStorage.setItem('zhenhui-canvas-bg-recent-dark', JSON.stringify(colors));
  } else {
    state.recentColorsLight = colors;
    localStorage.setItem('zhenhui-canvas-bg-recent-light', JSON.stringify(colors));
  }
}

function normalizeColor(hex) {
  if (!hex) return null;
  let h = hex.trim().toLowerCase();
  if (h.startsWith('#')) h = h.slice(1);
  if (h.length === 3) {
    h = h.split('').map(c => c + c).join('');
  }
  if (h.length !== 6 || !/^[0-9a-f]{6}$/.test(h)) return null;
  return '#' + h;
}

function hexToRgb(hex) {
  const normalized = normalizeColor(hex);
  if (!normalized) return { r: 255, g: 0, b: 0 };
  const value = normalized.slice(1);
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

function rgbToHsv({ r, g, b }) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return {
    h: Math.round(h),
    s: max === 0 ? 0 : d / max,
    v: max,
  };
}

function hsvToRgb({ h, s, v }) {
  const c = v * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

function rgbToHex({ r, g, b }) {
  return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
}

function hueToRgb(hue) {
  const { r, g, b } = hsvToRgb({ h: hue, s: 1, v: 1 });
  return `rgb(${r}, ${g}, ${b})`;
}

function getCurrentHsv() {
  const current = getCurrentCanvasBg() || cssVar('--Background-Canvas', '#F3F5F8');
  return rgbToHsv(hexToRgb(current));
}

function setCanvasBgFromHsv(hsv, options) {
  setCanvasBgColor(rgbToHex(hsvToRgb(hsv)), options);
}

function setCanvasBgColor(hex, { skipRecent = false } = {}) {
  const normalized = normalizeColor(hex);
  if (!normalized) return;

  const theme = getCurrentThemeKey();
  if (theme === 'dark') {
    state.canvasBgDark = normalized;
    localStorage.setItem('zhenhui-canvas-bg-dark', normalized);
  } else {
    state.canvasBgLight = normalized;
    localStorage.setItem('zhenhui-canvas-bg-light', normalized);
  }

  if (!skipRecent) addToRecentColors(normalized);
  applyThemeToCanvas();
  updateColorPanel();
}

function resetCanvasBgColor() {
  const theme = getCurrentThemeKey();
  if (theme === 'dark') {
    state.canvasBgDark = null;
    localStorage.removeItem('zhenhui-canvas-bg-dark');
  } else {
    state.canvasBgLight = null;
    localStorage.removeItem('zhenhui-canvas-bg-light');
  }
  applyThemeToCanvas();
  updateColorPanel();
}

function addToRecentColors(hex) {
  if (!hex) return;
  const normalized = hex.toLowerCase();
  let colors = getCurrentRecentColors().filter((c) => c.toLowerCase() !== normalized);
  colors.unshift(normalized);
  if (colors.length > RECENT_COLORS_MAX) {
    colors = colors.slice(0, RECENT_COLORS_MAX);
  }
  setCurrentRecentColors(colors);
}

function openColorPanel() {
  const panel = document.getElementById('color-panel');
  if (!panel) return;
  panel.classList.add('open');
  updateColorPanel();
}

function closeColorPanel() {
  const panel = document.getElementById('color-panel');
  if (panel) panel.classList.remove('open');
}

function toggleColorPanel() {
  const panel = document.getElementById('color-panel');
  if (!panel) return;
  if (panel.classList.contains('open')) closeColorPanel();
  else openColorPanel();
}


function updateColorPanel() {
  const input = document.getElementById('color-input');
  const preview = document.getElementById('color-preview');
  const previewDot = document.querySelector('#color-preview .color-preview-dot');
  const hueThumb = document.querySelector('#color-hue .color-hue-thumb');
  const presets = document.getElementById('color-presets');
  const recentList = document.getElementById('color-recent-list');
  if (!input || !preview || !previewDot || !hueThumb || !presets || !recentList) return;

  const current = getCurrentCanvasBg() || cssVar('--Background-Canvas', '#F3F5F8');
  input.value = current.slice(1).toUpperCase();
  const hsv = rgbToHsv(hexToRgb(current));
  preview.style.setProperty('--color-preview-base', hueToRgb(hsv.h));
  previewDot.style.left = `${hsv.s * 100}%`;
  previewDot.style.top = `${(1 - hsv.v) * 100}%`;
  hueThumb.style.left = `${(hsv.h / 360) * 100}%`;

  presets.innerHTML = getCurrentPresetColors().map((c) => {
    const isSelected = c.toLowerCase() === current.toLowerCase();
    const color = escapeHtml(c);
    return `<button class="color-swatch${isSelected ? ' selected' : ''}" type="button" data-color="${color}" style="background:${color}" title="${color.toUpperCase()}"></button>`;
  }).join('');

  const recentColors = getCurrentRecentColors();
  if (recentColors.length === 0) {
    recentList.innerHTML = '<span class="color-empty">暂无</span>';
  } else {
    recentList.innerHTML = recentColors.map((c) => {
      const isSelected = c.toLowerCase() === current.toLowerCase();
      const color = escapeHtml(c);
      return `<button class="color-swatch${isSelected ? ' selected' : ''}" type="button" data-color="${color}" style="background:${color}" title="${color.toUpperCase()}"></button>`;
    }).join('');
  }
}

function updateThemeButton() {
  const button = document.querySelector('[data-action="toggle-theme"]');
  if (!button) return;
  const isDark = document.documentElement.dataset.theme === 'dark';
  button.setAttribute('aria-pressed', String(isDark));
  button.title = isDark ? '亮色模式' : '暗色模式';
}

function toggleTheme() {
  const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  if (nextTheme === 'dark') {
    document.documentElement.dataset.theme = 'dark';
    localStorage.setItem('zhenhui-canvas-theme', 'dark');
  } else {
    delete document.documentElement.dataset.theme;
    localStorage.setItem('zhenhui-canvas-theme', 'light');
  }
  updateThemeButton();
  state.nodeManager?.refreshTheme();
  state.connectionManager?.redraw();
  applyThemeToCanvas();
  updateColorPanel();
}

// ===== 地图控件按钮 =====
function updateMapButtons() {
  const setBtn = (action, on) => {
    const btn = document.querySelector(`[data-action="${action}"]`);
    if (!btn) return;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  };
  setBtn('toggle-map', state.showMinimap);
  setBtn('toggle-grid', state.showGrid);
  setBtn('toggle-snap', state.snapEnabled);
}

function updateInteractionMode() {
  const isPan = state.interactionMode === 'pan';

  // 更新按钮图标和状态
  const btn = document.querySelector('[data-action="toggle-mode"]');
  if (btn) {
    const iconSpan = btn.querySelector('.ui-icon');
    if (iconSpan) {
      const iconName = isPan ? 'grab' : 'select';
      iconSpan.dataset.icon = iconName;
      const svg = svgIcons[iconName];
      iconSpan.innerHTML = svg ? themeInlineSvg(svg, 'neutral') : '';
    }
    btn.classList.toggle('active', !isPan);
    btn.title = isPan ? '切换为选择模式' : '切换为抓手模式';
  }

  // 更新鼠标样式
  if (state.app?.canvas && !state.isSpacePanning) {
    state.app.canvas.style.cursor = isPan ? 'grab' : 'default';
  }
}

function toggleInteractionMode() {
  state.interactionMode = state.interactionMode === 'pan' ? 'select' : 'pan';
  try {
    localStorage.setItem(INTERACTION_MODE_STORAGE_KEY, state.interactionMode);
  } catch {}
  updateInteractionMode();
}

function toggleMinimap() {
  state.showMinimap = !state.showMinimap;
  const minimap = document.getElementById('minimap');
  if (minimap) minimap.style.display = state.showMinimap ? '' : 'none';
  if (state.showMinimap) scheduleMinimapRender();
  try {
    localStorage.setItem(MINIMAP_VISIBLE_KEY, state.showMinimap ? '1' : '0');
  } catch {}
  updateMapButtons();
}

function toggleGrid() {
  state.showGrid = !state.showGrid;
  drawGrid();
  try {
    localStorage.setItem(GRID_VISIBLE_KEY, state.showGrid ? '1' : '0');
  } catch {}
  updateMapButtons();
}

function toggleSnap() {
  state.snapEnabled = !state.snapEnabled;
  try {
    localStorage.setItem(SNAP_ENABLED_KEY, state.snapEnabled ? '1' : '0');
  } catch {}
  updateMapButtons();
}

function resetViewTo100() {
  const rect = state.app.canvas.getBoundingClientRect();
  const cx = rect.width / 2;
  const cy = rect.height / 2;

  // 记录屏幕中心当前对应的世界坐标
  const worldX = (cx - state.position.x) / state.scale;
  const worldY = (cy - state.position.y) / state.scale;

  // 缩放归 100%，反算平移使屏幕中心仍对准同一世界坐标
  state.scale = 1;
  state.position.x = cx - worldX;
  state.position.y = cy - worldY;

  updateTransform();
}

// 聚焦到选中节点（100% 缩放）；无选中则适配所有节点
function focusSelection() {
  const nodeMap = state.nodeManager?.nodes;
  const rect = state.app.canvas.getBoundingClientRect();

  // 收集要聚焦的节点
  let focusNodes = [];
  if (state.selectedNodeIds?.size > 0) {
    for (const id of state.selectedNodeIds) {
      const n = nodeMap?.get(id);
      if (n) focusNodes.push(n);
    }
  } else if (state.selectedNodeId && nodeMap?.has?.(state.selectedNodeId)) {
    focusNodes.push(nodeMap.get(state.selectedNodeId));
  }

  // 没选中节点但有节点：聚焦所有节点
  if (focusNodes.length === 0 && nodeMap && nodeMap.size > 0) {
    focusNodes = Array.from(nodeMap.values());
  }

  // 无任何节点：原点居中，100% 缩放
  if (focusNodes.length === 0) {
    state.scale = 1;
    state.position = { x: rect.width / 2, y: rect.height / 2 };
    updateTransform();
    return;
  }

  // 计算包围盒
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of focusNodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  if (focusNodes.length === 1) {
    // 单个节点：固定 100% 缩放
    state.scale = 1;
  } else {
    // 多个节点：自适应缩放（带 padding），上限 200%，下限 10%
    const padding = 100;
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    const scaleX = (rect.width - padding * 2) / w;
    const scaleY = (rect.height - padding * 2) / h;
    state.scale = Math.max(0.1, Math.min(scaleX, scaleY, 2));
  }

  state.position.x = rect.width / 2 - cx * state.scale;
  state.position.y = rect.height / 2 - cy * state.scale;
  updateTransform();
}

// ===== 小地图渲染 & 交互 =====
// 用 HTML div 渲染（参考 Infinite-Canvas 实现），性能更好
// 全局概览模式：显示所有节点的包围盒 + 当前视口

let minimapState = null;
let minimapRenderQueued = false;

// 获取节点的画布坐标包围盒
function getNodeRect(node) {
  const x = node.x;
  const y = node.y;
  return { x, y, w: node.w || 300, h: node.h || 200 };
}

// 获取当前视口在画布坐标系中的包围盒
function getCurrentViewRect() {
  const vpLeft   = -state.position.x / state.scale;
  const vpTop    = -state.position.y / state.scale;
  const vpWidth  = state.app.screen.width  / state.scale;
  const vpHeight = state.app.screen.height / state.scale;
  return { x: vpLeft, y: vpTop, w: vpWidth, h: vpHeight };
}

// 计算所有节点 + 当前视口的包围盒（用于小地图缩放适配）
function calcMinimapBounds() {
  const nodeMap = state.nodeManager?.nodes;
  if (!nodeMap || nodeMap.size === 0) {
    const r = getCurrentViewRect();
    return { x: r.x - 500, y: r.y - 500, w: r.w + 1000, h: r.h + 1000 };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [id, node] of nodeMap.entries()) {
    const r = getNodeRect(node);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  // 也把当前视口加进去
  const vr = getCurrentViewRect();
  minX = Math.min(minX, vr.x);
  minY = Math.min(minY, vr.y);
  maxX = Math.max(maxX, vr.x + vr.w);
  maxY = Math.max(maxY, vr.y + vr.h);

  const pad = Math.max(200, (maxX - minX) * 0.08);
  return { x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 };
}

function scheduleMinimapRender() {
  if (minimapRenderQueued) return;
  minimapRenderQueued = true;
  scheduleFrame(() => {
    minimapRenderQueued = false;
    renderMinimap();
  });
}

state.requestMinimapRender = scheduleMinimapRender;

let minimapNodeCache = new Map();

function renderMinimap() {
  const content = document.getElementById('minimap-content');
  if (!content) return;

  const bounds = calcMinimapBounds();
  const cw = content.clientWidth  || 156;
  const ch = content.clientHeight || 108;
  const scale = Math.min(cw / bounds.w, ch / bounds.h);
  const mapW = bounds.w * scale;
  const mapH = bounds.h * scale;
  const ox = (cw - mapW) / 2;
  const oy = (ch - mapH) / 2;

  minimapState = { bounds, scale, ox, oy, cw, ch };

  const nodeMap = state.nodeManager?.nodes;
  const newCache = new Map();
  if (nodeMap && nodeMap.size > 0) {
    nodeMap.forEach((node, id) => {
      const r = getNodeRect(node);
      const left   = ox + (r.x - bounds.x) * scale;
      const top    = oy + (r.y - bounds.y) * scale;
      const width  = Math.max(3, r.w * scale);
      const height = Math.max(3, r.h * scale);
      const isSelected = state.selectedNodeIds?.has?.(id) || state.selectedNodeId === id;
      const hash = `${left.toFixed(1)},${top.toFixed(1)},${width.toFixed(1)},${height.toFixed(1)},${isSelected}`;
      const old = minimapNodeCache.get(id);
      if (old?.hash === hash) {
        newCache.set(id, old);
        return;
      }

      let el = old?.el;
      if (!el) {
        el = document.createElement('div');
        el.className = 'minimap-node';
        el.dataset.nodeId = id;
        content.appendChild(el);
      }
      el.className = `minimap-node${isSelected ? ' selected' : ''}`;
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      el.style.width = `${width}px`;
      el.style.height = `${height}px`;
      newCache.set(id, { hash, el });
    });
  }

  minimapNodeCache.forEach((entry, id) => {
    if (!newCache.has(id)) entry.el.remove();
  });
  minimapNodeCache = newCache;

  let vp = document.getElementById('minimap-viewport');
  if (!vp) {
    vp = document.createElement('div');
    vp.id = 'minimap-viewport';
    content.appendChild(vp);
  }
  updateMinimapViewport();
}

function updateMinimapViewport() {
  const viewport = document.getElementById('minimap-viewport');
  if (!viewport || !minimapState) return;
  const r = getCurrentViewRect();
  const { bounds, scale, ox, oy } = minimapState;
  if (r.x < bounds.x || r.y < bounds.y || r.x + r.w > bounds.x + bounds.w || r.y + r.h > bounds.y + bounds.h) {
    scheduleMinimapRender();
    return;
  }
  viewport.style.left   = `${ox + (r.x - bounds.x) * scale}px`;
  viewport.style.top    = `${oy + (r.y - bounds.y) * scale}px`;
  viewport.style.width  = `${Math.max(8, r.w * scale)}px`;
  viewport.style.height = `${Math.max(8, r.h * scale)}px`;
}

// 小地图坐标 → 画布坐标
function minimapToCanvas(mx, my) {
  if (!minimapState) renderMinimap();
  const s = minimapState;
  if (!s) return null;
  return {
    x: (mx - s.ox) / s.scale + s.bounds.x,
    y: (my - s.oy) / s.scale + s.bounds.y,
  };
}

function centerViewportOnWorldPoint(point) {
  const rect = state.app.canvas.getBoundingClientRect();
  state.position.x = rect.width  / 2 - point.x * state.scale;
  state.position.y = rect.height / 2 - point.y * state.scale;
  updateTransform();
}

// ===== RAF 合并调度器 =====
let frameCallbacks = [];
let frameScheduled = false;

function scheduleFrame(fn) {
  frameCallbacks.push(fn);
  if (frameScheduled) return;
  frameScheduled = true;
  requestAnimationFrame(() => {
    frameScheduled = false;
    const cbs = frameCallbacks.splice(0);
    cbs.forEach(fn => {
      try { fn(); }
      catch (err) { console.error('scheduleFrame callback 失败:', err); }
    });
  });
}

// ===== 更新变换 =====
let canvasResizeFrame = 0;
function resizeCanvas() {
  if (!state.app || canvasResizeFrame) return;
  canvasResizeFrame = 1;
  scheduleFrame(() => {
    canvasResizeFrame = 0;
    const container = document.getElementById('canvas-container');
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const background = getCurrentCanvasBg() || cssVar('--Background-Canvas', '#F3F5F8');
    container.style.backgroundColor = background;
    state.app.canvas.style.backgroundColor = background;
    if (state.app.screen.width !== width || state.app.screen.height !== height) state.app.renderer.resize(width, height);
    drawGrid();
    state.app.render();
    scheduleMinimapRender();
  });
}

function updateTransform() {
  if (state.transformPending) return;
  state.transformPending = true;
  scheduleFrame(() => {
    state.transformPending = false;
    state.world.position.set(state.position.x, state.position.y);
    state.world.scale.set(state.scale);
    state.nodeManager?.updateTransform();
    state.connectionManager?.updateTransform();
    drawGrid();
    document.getElementById('zoom-display').textContent = Math.round(state.scale * 100) + '%';
    updateMinimapViewport();
  });
}

function isTextEditingTarget(target) {
  const tagName = target?.tagName;
  return target?.isContentEditable ||
    tagName === 'INPUT' ||
    tagName === 'TEXTAREA' ||
    tagName === 'SELECT';
}

function getCanvasPointFromEvent(e) {
  const rect = state.app.canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  return {
    sx,
    sy,
    wx: (sx - state.position.x) / state.scale,
    wy: (sy - state.position.y) / state.scale,
  };
}

function beginPan(e, clearSelectionOnClick = false) {
  e.preventDefault();
  state.isPanning = true;
  state.didPan = false;
  state.clearSelectionOnClick = clearSelectionOnClick;
  state.dragStartPos = { x: e.clientX, y: e.clientY };
  state.dragStartCanvasPos = { ...state.position };
  state.app.canvas.style.cursor = 'grabbing';
  state.app.canvas.setPointerCapture(e.pointerId);
  document.body.classList.add('is-panning');
}

function finishPan(e) {
  const wasPanning = state.isPanning;
  const didPan = state.didPan;
  const clearSelectionOnClick = state.clearSelectionOnClick;
  state.isPanning = false;
  state.didPan = false;
  state.clearSelectionOnClick = false;
  state.dragStartPos = null;
  state.dragStartCanvasPos = null;
  if (!state.isSpacePanning) state.app.canvas.style.cursor = state.interactionMode === 'pan' ? 'grab' : 'default';
  if (e?.pointerId != null && state.app.canvas.hasPointerCapture?.(e.pointerId)) {
    state.app.canvas.releasePointerCapture(e.pointerId);
  }
  if (wasPanning && clearSelectionOnClick && !didPan) {
    state.nodeManager?.finishTextEditing();
    state.nodeManager?.deselectAll();
    state.connectionManager?.clearSelection();
  }
  // 平移结束后移除 panning 类，并按最新画布位置重算工具条
  if (wasPanning) {
    document.body.classList.remove('is-panning');
    state.nodeManager?.updateFloatingToolbar();
  }
  return { wasPanning, didPan };
}

function ensureBoxSelectElement() {
  if (state.boxSelectEl) return state.boxSelectEl;
  const el = document.createElement('div');
  el.id = 'box-select-rect';
  el.style.position = 'fixed';
  el.style.zIndex = '900';
  el.style.pointerEvents = 'none';
  el.style.borderRadius = '4px';
  el.style.display = 'none';
  document.body.appendChild(el);
  state.boxSelectEl = el;
  applyBoxSelectTheme();
  return el;
}

function beginBoxSelect(e) {
  e.preventDefault();
  state.connectionManager?.clearSelection();
  state.isBoxSelecting = true;
  state.didPan = false;
  state.boxSelectStart = getCanvasPointFromEvent(e);
  state.boxSelectEnd = state.boxSelectStart;
  const el = ensureBoxSelectElement();
  applyBoxSelectTheme();
  el.style.display = 'block';
  updateBoxSelectElement();
  state.app.canvas.setPointerCapture(e.pointerId);
}

function updateBoxSelect(e) {
  if (!state.isBoxSelecting) return;
  state.boxSelectEnd = getCanvasPointFromEvent(e);
  const dx = state.boxSelectEnd.sx - state.boxSelectStart.sx;
  const dy = state.boxSelectEnd.sy - state.boxSelectStart.sy;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) state.didPan = true;
  updateBoxSelectElement();
}

function updateBoxSelectElement() {
  if (!state.boxSelectEl || !state.boxSelectStart || !state.boxSelectEnd) return;
  const rect = state.app.canvas.getBoundingClientRect();
  const left = rect.left + Math.min(state.boxSelectStart.sx, state.boxSelectEnd.sx);
  const top = rect.top + Math.min(state.boxSelectStart.sy, state.boxSelectEnd.sy);
  const width = Math.abs(state.boxSelectEnd.sx - state.boxSelectStart.sx);
  const height = Math.abs(state.boxSelectEnd.sy - state.boxSelectStart.sy);
  state.boxSelectEl.style.left = `${left}px`;
  state.boxSelectEl.style.top = `${top}px`;
  state.boxSelectEl.style.width = `${width}px`;
  state.boxSelectEl.style.height = `${height}px`;
}

function finishBoxSelect(e) {
  if (!state.isBoxSelecting) return false;
  const start = state.boxSelectStart;
  const end = state.boxSelectEnd || start;
  const didSelectBox = state.didPan;

  state.isBoxSelecting = false;
  state.didPan = false;
  state.boxSelectStart = null;
  state.boxSelectEnd = null;
  if (state.boxSelectEl) state.boxSelectEl.style.display = 'none';
  if (e?.pointerId != null && state.app.canvas.hasPointerCapture?.(e.pointerId)) {
    state.app.canvas.releasePointerCapture(e.pointerId);
  }

  if (!didSelectBox || !start || !end) {
    // 选择模式下单击空白处 → 取消选中所有节点
    if (state.interactionMode === 'select') {
      state.nodeManager?.finishTextEditing();
      state.nodeManager?.deselectAll();
    }
    return true;
  }
  const rect = {
    x: Math.min(start.wx, end.wx),
    y: Math.min(start.wy, end.wy),
    w: Math.abs(end.wx - start.wx),
    h: Math.abs(end.wy - start.wy),
  };
  state.nodeManager.selectNodesInRect(rect, e?.shiftKey ?? false);
  return true;
}

function isCanvasWheelTarget(target) {
  if (!target?.closest) return false;
  if (target.closest('#project-controls, #toolbar, #map-controls, #context-menu')) return false;
  const menu = target.closest('.generation-param-menu, .text-node-param-menu');
  if (menu && menu.scrollHeight > menu.clientHeight) return false;
  const promptEditor = target.closest('.generation-prompt-editor, .text-node-prompt-editor');
  if (promptEditor && promptEditor.scrollHeight > promptEditor.clientHeight) return false;
  if (target.closest('.canvas-node.text-editing .canvas-text-editor')) return false;
  return !!target.closest('.canvas-node, #canvas-container canvas');
}

function isCanvasPointerTarget(target) {
  if (!target?.closest) return false;
  if (target.closest('#project-controls, #toolbar, #map-controls, #context-menu')) return false;
  return !!target.closest('.canvas-node, #canvas-container canvas');
}

function handleCanvasWheel(e) {
  if (!isCanvasWheelTarget(e.target)) return;
  if (state.isKnifeCutting) {
    e.preventDefault();
    return;
  }
  e.preventDefault();
  state.nodeManager?.hideInputTextPreview();
  if (!readSetting('wheelZoom')) {
    state.position.x -= e.deltaX;
    state.position.y -= e.deltaY;
    updateTransform();
    return;
  }
  const zoomSpeed = 0.1;
  const oldScale = state.scale;
  if (e.deltaY < 0) {
    state.scale = Math.min(state.scale * (1 + zoomSpeed), 10);
  } else {
    state.scale = Math.max(state.scale / (1 + zoomSpeed), 0.02);
  }
  const rect = state.app.canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  state.position.x = mx - (mx - state.position.x) * (state.scale / oldScale);
  state.position.y = my - (my - state.position.y) * (state.scale / oldScale);
  updateTransform();
}

function handleDocumentPointerDown(e) {
  if (!isCanvasPointerTarget(e.target)) return;
  if (e.button === 1) {
    beginPan(e);
    e.stopPropagation();
    return;
  }
  if (e.button === 0 && state.isSpacePanning) {
    beginPan(e);
    e.stopPropagation();
  }
}

function handleDocumentPointerMove(e) {
  const point = getCanvasPointFromEvent(e);
  state.lastPointerWorld = { x: point.wx, y: point.wy };
  state.connectionManager?.updateHoverAt(point.wx, point.wy, e.target);
  if (state.connectionManager?.drawingConnection) {
    state.connectionManager.updateDrawingConnection(point.wx, point.wy);
  }

  if (!state.isPanning || !state.dragStartPos) return;
  const dx = e.clientX - state.dragStartPos.x;
  const dy = e.clientY - state.dragStartPos.y;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
    state.didPan = true;
    state.nodeManager?.hideInputTextPreview();
  }
  state.position.x = state.dragStartCanvasPos.x + dx;
  state.position.y = state.dragStartCanvasPos.y + dy;
  updateTransform();
}

function handleDocumentPointerUp(e) {
  const drawingConnection = state.connectionManager?.drawingConnection;
  if (drawingConnection) {
    const { fromNodeId, toNodeId } = drawingConnection;
    const point = getCanvasPointFromEvent(e);
    const targetElement = e.target.closest?.('.canvas-node-card')?.closest('.canvas-node');
    const targetElementId = Number(targetElement?.dataset.nodeId);
    const targetNode = (Number.isFinite(targetElementId) && state.nodeManager?.nodes?.get(targetElementId))
      || state.nodeManager?.getNodeAt(point.wx, point.wy);
    const canvasRect = state.app?.canvas?.getBoundingClientRect();
    const insideCanvas = Boolean(canvasRect
      && e.clientX >= canvasRect.left
      && e.clientX <= canvasRect.right
      && e.clientY >= canvasRect.top
      && e.clientY <= canvasRect.bottom);
    const blockedTarget = e.target.closest?.('#project-controls, #toolbar, #map-controls, #context-menu');

    e.preventDefault();
    e.stopPropagation();
    if (targetNode) {
      state.connectionManager.finishDrawConnection(targetNode.id);
    } else {
      state.connectionManager.cancelDrawConnection();
      if (insideCanvas && !blockedTarget) showContextMenu(e.clientX, e.clientY, { fromNodeId, toNodeId });
    }
  }
  if (!state.isPanning) return;
  finishPan(e);
}

async function openProjectHome() {
  state.nodeManager?.deselectAll();
  state.nodeManager?.hideFloatingToolbar();
  if (projectReady) await saveProject(true);
  location.href = '/?home=1';
}

// [R34] showProjectDeleteConfirmation / newProjectName 已删除：仅定义无调用，
// project-home.js 有各自的实现（project-home.js:45）。

async function renameProject(newName) {
  if (!state.projectId || !newName?.trim()) return false;
  try {
    await fetch(`/api/projects/${encodeURIComponent(state.projectId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName.trim() })
    });
    const label = document.querySelector('.project-name-display');
    if (label) label.textContent = newName.trim();
    return true;
  } catch (error) {
    console.error('重命名失败', error);
    return false;
  }
}

function toggleCanvasUi() {
  const collapsed = document.body.classList.toggle('canvas-ui-collapsed');
  const logo = document.querySelector('.logo-icon');
  logo?.setAttribute('title', collapsed ? '显示界面控件' : '隐藏界面控件');
  logo?.setAttribute('aria-label', collapsed ? '显示界面控件' : '隐藏界面控件');
}

function startEditProjectName() {
  const display = document.querySelector('.project-name-display');
  if (!display) return;
  const currentName = display.textContent;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'project-name-input';
  input.value = currentName;
  display.replaceWith(input);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  let isFinishing = false;
  const finishEdit = async (shouldSave = true) => {
    if (isFinishing) return;
    isFinishing = true;
    const newName = input.value.trim();
    if (shouldSave && newName && newName !== currentName) {
      const success = await renameProject(newName);
      const newDisplay = document.createElement('span');
      newDisplay.className = 'project-name-display';
      newDisplay.textContent = success ? newName : currentName;
      input.replaceWith(newDisplay);
    } else {
      const newDisplay = document.createElement('span');
      newDisplay.className = 'project-name-display';
      newDisplay.textContent = currentName;
      input.replaceWith(newDisplay);
    }
    document.removeEventListener('pointerdown', outsideClickHandler, true);
  };
  const outsideClickHandler = (e) => {
    if (!e.target.closest('.project-name-input') && !e.target.closest('.project-name-panel')) {
      e.stopPropagation();
      finishEdit(true);
    }
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', outsideClickHandler, true);
  }, 100);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finishEdit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finishEdit(false);
    }
  });
}


function bindEvents() {
  // [R34] 存到 state.router 使其可 unbind()（此前局部变量无法解绑，事件重绑场景会叠加监听器）
  // 重入防御：重复调用 bindEvents 前先解绑旧 router，避免监听器叠加
  state.router?.unbind();
  state.router = new EventRouter(state, {
    handleCanvasWheel,
    unlockAudio,
    handleDocumentPointerDown,
    handleDocumentPointerMove,
    handleDocumentPointerUp,
    getCanvasPointFromEvent,
    beginPan,
    startKnifeCut,
    continueKnifeCut,
    endKnifeCut,
    beginBoxSelect,
    updateBoxSelect,
    finishBoxSelect,
    finishPan,
    updateTransform,
    updateMinimapViewport,
    scheduleMinimapRender,
    showContextMenu,
    closeContextMenu,
    imageFilesFromTransfer,
    importImageFiles,
    isCanvasPointerTarget,
    isTextEditingTarget,
    toggleCanvasUi,
    openProjectHome,
    startEditProjectName,
    undoCanvas,
    redoCanvas,
    toggleInteractionMode,
    readSetting,
    focusSelection,
    resizeCanvas,
    toggleTheme,
    toggleColorPanel,
    closeColorPanel,
    getCurrentHsv,
    setCanvasBgFromHsv,
    setCanvasBgColor,
    resetCanvasBgColor,
    toggleMinimap,
    toggleGrid,
    toggleSnap,
    resetViewTo100,
    minimapToCanvas,
    centerViewportOnWorldPoint,
    createNodeAt,
    NODE_CLIPBOARD_TYPE,
    NODE_CLIPBOARD_TEXT,
    getPendingConnectionCreate: () => pendingConnectionCreate,
    consumeContextMenuCloseSuppression: () => {
      if (!suppressContextMenuCloseClick) return false;
      suppressContextMenuCloseClick = false;
      return true;
    },
    updateMapButtons,
  });

  updateThemeButton();
  state.router.bind();
}

// ===== 显示创建菜单 =====
function resetContextMenu(menu) {
  menu.querySelectorAll('.menu-item').forEach((item) => {
    item.hidden = false;
  });
  menu.querySelectorAll('.menu-separator').forEach((separator) => {
    separator.hidden = false;
  });
}

function updateContextMenuSeparators(menu) {
  const children = Array.from(menu.children);
  menu.querySelectorAll('.menu-separator').forEach((separator) => {
    const index = children.indexOf(separator);
    const hasVisibleBefore = children.slice(0, index).some((item) => item.matches?.('.menu-item') && !item.hidden);
    const hasVisibleAfter = children.slice(index + 1).some((item) => item.matches?.('.menu-item') && !item.hidden);
    separator.hidden = !(hasVisibleBefore && hasVisibleAfter);
  });
}

function closeContextMenu() {
  const menu = document.getElementById('context-menu');
  if (!menu) return;
  menu.style.display = 'none';
  pendingConnectionCreate = null;
  resetContextMenu(menu);
}

function showContextMenu(x, y, { fromNodeId = null, toNodeId = null } = {}) {
  const menu = document.getElementById('context-menu');
  if (!menu) return false;
  resetContextMenu(menu);

  // 保存画布坐标（用于创建节点时转换）
  const rect = state.app.canvas.getBoundingClientRect();
  const sx = x - rect.left;
  const sy = y - rect.top;
  const canvasX = Math.round((sx - state.position.x) / state.scale);
  const canvasY = Math.round((sy - state.position.y) / state.scale);
  menu.dataset.x = String(canvasX);
  menu.dataset.y = String(canvasY);
  pendingConnectionCreate = null;

  if (fromNodeId != null || toNodeId != null) {
    const fromNode = state.nodeManager?.nodes?.get(fromNodeId);
    const toNode = state.nodeManager?.nodes?.get(toNodeId);
    const inputMenuTypes = new Set(['image-generation', 'text']);
    let visibleCount = 0;
    menu.querySelectorAll('.menu-item[data-node-type]').forEach((item) => {
      const nodeType = item.dataset.nodeType;
      const compatible = fromNodeId != null
        ? Boolean(fromNode
          && state.connectionManager?.canConnectTypes(fromNode.type, nodeType))
        : Boolean(toNode
          && inputMenuTypes.has(nodeType)
          && state.connectionManager?.canConnectTypes(nodeType, toNode.type));
      item.hidden = !compatible;
      if (compatible) visibleCount += 1;
    });
    updateContextMenuSeparators(menu);
    if (!visibleCount) {
      menu.style.display = 'none';
      return false;
    }
    pendingConnectionCreate = { fromNodeId, toNodeId, canvasX, canvasY };
    suppressContextMenuCloseClick = true;
    setTimeout(() => {
      suppressContextMenuCloseClick = false;
    }, 0);
  }

  menu.style.display = 'block';
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';

  // 防止菜单超出视口
  scheduleFrame(() => {
    const r = menu.getBoundingClientRect();
    if (r.right > window.innerWidth) menu.style.left = (x - r.width) + 'px';
    if (r.bottom > window.innerHeight) menu.style.top = (y - r.height) + 'px';
  });
  return true;
}

// ===== 在指定位置创建节点 =====
function createSingleNodeAt(type, canvasX, canvasY) {
  return state.nodeManager.createNode(type, canvasX, canvasY);
}

function createNodeAt(type, canvasX, canvasY) {
  const id = createSingleNodeAt(type, canvasX, canvasY);
  scheduleMinimapRender();
  return id;
}


// ===== 切割模式 =====
const KNIFE_TRAIL_LIMIT = 120;
const KNIFE_BEZIER_SEGMENTS = 28;
const KNIFE_HIT_THRESHOLD = 12;

// 线段相交判定
function segmentsIntersect(a1, a2, b1, b2) {
  const d = (a2.x - a1.x) * (b2.y - b1.y) - (a2.y - a1.y) * (b2.x - b1.x);
  if (Math.abs(d) < 1e-10) return false;
  const t = ((b1.x - a1.x) * (b2.y - b1.y) - (b1.y - a1.y) * (b2.x - b1.x)) / d;
  const u = ((b1.x - a1.x) * (a2.y - a1.y) - (b1.y - a1.y) * (a2.x - a1.x)) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

// 点到线段距离
function pointSegmentDistance(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-10) return Math.sqrt((point.x - a.x) ** 2 + (point.y - a.y) ** 2);
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.sqrt((point.x - projX) ** 2 + (point.y - projY) ** 2);
}

// 线段与矩形相交
function segmentIntersectsRect(a, b, rect) {
  if ((a.x >= rect.x && a.x <= rect.x + rect.width && a.y >= rect.y && a.y <= rect.y + rect.height) ||
      (b.x >= rect.x && b.x <= rect.x + rect.width && b.y >= rect.y && b.y <= rect.y + rect.height)) {
    return true;
  }
  const corners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
  ];
  for (let i = 0; i < 4; i++) {
    if (segmentsIntersect(a, b, corners[i], corners[(i + 1) % 4])) return true;
  }
  return false;
}

// 贝塞尔曲线采样点
function cubicPoint(from, to, t) {
  const dx = to.x - from.x;
  const cp1x = from.x + dx * 0.5;
  const cp1y = from.y;
  const cp2x = to.x - dx * 0.5;
  const cp2y = to.y;
  const t1 = 1 - t;
  return {
    x: t1 ** 3 * from.x + 3 * t1 ** 2 * t * cp1x + 3 * t1 * t ** 2 * cp2x + t ** 3 * to.x,
    y: t1 ** 3 * from.y + 3 * t1 ** 2 * t * cp1y + 3 * t1 * t ** 2 * cp2y + t ** 3 * to.y,
  };
}

// 切割线是否命中连线
function knifeHitsConnection(a, b, connection) {
  const fromNode = state.nodeManager.nodes.get(connection.fromNodeId);
  const toNode = state.nodeManager.nodes.get(connection.toNodeId);
  if (!fromNode || !toNode) return false;

  const fromRect = getNodeRect(fromNode);
  const toRect = getNodeRect(toNode);
  const from = { x: fromRect.x + fromRect.w, y: fromRect.y + fromRect.h / 2 };
  const to = { x: toRect.x, y: toRect.y + toRect.h / 2 };

  const threshold = Math.max(8, KNIFE_HIT_THRESHOLD / state.scale);
  let prev = cubicPoint(from, to, 0);
  for (let i = 1; i <= KNIFE_BEZIER_SEGMENTS; i++) {
    const cur = cubicPoint(from, to, i / KNIFE_BEZIER_SEGMENTS);
    if (segmentsIntersect(a, b, prev, cur) ||
        pointSegmentDistance(prev, a, b) <= threshold ||
        pointSegmentDistance(cur, a, b) <= threshold) {
      return true;
    }
    prev = cur;
  }
  return false;
}

// 应用切割（实时删除）
function applyKnifeCut(from, to) {
  if (!state.connectionManager || !from || !to) return;

  const nodeHits = new Set();
  const nodes = state.nodeManager.serializeNodes();
  nodes.forEach((node) => {
    const rect = getNodeRect(node);
    if (segmentIntersectsRect(from, to, rect)) {
      nodeHits.add(node.id);
    }
  });

  const connections = state.connectionManager.serializeConnections();
  const toRemove = [];
  connections.forEach((conn) => {
    if (nodeHits.has(conn.fromNodeId) || nodeHits.has(conn.toNodeId)) return;
    if (knifeHitsConnection(from, to, conn)) {
      toRemove.push(conn);
    }
  });

  if (toRemove.length === 0) return;

  if (!state.knifeChanged) {
    captureCanvasHistory();
    state.knifeChanged = true;
  }

  toRemove.forEach((conn) => {
    state.connectionManager.removeConnection(conn.fromNodeId, conn.toNodeId);
  });
}

// 平滑轨迹（二次贝塞尔）
function smoothKnifePath(pts) {
  if (pts.length < 2) return '';
  if (pts.length === 2) return `M${pts[0].x},${pts[0].y} L${pts[1].x},${pts[1].y}`;
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    const cx = (prev.x + next.x) / 2;
    const cy = (prev.y + next.y) / 2;
    d += ` Q${cur.x},${cur.y} ${cx},${cy}`;
  }
  const last = pts[pts.length - 1];
  d += ` L${last.x},${last.y}`;
  return d;
}

// 创建/更新切割轨迹 SVG
function renderKnifeTrail() {
  if (!state.knifeSvg) {
    state.knifeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    state.knifeSvg.id = 'knife-trail-svg';
    state.knifeSvg.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:9999;';
    document.body.appendChild(state.knifeSvg);
  }

  state.knifeSvg.innerHTML = '';
  if (state.knifeTrail.length < 2) return;

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const screenPts = state.knifeTrail.map((pt) => ({
    x: pt.x * state.scale + state.position.x,
    y: pt.y * state.scale + state.position.y,
  }));
  path.setAttribute('d', smoothKnifePath(screenPts));
  path.setAttribute('stroke', '#ef4444');
  path.setAttribute('stroke-width', '2.4');
  path.setAttribute('stroke-dasharray', '7 6');
  path.setAttribute('fill', 'none');
  path.setAttribute('opacity', '0.88');
  path.style.filter = 'drop-shadow(0 0 6px rgba(239,68,68,0.35))';
  // knife-cut.css 的 .knife-trail-path 负责圆角线帽/连接；上面保留属性值作为样式表未加载时的兜底
  path.classList.add('knife-trail-path');
  state.knifeSvg.appendChild(path);
}

// 清理切割状态
function cleanupKnifeMode() {
  state.isKnifeCutting = false;
  state.knifeTrail = [];
  state.knifeChanged = false;
  if (state.knifeSvg) {
    state.knifeSvg.remove();
    state.knifeSvg = null;
  }
  document.body.classList.remove('canvas-knife');
}

// 开始切割
function startKnifeCut(e) {
  if (e.button !== 0 || !e.ctrlKey) return false;
  const point = getCanvasPointFromEvent(e);
  const clickedNode = state.nodeManager.getNodeAt(point.wx, point.wy);
  if (clickedNode) return false;

  e.preventDefault();
  e.stopPropagation();
  state.isKnifeCutting = true;
  state.knifeTrail = [{ x: point.wx, y: point.wy }];
  state.knifeChanged = false;
  document.body.classList.add('canvas-knife');
  renderKnifeTrail();
  return true;
}

// 继续切割
function continueKnifeCut(e) {
  if (!state.isKnifeCutting) return;
  if (!e.ctrlKey) {
    cleanupKnifeMode();
    return;
  }

  const point = getCanvasPointFromEvent(e);
  const newPt = { x: point.wx, y: point.wy };

  if (state.knifeTrail.length > 0) {
    const last = state.knifeTrail[state.knifeTrail.length - 1];
    applyKnifeCut(last, newPt);
  }

  state.knifeTrail.push(newPt);
  if (state.knifeTrail.length > KNIFE_TRAIL_LIMIT) {
    state.knifeTrail = state.knifeTrail.slice(-KNIFE_TRAIL_LIMIT);
  }
  renderKnifeTrail();
}

// 结束切割
function endKnifeCut(e) {
  if (!state.isKnifeCutting) return false;
  // cleanupKnifeMode() 会重置 state.knifeChanged，需先缓存，否则下方判断恒为假、保存永不触发
  const knifeChanged = state.knifeChanged;
  cleanupKnifeMode();
  if (knifeChanged) {
    scheduleProjectSave();
  }
  return true;
}

// ===== 启动 =====
init().then(() => {
  // 初始化音效
  initSuccessAudio();
  
  // 应用持久化的小地图开关状态
  const minimap = document.getElementById('minimap');
  if (minimap) minimap.style.display = state.showMinimap ? '' : 'none';
  updateMapButtons();
  // 初始化小地图
  if (state.showMinimap) setTimeout(() => scheduleMinimapRender(), 100);

  // 图片保护：阻止拖拽和快速保存
  // 阻止 Alt + 点击图片触发浏览器保存 - 只针对节点内的图片，不影响节点复制功能
  const preventAltClick = (e) => {
    // 只阻止节点内部的图片元素，不阻止节点本身
    if (e.target.tagName === 'IMG' && e.altKey) {
      // 检查图片是否在节点的内容区域内
      const isInNodeContent = e.target.closest('.node-content, .preview-image-tile');
      if (isInNodeContent) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return false;
      }
    }
  };

  // 在捕获阶段阻止所有可能触发保存的事件
  ['mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu', 'pointerdown', 'pointerup'].forEach(eventType => {
    document.addEventListener(eventType, preventAltClick, true);
  });

  // 图片拖拽保护与 MutationObserver 已由 EventRouter.bindCanvasInteraction 统一处理
}).catch(console.error);
