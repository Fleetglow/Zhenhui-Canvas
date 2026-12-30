// 主入口 (PixiJS v8)
// 只负责画布渲染：网格、节点图形、连线
// UI 层（工具栏、菜单等）由 HTML/CSS 实现

// PixiJS v8 默认用 new Function 生成着色器/uniform 同步代码（跑一次报一条 CSP eval 违例，
// 且转 enforce 后 AbstractRenderer 会直接抛错、画布不渲染）。官方 polyfill 用普通循环
// 替换掉全部 new Function，连 unsafeEvalSupported 探测都不会再触发。必须先于渲染器创建导入。
import 'pixi.js/unsafe-eval';
import './layer-split.css';
import * as PIXI from 'pixi.js';
import { NodeManager } from './NodeManager.js';
import { ConnectionManager, getCurvePoint } from './ConnectionManager.js';
import { NODE_H } from './constants.js';
import { GenerationController } from './GenerationController.js';
import { icons as svgIcons } from './icons.js';
import { createPromptTemplateLibraryLoader } from './prompt-template-library-loader.js';
import { createImageLightboxLoader } from './image-lightbox-loader.js';
import { createGenerationLogLoader, generationLogOutputField } from './generation-log-loader.js';
import { applyGenerationLogCleanup, planGenerationLogCleanup } from './generation-log-cleanup.js';
import { createSettingsPanelLoader } from './settings-panel-loader.js';
import { apiSettingsSnapshot, fetchApiSettings } from './api-settings-runtime.js';
import { connectGeneralSettingsSync, loadGeneralSettings, readSetting, setSettingsErrorHandler } from './settingsStore.js';
import * as projectDraftStore from './projectDraftStore.js';
import { createSaveRetryScheduler, SAVE_RETRY_SLOW_DELAY } from './projectSaveRetry.js';
// [R-39] localStorage 键名的唯一真相源（此前这些字符串散落在 6 个文件里）
import { STORAGE_KEYS } from './storageKeys.js';
import { createSseReconnect } from './sseReconnect.js';
import { describeSseFailure } from './sseDiagnostics.js';
import { mergePrompt } from './promptTemplateState.js';
import { AgentPanel } from './AgentPanel.js';
import { errorHandler } from './ErrorHandler.js';
import { EventRouter } from './EventRouter.js';
import { escapeHtml, migrateLegacyStorageKeys, scopedImageAsset } from './utils.js';
import { switchThemeWithReveal } from './theme-reveal.js';
import { initDesktopUpdateListener } from './desktop-canvas.js';

migrateLegacyStorageKeys();
initDesktopUpdateListener();

const GRID_SIZE = 24;
const GRID_DOT_RADIUS = 1;
const DEFAULT_NODE_WIDTH = 300;
const IMPORTED_NODE_GAP = 32;
const SUPPORTED_IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i;
const SUPPORTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);
const NODE_CLIPBOARD_TYPE = 'application/x-zhenhui-canvas-nodes';
const NODE_CLIPBOARD_TEXT = 'zhenhui-canvas:nodes';
const INTERACTION_MODE_STORAGE_KEY = STORAGE_KEYS.interactionMode;
const MINIMAP_VISIBLE_KEY = STORAGE_KEYS.minimapVisible;
// [R-24] 小地图节点聚合阈值与网格划分。
// 小地图只有约 156×108 px，上千个节点会渲染成上千个互相重叠的 3px 方块 ——
// DOM 数与布局成本随节点数线性增长。超过阈值后按网格合并同格节点（DOM 上限即网格数），
// 稀疏处仍是一格一个节点，视觉基本一致。
//
// 双阈值滞回：只在 300 之上开启、跌到 250 以下才关闭。单阈值时节点数在 300 上下波动会让
// 渲染在两种模式间来回切换，而缓存 key 的命名空间随之变化（节点 id ↔ 格坐标），
// 每次切换都等于全量重建 DOM。
const MINIMAP_CLUSTER_THRESHOLD = 300;
const MINIMAP_CLUSTER_EXIT_THRESHOLD = 250;
// 网格边长按小地图实际宽度推导（不再写死 8px）：156 / 20 ≈ 8，与原来一致，
// 但小地图尺寸变化时不会失配。
const MINIMAP_CLUSTER_DIVISIONS = 20;
const GRID_VISIBLE_KEY = STORAGE_KEYS.gridVisible;
const SNAP_ENABLED_KEY = STORAGE_KEYS.snapEnabled;
// 草稿键由 projectDraftStore 统一管理（沿用同一前缀，见 projectDraftStore.DRAFT_KEY_PREFIX）。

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
  generationLogsLoaded: false,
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
  knifeMoved: false,
  knifeStart: null,
  knifeTrail: [],
  knifeChanged: false,
  knifeSvg: null,
  junctionSvg: null,
};

const PROJECT_SAVE_DELAY = 300;
// [R-28] 单次保存请求的超时：后端挂起时 fetch 永不 settle，会让 projectSaveBusy 永久为 true，
// 等待在途请求的调用方随之无限自旋。超时后主动 abort，把「永不返回」变成一次可重试的失败。
// 注意超时只覆盖 fetch + 读 body（计时器在 finally 才清），不覆盖 fetch 之前的序列化。
const PROJECT_SAVE_TIMEOUT = 20000;
const PROJECT_CLEANUP_VERIFY_TIMEOUT = 5000;
// [R-28] 等待在途保存请求的自旋上限（次数 × 50ms）。
// 必须覆盖在途请求自己的超时窗口：等待方若比被等待者先放弃，就会在请求其实即将成功时
// 返回 false（force 路径尤其明显：调用方会据此认为保存失败）。所以按超时推导，再留一点余量。
const PROJECT_SAVE_SPIN_LIMIT = Math.ceil((PROJECT_SAVE_TIMEOUT + PROJECT_CLEANUP_VERIFY_TIMEOUT) / 50) + 20;
const CANVAS_HISTORY_LIMIT = 200;
let projectReady = false;
let unloadedProject = null;
let activeDraft = null;
let desktopCloseChecks = 0;
let projectSaveBusy = false;
// 在途保存期间又产生了新改动：结束后必须补存一次，否则这些改动要等下一次编辑才落盘
// （fetch 在途时编辑事件触发的保存会被 busy 挡掉，见 saveProject 顶部）。
let projectSaveDirty = false;
let projectRetryAt = 0;
let lastSavedProject = '';
let generationLogsRequest = null;
let lastSavedDataHash = '';
let projectSaveTimer = null;
let pendingInspiration = Promise.resolve();
const inspirationImports = new Map();
const scheduledInspiration = new Set();
let projectSaveFailures = 0;
let projectSaveNoticeShown = false;
// 加载失败提示只弹一次：loadProject 会被 409 冲突重载等路径反复调用，
// 重复弹同一个提示只会把真正的后续错误刷走。
let projectLoadNoticeShown = false;
// 失败重试的排程交给独立排程器：退避、上限、撞上在途请求时的续链都在那里实现。
const projectSaveRetry = createSaveRetryScheduler({
  run: () => saveProject(),
  isBusy: () => projectSaveBusy,
  onSlowMode: (attempt) => {
    console.warn(`项目保存连续失败 ${attempt} 次，已降为每 ${Math.round(SAVE_RETRY_SLOW_DELAY / 1000)} 秒低频重试`);
    errorHandler.show('画布保存持续失败，已降为低频自动重试；数据仍保留在页面中，请勿关闭页面', 10000);
  },
});
// 项目实时同步（SSE）：所有权、退避、失败计数与告警阈值统一交给 sseReconnect.js，
// 与设置流共用一份实现（两处的清零时机此前已经漂移，见该模块头部说明）。
// 懒创建：这样 main.js 被局部求值时不会因为多一个模块级全局而需要额外替身。
let projectSyncStream = null;
let canvasHistoryCurrent = '';
let canvasHistoryTimer = null;
let canvasHistoryRestoring = false;
let canvasHistoryBatchDepth = 0;
const canvasHistoryPendingActions = [];
const canvasUndoStack = [];
const canvasRedoStack = [];

// [R-21] 撤销/重做快照的常驻体积预算（单位是**字符数**，即 UTF-16 码元）。
//
// 只按条数（CANVAS_HISTORY_LIMIT=200）限制时，大画布上单份快照可达数 MB，
// 历史会占用大量内存。体积上限使大快照的可撤销步数少于 200，避免内存无限增长。
//
// 注意这不是精确的「字节」：JSON 是纯 ASCII 时 1 字符 ≈ 1 字节，但含中文/emoji 时 V8 内部
// 按 2 字节/码元（UTF-8 下更多），实际内存可能高于该数值。作为封顶阈值够用，但不要按字节理解。
//
// 为什么不改成「结构化快照」：结构化只省掉 restore 时的一次 JSON.parse（CPU），
// 但栈里常驻 JS 对象，其占用反而**大于**紧凑的 JSON 字符串 ——
// 与「常驻内存显著下降」的预期相反。真正的内存改善需要增量 patch（只存差异），
// 那要重构 NodeManager 的变更通知，风险远高于本轮收益，故暂不落地。
const CANVAS_HISTORY_BUDGET_CHARS = 24 * 1024 * 1024;
const canvasHistoryChars = { undo: 0, redo: 0 };
function canvasHistoryPush(kind, snapshot) {
  const stack = kind === 'undo' ? canvasUndoStack : canvasRedoStack;
  stack.push(snapshot);
  canvasHistoryChars[kind] += snapshot.length;
  // 超条数或超预算都丢弃最老的快照；单份快照超预算时仍保留它。
  while (stack.length > 1 && (stack.length > CANVAS_HISTORY_LIMIT || canvasHistoryChars[kind] > CANVAS_HISTORY_BUDGET_CHARS)) {
    const dropped = stack.shift();
    canvasHistoryChars[kind] -= dropped.length;
  }
}

function canvasHistoryPop(kind) {
  const stack = kind === 'undo' ? canvasUndoStack : canvasRedoStack;
  const item = stack.pop();
  if (item !== undefined) canvasHistoryChars[kind] -= item.length;
  return item;
}

function canvasHistoryClear(kind) {
  (kind === 'undo' ? canvasUndoStack : canvasRedoStack).length = 0;
  canvasHistoryChars[kind] = 0;
}

// 成功音效
let successAudio = null;
let audioUnlocked = false;

// 以下两处 catch 是**刻意的容错**（不是漏了反馈），复核时不要按「静默失败」改：
//   ① 浏览器的自动播放策略会拒绝未交互前的 play()，这是规范行为、不是故障；
//   ② 音效纯属锦上添花，为它弹 toast 反而是噪音。
// 但失败必须**可观测**，所以保留 console.debug —— 用户反馈「没声音」时能据此定位。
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
  }).catch((error) => {
    // 自动播放被拒 → 保持 audioUnlocked=false，用户首次交互后会再试一次
    console.debug('[audio] 预解锁失败（自动播放策略），将在首次交互后重试:', error?.name);
  });
}

function playSuccessSound() {
  if (!successAudio || !audioUnlocked || readSetting('muteFeedback')) return;
  try {
    successAudio.currentTime = 0;
    successAudio.play().catch((error) => {
      console.debug('[audio] 播放成功音效失败:', error?.name);
    });
  } catch (error) {
    console.debug('[audio] 播放成功音效异常:', error);
  }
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
  canvasHistoryClear('undo');
  canvasHistoryClear('redo');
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
  canvasHistoryPush('undo', canvasHistoryCurrent);
  canvasHistoryClear('redo');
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
    // [M2] 撤销/重做**改变了画布内容**，但此前完全不触发保存：右下角状态点仍是「已保存」，
    // 而服务端拿到的还是旧内容 —— 与 C1 同源的「谎报」问题。此前唯一的兜底是 pagehide
    // 时补一次 saveProject(true)，一旦页面被强杀/崩溃，撤销结果就丢了。
    // scheduleProjectSave 内部先比对哈希：若撤销恰好回到已保存状态，状态点保持「已保存」。
    scheduleProjectSave();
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
    canvasHistoryPush('undo', canvasHistoryCurrent);
    canvasHistoryClear('redo');
    canvasHistoryCurrent = currentSnapshot;
  }
  if (!canvasUndoStack.length) return false;
  const target = canvasHistoryPop('undo');
  canvasHistoryPush('redo', canvasHistoryCurrent);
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
    canvasHistoryPush('undo', canvasHistoryCurrent);
    canvasHistoryCurrent = currentSnapshot;
  }
  if (!canvasRedoStack.length) return false;
  const target = canvasHistoryPop('redo');
  canvasHistoryPush('undo', canvasHistoryCurrent);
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
    agentSessions: state.agentSessions,
    activeAgentSessionId: state.activeAgentSessionId,
    // 未加载历史时只提交这一页新增的记录，避免把服务器历史保存为空。
    ...(state.generationLogsLoaded
      ? { generationLogs: state.generationLogs }
      : { generationLogAdditions: state.generationLogs }),
  };
}

function projectDataHash(project = projectSnapshot()) {
  const { nodes, connections, canvasBackground, generationLogs, generationLogAdditions, agentSessions, activeAgentSessionId } = project;
  return JSON.stringify({ nodes, connections, canvasBackground, generationLogs, generationLogAdditions, agentSessions, activeAgentSessionId });
}

function replaceGenerationLogs(logs) {
  state.generationLogs.length = 0;
  for (const log of logs) state.generationLogs.push(log);
}

async function loadProjectGenerationLogs() {
  if (state.generationLogsLoaded) return;
  if (!projectReady) throw new Error('画布尚未加载');
  if (!generationLogsRequest) generationLogsRequest = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const signal = AbortSignal.timeout(8000);
      const response = await fetch('/api/projects/' + encodeURIComponent(state.projectId) + '/generation-logs', { cache: 'no-store', signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const { revision, generationLogs } = await response.json();
      if (!Array.isArray(generationLogs)) throw new Error('生成记录格式错误');
      // 等待在途保存更新部分记录的基线，等待时间也必须有上限。
      const saveDeadline = performance.now() + PROJECT_SAVE_TIMEOUT + 1000;
      while (projectSaveBusy && performance.now() < saveDeadline) await new Promise((resolve) => setTimeout(resolve, 30));
      if (state.generationLogsLoaded) return;
      if (projectSaveBusy) throw new Error('画布正在保存，请重试加载生成记录');
      if (revision !== state.projectRevision) {
        // 有本地编辑时可能跳过了同步帧。撤销到干净状态后，用同一版本的完整画布和历史恢复。
        if (attempt === 1 && revision > state.projectRevision && canApplySyncedProject()) {
          const project = await fetchProject(state.projectId, { includeGenerationLogs: true, signal: AbortSignal.timeout(8000) });
          if (!projectSaveBusy && Array.isArray(project.generationLogs) && project.revision >= revision) {
            applySyncedProject(project, { hydrateLogs: true });
          }
          if (state.generationLogsLoaded) return;
        }
        continue;
      }
      const saved = JSON.parse(lastSavedProject);
      delete saved.generationLogAdditions;
      saved.generationLogs = generationLogs;
      lastSavedProject = JSON.stringify(saved);
      lastSavedDataHash = projectDataHash(saved);
      const storedIds = new Set(generationLogs.map((log) => log.id));
      const newLogs = state.generationLogs.filter((log) => !storedIds.has(log.id));
      replaceGenerationLogs(newLogs.concat(generationLogs));
      state.generationLogsLoaded = true;
      state.generationLog?.render();
      return;
    }
    throw new Error('画布版本已变化，请重试加载生成记录');
  })().finally(() => { generationLogsRequest = null; });
  return generationLogsRequest;
}

function applyProject(project, remote = false, hydrateLogs = false) {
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
  state.generationLogsLoaded = Array.isArray(project?.generationLogs) && (!remote || hydrateLogs || state.generationLogsLoaded);
  replaceGenerationLogs(JSON.parse(JSON.stringify((state.generationLogsLoaded ? project.generationLogs : project?.generationLogAdditions) || [])));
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

async function loadProjectIndex(requestedProjectId) {
  const response = await fetch('/api/projects');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  state.projectIndex = await response.json();
  const desktop = globalThis.window?.zhenhuiDesktop;
  const requested = state.projectIndex.projects?.find((item) => item.id === requestedProjectId);
  // 桌面标签绑定指定画布，即使画布已被删除，也不能显示另一张画布。
  state.projectId = requested || (desktop && requestedProjectId)
    ? requestedProjectId
    : state.projectIndex.activeProjectId || state.projectIndex.projects?.[0]?.id;
  const current = state.projectIndex.projects?.find((item) => item.id === state.projectId);
  const label = document.querySelector('.project-name-display');
  if (label && current) label.textContent = current.name;
  if (current) desktop?.setCanvasTitle(current.name);
}

async function savePromptTemplates(payload) {
  const response = await fetch('/api/prompt-templates', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

// 草稿读写全部委托给 projectDraftStore（纯逻辑、可单测）；这里只负责「何时调用」。
function draftProjectId() {
  return state.projectId || '';
}

function stashPendingProject(serialized) {
  // 注意：这里**不清**「恢复失败次数」。计数衡量的是跨会话的连续恢复失败，
  // 若每次写草稿都清零，「应用失败 → 关闭时又落了新草稿 → 计数归零」会让隔离永远触发不了。
  activeDraft = serialized;
  if (projectDraftStore.writeDraft(localStorage, draftProjectId(), serialized)) return true;
  // 不能静默：配额超限时草稿会写不进去，而页面正在关闭、已无法可靠提示，
  // 因此落一个全局标记，下次启动时告知用户「上次关闭时有改动没能缓存」。
  console.error('[project] 关闭时缓存草稿失败（可能是 localStorage 配额超限）');
  projectDraftStore.markStashFailure(localStorage);
  return false;
}

// 只读取、不删除。删除必须发生在「解析成功 → 应用成功 → 保存成功」之后：
// 此前是「先 removeItem 再返回」，一旦 JSON.parse 或 applyProject 抛错，
// 草稿已经没了，用户自上次成功保存之后的编辑会永久丢失。
function readPendingProject() {
  return projectDraftStore.readDraft(localStorage, draftProjectId());
}

function clearSavedDraft(draft) {
  if (draft && readPendingProject() === draft) {
    projectDraftStore.clearDraft(localStorage, draftProjectId());
    projectDraftStore.clearRestoreAttempts(localStorage, draftProjectId());
    projectDraftStore.clearCorruptDraft(localStorage, draftProjectId());
  }
  if (activeDraft === draft) activeDraft = null;
}

function preserveConflictingProject(serialized) {
  projectRetryAt = Infinity;
  clearProjectRetry();
  setProjectSaveStatus(false);
  const stashed = stashPendingProject(serialized);
  errorHandler.show(`画布版本冲突，已暂停自动保存。${stashed ? '当前改动已保留为本地草稿。' : '草稿缓存失败，请勿关闭页面。'}`, 15000);
}

// 上次关闭时草稿都没写进去，说明那次会话很可能丢过数据——补一次可见提示。
function warnPendingSaveFailure() {
  const at = projectDraftStore.takeStashFailure(localStorage);
  if (at == null) return;
  const when = new Date(at);
  const label = Number.isNaN(when.getTime()) ? '上次关闭时' : `上次关闭时（${when.toLocaleString()}）`;
  errorHandler.show(`${label}有改动未能缓存到本地，可能已丢失；建议检查画布内容是否完整`, 10000);
}

/**
 * 一次草稿恢复失败（解析不了或应用抛错）的记账：跨会话累计，达上限转入隔离键。
 * 隔离后原键被移除，不再每次启动静默重放一次失败。
 */
function registerDraftFailure(summary) {
  const attempts = projectDraftStore.bumpRestoreAttempts(localStorage, draftProjectId());
  if (attempts < projectDraftStore.RESTORE_ATTEMPT_LIMIT) {
    errorHandler.show(`${summary}（第 ${attempts} 次），已保留草稿，下次启动会再试`, 8000);
    return;
  }
  const quarantined = projectDraftStore.quarantineDraft(localStorage, draftProjectId());
  errorHandler.show(quarantined
    ? `${summary}已连续失败 ${attempts} 次，草稿已转入本地隔离副本并停止自动重放，请检查画布内容`
    : `${summary}已连续失败 ${attempts} 次，但隔离副本也写入失败，草稿仍保留在本地`, 10000);
}

// applyProject 可能改到一半才抛错；残缺画布留给用户继续编辑会把残缺状态写回服务器，
// 所以失败后回到上一次已保存的快照（lastSavedProject 此刻仍是服务器那份）。
function restoreSavedSnapshot() {
  const saved = projectDraftStore.parseDraft(lastSavedProject);
  if (!saved.ok) return;
  try {
    applyProject(saved.value);
  } catch (error) {
    console.warn('草稿应用失败后回退到已保存快照也失败：', error);
  }
}

async function recoverPendingDraft() {
  const pending = readPendingProject();
  if (!pending) return;
  const parsed = projectDraftStore.parseDraft(pending);
  if (!parsed.ok) {
    // 解析失败时保留草稿：删了就再也找不回来。
    console.warn('未保存草稿解析失败，草稿已保留：', parsed.reason);
    registerDraftFailure('未保存草稿内容已损坏、无法解析');
    return;
  }
  if (lastSavedProject && sameCanvasSnapshot({ ok: true, serialized: pending }, { ok: true, serialized: lastSavedProject })) {
    clearSavedDraft(pending);
    return;
  }
  const savedRevision = state.projectRevision;
  try {
    applyProject(parsed.value);
  } catch (error) {
    // 应用失败此前只有 console.warn：用户看到的是「已恢复」的画布，实际每次启动都在静默失败。
    console.warn('未保存草稿应用失败（草稿已保留）：', error);
    restoreSavedSnapshot();
    registerDraftFailure('未保存草稿恢复失败');
    return;
  }
  activeDraft = pending;
  if (!projectReady) return;
  if (state.projectRevision !== savedRevision) {
    preserveConflictingProject(pending);
    return;
  }
  if (!await saveProject(true, { preserveOnConflict: true })) {
    console.warn('未保存草稿已恢复到画布，但尚未写回服务器，草稿继续保留以便下次重试');
  }
}

async function fetchProject(projectId, { includeGenerationLogs = state.generationLogsLoaded, signal } = {}) {
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}?includeGenerationLogs=${includeGenerationLogs}`, { cache: 'no-store', signal });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return response.json();
}

async function loadProject({ recoverPending = true, prefetched = null, includeGenerationLogs = false } = {}) {
  let createdInitialNode = false;
  let loaded = false;
  let missingOnDesktop = false;
  try {
    const project = prefetched || await fetchProject(state.projectId, { includeGenerationLogs });
    applyProject(project);
    loaded = true;
    const params = new URLSearchParams(location.search);
    if (params.get('new') === '1' && !params.has('inspiration') && !project.nodes?.length) {
      const canvas = state.app.canvas.getBoundingClientRect();
      const nodeId = state.nodeManager.createNode('image-generation', (canvas.width / 2 - state.position.x) / state.scale - DEFAULT_NODE_WIDTH / 2, (canvas.height / 2 - state.position.y) / state.scale - 100);
      state.nodeManager.selectNode(nodeId);
      createdInitialNode = true;
    }
  } catch (error) {
    // 加载失败时**绝不能**把当前画布登记为「已保存基线」：此刻画布是空白或残缺的，
    // 一旦登记，后续任何编辑都会 PUT 覆盖服务端那份完好的项目，而状态点还显示
    // 「已保存」—— 用户完全无从察觉。这里保持 projectReady=false 阻断自动保存
    // （saveProject 顶部据此直接返回），并明确告知用户去刷新，而不是假装一切正常。
    console.warn('项目加载失败，已暂停自动保存以避免覆盖服务器数据：', error);
    projectReady = false;
    setProjectSaveStatus(false);
    missingOnDesktop = Boolean(window.zhenhuiDesktop && error.status === 404);
    if (!projectLoadNoticeShown) {
      projectLoadNoticeShown = true;
      const message = missingOnDesktop
        ? '这张画布已不存在，可以关闭标签或返回首页'
        : '画布加载失败，已暂停自动保存以避免覆盖服务器上的数据；请刷新页面重试';
      errorHandler.show(message, 10000);
    }
  } finally {
    if (loaded) {
      lastSavedProject = JSON.stringify(projectSnapshot());
      lastSavedDataHash = projectDataHash();
      projectReady = true;
      setProjectSaveStatus(true);
      if (createdInitialNode) await saveProject(true);
    }
    if (recoverPending && !missingOnDesktop) {
      await recoverPendingDraft();
      warnPendingSaveFailure();
    }
    unloadedProject = !loaded && !missingOnDesktop && state.projectId ? serializeProject() : null;
  }
}

// 与 projectDraftStore.parseDraft 对偶：序列化失败不抛异常，交由调用方决定怎么续链。
function serializeProject() {
  try {
    return { ok: true, serialized: JSON.stringify(projectSnapshot()) };
  } catch (error) {
    return { ok: false, error };
  }
}

async function saveProject(force = false, options = {}, spinAttempt = 0) {
  if (!projectReady || projectRetryAt === Infinity) return false;
  if (!force && projectSaveBusy) {
    // 在途保存期间的编辑不能静默丢弃：请求返回后成功分支会用「已发送快照」的哈希做比对，
    // 若此处只 return false 而不留下任何痕迹，这次改动就要等到下一次编辑才可能落盘。
    // 标记 dirty，由 finally 在请求结束后补排一次保存。
    projectSaveDirty = true;
    return false;
  }
  if (!force && Date.now() < projectRetryAt) {
    // 处在退避窗口内。此前这里只是静默 return，而唯一的排程入口 scheduleProjectSave
    // 只在编辑事件里被调用 —— 于是「后端短暂不可用 + 用户停止编辑」时，
    // 数据会一直滞留在内存里再也没有重试机会。现在显式重新排程。
    scheduleProjectRetry();
    return false;
  }
  if (projectSaveBusy) {
    // [R-28] 有限次自旋：原实现每 50ms 无上限递归，后端挂起时会无限累积等待。
    // 自旋上限按 PROJECT_SAVE_TIMEOUT 推导，保证等待方不会比在途请求更早放弃
    // （force 路径的调用方会依据返回值判断保存成败）。
    // 注意：非 force 调用在上面已提前返回，所以能走到这里自旋的只有 force 路径。
    if (spinAttempt >= PROJECT_SAVE_SPIN_LIMIT) {
      projectSaveDirty = true;
      scheduleProjectRetry();
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    return saveProject(force, options, spinAttempt + 1);
  }
  // 序列化必须显式接住：它发生在 fetch 之前，抛错会让本函数返回 rejected promise，
  // 而从排程器/防抖定时器里调用时没人接这个拒绝 —— 重试链会在这里静默断掉。
  let savedProject;
  let snapshot;
  let deletionCount;
  const deletion = options.deletion;
  if (deletion) {
    try {
      if (deletion.unused && canvasHistoryBatchDepth) return false;
      savedProject = projectSnapshot();
      const logCount = savedProject.generationLogs.length;
      savedProject.generationLogs = [...savedProject.generationLogs];
      if (deletion.unused) {
        // 当前快照和撤销/重做里的图片都可能重新出现在画布中。
        deletion.cleanup = planGenerationLogCleanup(savedProject, location.origin, [canvasHistoryCurrent, ...canvasUndoStack, ...canvasRedoStack]);
        deletionCount = deletion.cleanup.count;
        if (!deletionCount) return true;
        applyGenerationLogCleanup(savedProject.generationLogs, deletion.cleanup.changes);
      } else {
        removeGenerationRecords(savedProject, deletion);
        deletionCount = logCount - savedProject.generationLogs.length;
      }
      snapshot = { ok: true, serialized: JSON.stringify(savedProject) };
    } catch (error) {
      snapshot = { ok: false, error };
    }
  } else {
    snapshot = serializeProject();
  }
  if (!snapshot.ok) {
    setProjectSaveStatus(false);
    projectSaveFailures += 1;
    console.error('画布数据序列化失败，本次未发起保存：', snapshot.error);
    if (!projectSaveNoticeShown) {
      projectSaveNoticeShown = true;
      errorHandler.show('画布数据无法序列化，本次未保存；正在重试，请尝试撤销最近的改动', 8000);
    }
    scheduleProjectRetry();
    return false;
  }
  const serialized = snapshot.serialized;
  const draftAtSend = activeDraft;
  if (!force && serialized === lastSavedProject) {
    setProjectSaveStatus(true);
    return true;
  }
  setProjectSaveStatus(false);
  projectSaveBusy = true;
  // [R-18] 与 serialized 同一时刻、同一内存状态下取哈希，作为「本次真正发出去的内容」的指纹。
  // 必须在 await 之前取：此前是在响应之后重算 projectDataHash()，取到的是**响应时刻内存**
  // 的哈希（可能已含在途期间的编辑），却被记成已落盘 —— 于是那些编辑会被判成「无变化」
  // 而永不落盘，UI 还显示「已保存」。
  const sentHash = savedProject ? projectDataHash(savedProject) : projectDataHash();
  // 记录真实状态码：catch 里需要区分「4xx 请求本身有问题，重试不会自愈」与「5xx/网络错误」
  let saveStatus = 0;
  // [R-28] 超时保护：后端挂起时 fetch 永不 settle，projectSaveBusy 会永久为 true，
  // 于是等待在途请求的调用方都在自旋里空转（非 force 调用会直接返回 false）。
  // 超时主动 abort，把「永不返回」变成一次可重试的失败；计时器在 finally 才清，
  // 因此覆盖 fetch 与后续读 body。注意超时 != 未写入：服务端可能已收下并落盘，
  // 提示文案因此避免「数据未写入磁盘」这类绝对表述。
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PROJECT_SAVE_TIMEOUT);
  try {
    deletion?.onProgress?.(deletionCount);
    let responsePayload;
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(state.projectId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID },
        body: savedProject ? JSON.stringify({ ...savedProject, deleteAssets: [...(deletion.cleanup?.urls || deletion.urls)] }) : serialized,
        keepalive: !savedProject && force && new Blob([serialized]).size <= 60 * 1024,
        signal: controller.signal,
      });
      saveStatus = response.status;
      if (response.ok) responsePayload = await response.json();
      else if (saveStatus >= 500) throw new Error(`HTTP ${saveStatus}`);
    } catch (error) {
      if (!deletion) throw error;
      deletion.onProgress?.(deletionCount, true);
      try {
        const stored = await fetchProject(state.projectId, { includeGenerationLogs: true, signal: AbortSignal.timeout(PROJECT_CLEANUP_VERIFY_TIMEOUT) });
        if (stored.revision > savedProject.revision && projectDataHash(stored) === sentHash) {
          responsePayload = { revision: stored.revision };
        }
      } catch (verifyError) {
        console.warn('无法核对生成日志清理结果：', verifyError);
      }
      if (!responsePayload) {
        deletion.unconfirmed = true;
        throw error;
      }
    }
    if (saveStatus === 404) {
      // 终态：项目已不在服务器上，重试没有意义。不再走下面的通用提示，
      // 否则会补一条「将自动重试」，与这里的判定互相矛盾。
      projectRetryAt = Infinity;
      clearProjectRetry();
      setProjectSaveStatus(false);
      // 不删草稿：服务端项目已不存在时，本地草稿很可能是唯一副本。
      errorHandler.show('画布在服务器上已不存在，本地改动无法保存且不会重试；草稿已保留在本地，未删除', 10000);
      console.warn('项目保存遇到 404：服务端项目不存在，已进入终态');
      return false;
    }
    if (saveStatus === 409) {
      const unconfirmedAgent = state.agentSessions?.some((session) => session.messages?.some(
        (message) => message.executingOperation || message.pendingSync?.length,
      ));
      const keepLocalCleanup = deletion?.unused && !canApplySyncedProject();
      if (options.preserveOnConflict || desktopCloseChecks || window.zhenhuiDesktop || unconfirmedAgent || keepLocalCleanup) {
        preserveConflictingProject(serializeProject().serialized || serialized);
      } else {
        await loadProject({ recoverPending: false, includeGenerationLogs: state.generationLogsLoaded });
      }
      return false;
    }
    if (!responsePayload) throw new Error(`HTTP ${saveStatus}`);
    const revision = Number(responsePayload.revision) || state.projectRevision;
    if (deletion?.cleanup) deletion.cleanup.assetCleanup = responsePayload.assetCleanup;
    if (revision < state.projectRevision) return true;
    state.projectRevision = revision;
    if (savedProject) {
      if (deletion.cleanup) {
        applyGenerationLogCleanup(state.generationLogs, deletion.cleanup.changes);
      } else {
        removeGenerationRecords({ generationLogs: state.generationLogs, nodes: state.nodeManager?.nodes?.values() || [] }, deletion, true);
      }
      state.generationLog?.render?.();
    }
    lastSavedProject = serialized;
    lastSavedDataHash = sentHash;
    clearSavedDraft(draftAtSend);
    projectRetryAt = 0;
    projectSaveFailures = 0;
    projectSaveNoticeShown = false;
    clearProjectRetry();
    // 在途期间若又发生变更（SSE 同步应用、生成结果回填、导入/撤销恢复等不经过编辑事件的
    // 路径），当前哈希会与已发送快照的哈希不同 —— 立刻再排一次保存，而不是谎报「已保存」。
    if (projectDataHash() !== lastSavedDataHash) scheduleProjectSave();
    else setProjectSaveStatus(true);
    return true;
  } catch (error) {
    setProjectSaveStatus(false);
    projectSaveFailures += 1;
    // 4xx 说明请求本身不合法（如 422 字段校验失败），重试不会自愈，必须立刻提示。
    // 5xx / 网络错误按退避重试，但连续失败到一定次数也必须提示 ——
    // 否则后端长时间不可用时，用户看到的是「已保存」的静默假象。
    const isClientError = saveStatus >= 400 && saveStatus < 500 && saveStatus !== 409;
    if (!projectSaveNoticeShown && (isClientError || projectDraftStore.shouldNoticeFailure(projectSaveFailures))) {
      projectSaveNoticeShown = true;
      // [R-28] abort 由上面的超时触发，区别于普通的连接失败。
      // 文案不写「数据未写入磁盘」：超时 abort 时服务端可能已经收下并落盘，绝对表述会误导用户。
      const reason = saveStatus ? `HTTP ${saveStatus}` : (error?.name === 'AbortError' ? '请求超时' : '网络错误');
      errorHandler.show(`画布保存失败（${reason}），本次改动可能未保存成功，将自动重试；请留意右下角保存状态`, 8000);
    }
    console.warn('项目自动保存失败：', error);
    // 关键：失败后必须自己续上重试链。此前只有「退避窗口内的调用」才会排程，
    // 而真正失败的这一次不排程 —— 用户一旦停止编辑就再也没有下一次机会。
    if (projectRetryAt !== Infinity) scheduleProjectRetry();
    return false;
  } finally {
    clearTimeout(timeoutId);
    projectSaveBusy = false;
    // 在途期间累积的改动在此补一次保存。放在 finally 里，成功/失败/404 终态都会走到；
    // 404 时 projectRetryAt 已是 Infinity，scheduleProjectSave 内部会走哈希比对，
    // 即便排程也只会被 saveProject 的终态判断拦下，不会产生无效请求。
    if (projectSaveDirty) {
      projectSaveDirty = false;
      scheduleProjectSave();
    }
  }
}

function clearProjectRetry() {
  projectSaveRetry.reset();
}

// 失败后排程下一次尝试：失败的那一次**自己**必须续链，否则用户一停止编辑就没有下一次机会。
function scheduleProjectRetry() {
  if (projectSaveRetry.schedule()) projectRetryAt = projectSaveRetry.nextAttemptAt;
}

function canApplySyncedProject() {
  return !(window.zhenhuiDesktop && projectSaveBusy) && projectDataHash() === lastSavedDataHash && !state.agentSessions?.some((session) => session.messages?.some(
    (message) => message.executingOperation || message.pendingSync?.length,
  ));
}

function applySyncedProject(project, { hydrateLogs = false } = {}) {
  if (projectRetryAt === Infinity || (Number(project?.revision) || 0) <= state.projectRevision || !canApplySyncedProject()) return;

  // 在替换节点前检测生成完成，保留跨窗口的成功音效。
  const oldNodes = state.nodeManager?.nodes;
  const hasNewSuccess = oldNodes && project.nodes?.some((node) =>
    node.data?.status === 'success' && oldNodes.get(node.id)?.data?.status === 'generating');
  applyProject(project, true, hydrateLogs);
  resetCanvasHistory();
  if (new URLSearchParams(location.search).get('new') === '1' && project.nodes?.length === 1) state.nodeManager.selectNode(project.nodes[0].id);
  const snapshot = projectSnapshot();
  // 实时同步保留当前视图。已保存的视图也要保留，关标签时才能发现这次缩放或平移尚未写入。
  if (window.zhenhuiDesktop && lastSavedProject) snapshot.viewport = JSON.parse(lastSavedProject).viewport;
  lastSavedProject = JSON.stringify(snapshot);
  lastSavedDataHash = projectDataHash(snapshot);
  setProjectSaveStatus(true);
  if (hasNewSuccess) playSuccessSound();
}

function handleSyncedProjectMessage(event) {
  try {
    applySyncedProject(JSON.parse(event.data));
  } catch (error) {
    console.warn('项目实时同步应用失败：', error);
  }
}

function connectProjectSync() {
  if (!projectSyncStream) {
    projectSyncStream = createSseReconnect({
      label: '画布实时同步',
      url: () => `/api/project/stream?clientId=${encodeURIComponent(CLIENT_ID)}&projectId=${encodeURIComponent(state.projectId || '')}${projectReady ? `&sinceRevision=${state.projectRevision}` : ''}`,
      onMessage: handleSyncedProjectMessage,
      onStatus: ({ state: status, message, notice }) => {
        // 后端的心跳是 SSE 注释行（`: ping`），注释不触发任何回调，
        // 所以「稳定这么久才算恢复」不会被心跳误判成断线。
        if (status === 'online') return;
        console.warn(message);
        if (notice) {
          describeSseFailure('project', '画布实时同步已断开，正在自动重试…')
            .then((text) => errorHandler.show(text, 6000));
        }
      },
    });
  }
  return projectSyncStream.connect();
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

function sameCanvasSnapshot(current, saved) {
  if (!current?.ok || !saved?.ok) return false;
  const project = JSON.parse(current.serialized);
  const baseline = JSON.parse(saved.serialized);
  return current.serialized === JSON.stringify({ ...baseline, revision: project.revision, theme: project.theme });
}

function matchesSavedCanvas(snapshot) {
  return !projectSaveBusy && Boolean(lastSavedProject)
    && sameCanvasSnapshot(snapshot, { ok: true, serialized: lastSavedProject });
}

async function prepareDesktopClose() {
  desktopCloseChecks++;
  try {
    const queuedImports = pendingInspiration;
    let timeout;
    // 导入请求挂起时依然保存画布，宿主会提示还有未完成的导入。
    const importsFinished = await Promise.race([
      queuedImports.then(() => true, () => false),
      new Promise((resolve) => { timeout = setTimeout(resolve, 5000, false); }),
    ]);
    clearTimeout(timeout);
    const savedStatus = () => importsFinished && pendingInspiration === queuedImports && !inspirationImports.size ? 'saved' : 'unknown';
    const before = serializeProject();
    if (!projectReady) {
      if (!unloadedProject || sameCanvasSnapshot(before, unloadedProject)) return savedStatus();
      return before.ok && stashPendingProject(before.serialized) ? 'draft' : 'unknown';
    }
    if (matchesSavedCanvas(before)) return savedStatus();
    clearTimeout(projectSaveTimer);
    try {
      await saveProject(true, { preserveOnConflict: true });
    } catch (error) {
      console.warn('退出前保存画布失败：', error);
    }
    const snapshot = serializeProject();
    if (!snapshot.ok) return 'unknown';
    if (matchesSavedCanvas(snapshot)) return savedStatus();
    return stashPendingProject(snapshot.serialized) ? 'draft' : 'unknown';
  } finally {
    desktopCloseChecks--;
  }
}

function startProjectAutosave() {
  clearTimeout(projectSaveTimer);
  window.prepareDesktopClose = prepareDesktopClose;
  if (window.zhenhuiDesktop) {
    window.addEventListener('beforeunload', (event) => {
      const snapshot = serializeProject();
      const saved = projectReady ? matchesSavedCanvas(snapshot)
        : !unloadedProject || sameCanvasSnapshot(snapshot, unloadedProject);
      if (saved && !inspirationImports.size) return;
      // Electron 离开页面前再检查一次，防止保存后又有新的改动。
      if (snapshot.ok && !saved) stashPendingProject(snapshot.serialized);
      errorHandler.show('画布有新的改动或导入，请稍后重试。', 8000);
      event.preventDefault();
      event.returnValue = false;
    });
  }
  window.addEventListener('pagehide', () => {
    const desktop = window.zhenhuiDesktop;
    const snapshot = serializeProject();
    if (desktop && !projectReady && (!unloadedProject || sameCanvasSnapshot(snapshot, unloadedProject))) return;
    if (matchesSavedCanvas(snapshot)) return;
    if (!snapshot.ok) {
      // 关闭时已经无法可靠提示用户；序列化失败意味着这次既落不了草稿也发不出 PUT，
      // 记日志，下一次进入项目时由退避链继续处理。
      console.error('[project] 关闭时序列化画布失败：', snapshot.error);
      return;
    }
    stashPendingProject(snapshot.serialized);
    if (!desktop) saveProject(true);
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

function removeGenerationRecords(project, { ids, image, urls }, live = false) {
  const logs = project.generationLogs;
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const log = logs[index];
    if (ids?.has(String(log.id))) {
      logs.splice(index, 1);
    } else if (image && (!image.logId || String(log.id) === String(image.logId))) {
      const field = generationLogOutputField(log);
      const outputs = log[field] || [];
      const outputId = image.logOutputId || image.sourceResultId;
      const remaining = outputs.filter((output) => !(outputId ? String(output?.id) === String(outputId) : output?.url === image.url));
      if (remaining.length === outputs.length) continue;
      if (remaining.length) logs[index] = { ...log, [field]: remaining };
      else logs.splice(index, 1);
    }
  }

  if (!urls.size) return;
  const manager = state.nodeManager;
  for (const node of project.nodes) {
    if (node.type === 'preview') {
      const images = node.data.images || [];
      let changed = false;
      for (let index = images.length - 1; index >= 0; index -= 1) {
        if (!urls.has(images[index]?.url)) continue;
        manager.removePreviewImage(node, index, { refresh: false });
        changed = true;
      }
      if (live && changed) manager.refreshNode(node);
    } else if (node.type === 'image-generation') {
      const data = node.data;
      const results = data.results || [];
      const hadImage = urls.has(data.image);
      const references = data.localReferences || [];
      const remaining = references.filter((reference) => !urls.has(reference));
      if (remaining.length !== references.length) data.localReferences = remaining;
      if (hadImage) {
        data.image = null;
        data.idleImageRatio = null;
        data.idleImageWidth = null;
        data.idleImageHeight = null;
        if (!results.length) {
          node.w = node.minW || 300;
          node.h = node.minH || 300;
        }
      }
      let removedResult = false;
      for (let index = results.length - 1; index >= 0; index -= 1) {
        if (!urls.has(results[index]?.url)) continue;
        manager.removeGenerationResult(node, index, { refresh: false });
        removedResult = true;
      }
      if (live && (removedResult || hadImage || remaining.length !== references.length)) {
        if (removedResult && !data.results.length) manager.generationController?.clearGenerationTimer(node.id);
        manager.refreshGenerationNode(node);
      }
    }
  }
}

async function persistGenerationDeletion(deletion) {
  if (state.deletingGenerationRecords || (deletion.unused && canvasHistoryBatchDepth)) return false;
  state.deletingGenerationRecords = true;
  state.cleaningUnusedGenerationLogs = Boolean(deletion.unused);
  try {
    await loadProjectGenerationLogs();
    const saved = await saveProject(true, { deletion });
    if (!saved && !deletion.unused && !deletion.onProgress) {
      errorHandler.show(deletion.unconfirmed ? '删除结果待确认，请刷新生成日志查看。' : '生成记录删除未完成，请稍后重试');
    }
    return saved;
  } catch (error) {
    console.warn('生成记录删除失败：', error);
    if (!deletion.unused) errorHandler.show('生成记录删除未完成，请稍后重试');
    return false;
  } finally {
    state.deletingGenerationRecords = false;
    state.cleaningUnusedGenerationLogs = false;
  }
}

async function deleteUnusedGenerationLogs(onProgress) {
  const deletion = { unused: true, onProgress };
  if (await persistGenerationDeletion(deletion)) {
    return { count: deletion.cleanup.count, assetCleanup: deletion.cleanup.assetCleanup };
  }
  return deletion.unconfirmed ? 'unconfirmed' : null;
}

function deleteImageEverywhere(image) {
  if (!image?.url) return false;
  return persistGenerationDeletion({ image, urls: new Set([image.url]) });
}

async function deleteLogsEverywhere(logs, onProgress) {
  const ids = new Set(logs.map((log) => String(log.id)));
  const urls = new Set(logs.flatMap((log) => [...(log.outputs || []), ...(log.images || [])]
    .map((output) => output?.url).filter((url) => typeof url === 'string' && url)));
  const deletion = { ids, urls, onProgress };
  const saved = await persistGenerationDeletion(deletion);
  return deletion.unconfirmed ? 'unconfirmed' : saved;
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

async function importInspiration(url) {
  const id = url.searchParams.get('inspiration');
  if (!id || !projectReady || url.searchParams.get('projectId') !== state.projectId) return;
  const importKey = url.searchParams.get('inspirationImport');
  const finish = () => {
    inspirationImports.delete(importKey);
    rememberInspirationImport(url, false);
    updateInspirationUrl();
  };
  try {
    const manager = state.nodeManager;
    const projectId = state.projectId;
    const alreadyImported = () => {
      if (!projectReady || state.projectId !== projectId || state.nodeManager !== manager) {
        throw new Error('画布已切换，请返回灵感页重新发送');
      }
      return [...manager.nodes.values()].some((node) => node.data?.inspirationImport === importKey);
    };
    const finishExistingImport = async () => {
      if (!await saveProject()) throw new Error('尚未确认保存，请刷新页面重试');
      finish();
    };
    // A timed-out save, restored draft, or another tab may already have applied this send.
    if (alreadyImported()) return await finishExistingImport();
    const path = encodeURIComponent(id);
    const index = Number(url.searchParams.get('inspirationImage'));
    const imageIndex = Number.isSafeInteger(index) && index > 0 ? index : 0;
    const version = url.searchParams.get('inspirationVersion');
    const media = new URLSearchParams();
    if (version) media.set('v', version);
    const versionQuery = media.size ? `?${media}` : '';
    if (imageIndex) media.set('image', imageIndex);
    const options = { cache: 'no-cache' };
    const [imageResponse, promptResponse] = await Promise.all([
      fetch(`/api/inspiration/preview/${path}${media.size ? `?${media}` : ''}`, options).then((response) =>
        response.status === 404 && !imageIndex ? fetch(`/api/inspiration/thumbnail/${path}${versionQuery}`, options) : response),
      fetch(`/api/inspiration/prompt/${path}${versionQuery}`, options),
    ]);
    if (imageResponse.status === 409 || promptResponse.status === 409) throw staleInspiration();
    if (!imageResponse.ok) throw new Error('图片不可用');
    if (!promptResponse.ok && promptResponse.status !== 404) throw new Error('提示词暂时无法加载');
    const detail = promptResponse.ok ? await promptResponse.json() : {};
    const prompt = String(detail.prompt || '').trim();
    const referenceCount = Number.isInteger(detail.referenceCount) && detail.referenceCount >= 0 && detail.referenceCount <= 32
      ? detail.referenceCount : 0;
    let totalBytes = 0;
    async function prepareImage(response, name) {
      if (response.status === 409) throw staleInspiration();
      if (!response.ok) throw new Error(`${name}暂时无法加载`);
      const blob = await response.blob();
      totalBytes += blob.size;
      if (totalBytes > 64 * 1024 * 1024) throw new Error('案例图片总大小超过 64 MB');
      const file = new File([blob], `${name}.${blob.type.split('/')[1] || 'webp'}`, { type: blob.type });
      const image = await manager.prepareGenerationImageFile(file, false);
      if (!image?.width || !image.height) throw new Error(`${name}的图片格式无法使用`);
      return { image, file, size: manager.getIdleGenerationSize(image.width, image.height) };
    }
    const result = await prepareImage(imageResponse, '灵感成品图');
    const references = [];
    for (let start = 0; start < referenceCount; start += 3) {
      const batch = await Promise.all(Array.from({ length: Math.min(3, referenceCount - start) }, async (_, offset) => {
        const index = start + offset;
        const params = new URLSearchParams(versionQuery);
        params.set('image', index);
        if (detail.referenceVersion) params.set('ref', detail.referenceVersion);
        const response = await fetch(`/api/inspiration/reference/${path}?${params}`, options);
        return prepareImage(response, `灵感参考图-${index + 1}`);
      }));
      references.push(...batch);
    }
    if (alreadyImported()) return await finishExistingImport();
    // Validate every incoming image before writing any assets to the canvas project.
    for (const { image, file } of [result, ...references]) {
      image.url = await persistAsset(file, 'input', image.name) || image.url;
      if (alreadyImported()) return await finishExistingImport();
    }
    const inputHeights = [...(prompt ? [NODE_H] : []), ...references.map(({ size }) => size.height)];
    const inputWidth = Math.max(prompt ? DEFAULT_NODE_WIDTH : 0, ...references.map(({ size }) => size.width));
    const targetOffset = inputWidth + IMPORTED_NODE_GAP * 2;
    const canvas = state.app.canvas.getBoundingClientRect();
    const width = Math.max(result.size.width, inputHeights.length ? targetOffset + DEFAULT_NODE_WIDTH : 0);
    const height = result.size.height + (inputHeights.length
      ? IMPORTED_NODE_GAP + Math.max(NODE_H, inputHeights.reduce((sum, h) => sum + h + IMPORTED_NODE_GAP, -IMPORTED_NODE_GAP)) : 0);
    const x = (canvas.width / 2 - state.position.x) / state.scale - width / 2;
    let y = (canvas.height / 2 - state.position.y) / state.scale - height / 2;
    const existingNodes = [...manager.nodes.values()];
    for (;;) {
      const overlap = existingNodes.find((node) => node.x < x + width && node.x + node.w > x
        && node.y < y + height && node.y + node.h > y);
      if (!overlap) break;
      y = overlap.y + overlap.h + IMPORTED_NODE_GAP;
    }

    beginCanvasHistoryBatch();
    try {
      if (inputHeights.length) {
        let inputY = y + result.size.height + IMPORTED_NODE_GAP;
        const targetId = manager.createNode('image-generation', x + targetOffset, inputY, { select: false });
        if (prompt) {
          const textId = manager.createNode('text', x, inputY, { select: false });
          manager.setNodeText(textId, prompt);
          state.connectionManager.createConnection(textId, targetId, false);
          inputY += NODE_H + IMPORTED_NODE_GAP;
        }
        for (const { image, size } of references) {
          const refId = manager.createNode('image-generation', x, inputY, { select: false });
          manager.setGenerationNodeImage(refId, image);
          state.connectionManager.createConnection(refId, targetId, false);
          inputY += size.height + IMPORTED_NODE_GAP;
        }
      }
      const imageId = createSingleNodeAt('image-generation', x, y);
      manager.setGenerationNodeImage(imageId, result.image);
      manager.nodes.get(imageId).data.inspirationImport = importKey;
      const focusHeight = height * state.scale > canvas.height ? result.size.height : height;
      state.position.y = canvas.height / 2 - (y + focusHeight / 2) * state.scale;
      updateTransform();
    } finally {
      endCanvasHistoryBatch();
    }
    if (!await saveProject(true)) throw new Error('未确认导入已保存（画布可能已在其他窗口更新），请刷新页面重试');
    finish();
  } catch (error) {
    if (error.status === 409) finish();
    errorHandler.show(`灵感导入失败：${error.message}`, 6000);
  }
}

const inspirationParams = ['inspiration', 'inspirationImage', 'inspirationVersion', 'inspirationImport'];

function staleInspiration() {
  return Object.assign(new Error('案例已更新，请返回灵感页重新发送'), { status: 409 });
}

function inspirationStoragePrefix() {
  return `${STORAGE_KEYS.inspirationImportPrefix}${state.projectId}:`;
}

function rememberInspirationImport(url, pending) {
  const key = inspirationStoragePrefix() + url.searchParams.get('inspirationImport');
  try {
    if (pending) localStorage.setItem(key, url.search);
    else localStorage.removeItem(key);
  } catch {
    if (pending) errorHandler.show('待导入的灵感无法保存到本地，请勿关闭画布，或稍后重新发送。', 8000);
  }
}

function restoreInspirationImports() {
  const searches = [];
  try {
    const prefix = inspirationStoragePrefix();
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) searches.push(localStorage.getItem(key));
    }
  } catch { /* The current URL can still hold pending imports. */ }
  return searches;
}

function updateInspirationUrl() {
  const url = new URL(location.href);
  for (const name of [...inspirationParams, 'pendingInspiration']) url.searchParams.delete(name);
  const pending = [...inspirationImports.values()];
  if (pending.length) {
    for (const name of inspirationParams) {
      if (pending[0].searchParams.has(name)) url.searchParams.set(name, pending[0].searchParams.get(name));
    }
    for (const target of pending.slice(1)) url.searchParams.append('pendingInspiration', target.searchParams.toString());
  }
  window.history.replaceState(window.history.state, '', url.href);
}

function queueInspirationImport(target) {
  const current = new URL(location.href);
  const targets = target ? [target] : [current, ...[
    ...current.searchParams.getAll('pendingInspiration'), ...restoreInspirationImports(),
  ].filter(Boolean).map((params) => {
    const url = new URL(location.pathname, location.origin);
    url.search = params;
    return url;
  })];
  for (const url of targets) {
    if (!url.searchParams.has('inspiration')) continue;
    if (url.searchParams.get('projectId') !== state.projectId) {
      errorHandler.show('原画布已不存在或不可用，请返回灵感页重新选择画布。', 8000);
      continue;
    }
    const key = url.searchParams.get('inspirationImport') || crypto.randomUUID();
    if (inspirationImports.has(key)) continue;
    const request = new URL(location.pathname, location.origin);
    request.searchParams.set('projectId', url.searchParams.get('projectId'));
    for (const name of inspirationParams) {
      if (url.searchParams.has(name)) request.searchParams.set(name, url.searchParams.get(name));
    }
    request.searchParams.set('inspirationImport', key);
    inspirationImports.set(key, request);
    rememberInspirationImport(request, true);
  }
  updateInspirationUrl();
  if (!projectReady) return;
  for (const [key, request] of inspirationImports) {
    if (scheduledInspiration.has(key)) continue;
    scheduledInspiration.add(key);
    pendingInspiration = pendingInspiration.then(() => importInspiration(request)).catch((error) => {
      errorHandler.show(`灵感导入失败：${error.message}`, 6000);
    }).finally(() => scheduledInspiration.delete(key));
  }
}

function openHistoryAsset(asset) {
  // 历史页提供归属明确的原图地址，无需加载画布的全部生成记录。
  const image = { id: asset, url: asset };
  void state.imageLightbox.open({ imageId: image.id, images: [image], allowedActions: ['img2img'] });
}

function handleDesktopCanvasTarget(href) {
  let target;
  try { target = new URL(href); } catch { return; }
  if (target.origin !== location.origin || target.pathname !== '/canvas.html'
      || target.searchParams.get('projectId') !== state.projectId) return;
  if (target.searchParams.get('inspiration')) queueInspirationImport(target);
  const asset = scopedImageAsset(target.searchParams.get('asset'), 'projects', state.projectId);
  if (asset) {
    if (!projectReady) {
      const current = new URL(location.href);
      current.searchParams.set('asset', asset);
      window.history.replaceState(window.history.state, '', current.href);
      errorHandler.show('画布尚未加载，刷新后可查看这张历史图片。', 8000);
      return;
    }
    state.imageLightbox.close();
    openHistoryAsset(asset);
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
  const storedTheme = localStorage.getItem(STORAGE_KEYS.theme);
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
  document.documentElement.classList.toggle('node-hover-motion-disabled', !enabled || readSetting('reduceMotion'));
}

function updateNodeCardRadius(enabled = readSetting('nodeCardRadius')) {
  document.documentElement.classList.toggle('node-card-radius-disabled', !enabled);
  state.nodeManager?.refreshAllNodeVisuals();
}

// ===== 初始化 PixiJS =====
async function init() {
  // 初始化错误处理器
  errorHandler.init();

  const startupParams = new URLSearchParams(location.search);
  const requestedProjectId = startupParams.get('projectId');
  const requestedAsset = scopedImageAsset(startupParams.get('asset'), 'projects', requestedProjectId);
  const restoreRecent = startupParams.get('restoreRecent') === '1' || startupParams.size === 0;
  const desktop = globalThis.window?.zhenhuiDesktop;
  const settingsRequest = loadGeneralSettings();
  if (!requestedProjectId) {
    await settingsRequest;
    if (!readSetting('loadRecent')) {
      if (desktop) await desktop.showHome('/#/inspiration');
      else location.replace('/#/inspiration');
      return;
    }
  }
  const indexRequest = loadProjectIndex(requestedProjectId).catch((error) => {
    console.warn('项目索引恢复失败：', error);
    state.projectId = requestedProjectId;
  });
  const earlyProject = requestedProjectId ? fetchProject(requestedProjectId).catch(() => null) : null;
  const startupProject = indexRequest.then(() => {
    if (restoreRecent) {
      const recentId = requestedProjectId || state.projectIndex?.activeProjectId;
      if (!recentId || !state.projectIndex?.projects?.some((project) => project.id === recentId)) return null;
    }
    return state.projectId === requestedProjectId && earlyProject
      ? earlyProject : (state.projectId ? fetchProject(state.projectId).catch(() => null) : null);
  });
  if (restoreRecent) {
    if (!(desktop && requestedProjectId) && !await startupProject) {
      if (desktop) await desktop.showHome('/#/projects');
      else location.replace('/#/projects');
      return;
    }
    if (startupParams.has('restoreRecent')) {
      const url = new URL(location.href);
      url.searchParams.delete('restoreRecent');
      history.replaceState(history.state, '', url);
    }
  }
  await settingsRequest;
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
  state.focusSelection = () => {
    resizeCanvas();
    scheduleFrame(focusSelection);
  };
  state.resizeCanvas = resizeCanvas;
  new ResizeObserver(resizeCanvas).observe(container);
  state.persistAsset = persistAsset;
  state.persistImageUrl = persistImageUrl;
  state.saveProject = (force = false) => force ? saveProject(true) : scheduleProjectSave();
  state.scheduleHistoryCapture = scheduleCanvasHistory;
  state.beginHistoryBatch = beginCanvasHistoryBatch;
  state.endHistoryBatch = endCanvasHistoryBatch;
  state.connectionFlowEnabled = readSetting('connectionFlow');
  state.onDeleteImage = deleteImageEverywhere;
  state.nodeManager = new NodeManager(state);
  const generationController = new GenerationController({ nodeManager: state.nodeManager, state });
  state.nodeManager.generationController = generationController;
  state.connectionManager = new ConnectionManager(state);
  state.imageLightbox = createImageLightboxLoader({
    icons: {
      ...svgIcons,
      previewArrowLeft: state.nodeManager.inlineIcon('previewArrowLeft'),
      previewArrowRight: state.nodeManager.inlineIcon('previewArrowRight'),
    },
    onAction: (action, context) => context.image?.logId
      ? state.generationLog?.handleImageAction(action, context)
      : state.nodeManager.handlePreviewImageAction(action, context),
    state,
  }, (error) => {
    console.error('图片预览加载失败', error);
    errorHandler.show('图片预览加载失败，请稍后重试');
  });
  state.generationLog = createGenerationLogLoader({
    logs: state.generationLogs,
    ensureLogs: loadProjectGenerationLogs,
    icons: svgIcons,
    imageLightbox: state.imageLightbox,
    onDeleteImage: deleteImageEverywhere,
    onDeleteLogs: deleteLogsEverywhere,
    onDeleteUnusedLogs: deleteUnusedGenerationLogs,
    onImageAction: (action, context) => state.nodeManager.handlePreviewImageAction(action, context),
    onLoadError: (message) => errorHandler.show(message),
  });
  state.promptTemplateLibrary = createPromptTemplateLibraryLoader({
    icons: svgIcons,
    onLoadError: (message) => errorHandler.show(message),
    onPersistImage: persistTemplateImage,
    onPersistState: savePromptTemplates,
    onApplyPrompt: ({ nodeId, content, mode }) => {
      const node = state.nodeManager.nodes.get(Number(nodeId));
      if (!node) return false;
      if (node.type === 'image-generation') {
        const current = state.nodeManager.getNodePrompt(nodeId);
        return state.nodeManager.setNodePrompt(nodeId, mergePrompt(current, content, mode), { undoable: true });
      } else {
        const current = state.nodeManager.getNodeText(nodeId);
        return state.nodeManager.setNodeText(nodeId, mergePrompt(current, content, mode), { undoable: true });
      }
    },
  });

  state.agentPanel = new AgentPanel(state, svgIcons);
  const onApiSettingsChange = (settings) => {
    state.nodeManager?.updateApiSettings(settings);
    state.agentPanel?.updateApiSettings(settings);
  };
  const onGeneralSettingChange = (name, enabled) => {
    if (name === 'showGenerationTime') state.nodeManager?.refreshAllNodeVisuals();
    window.dispatchEvent(new CustomEvent('general-setting-changed', { detail: { name, value: enabled } }));
    if (name === 'nodeHoverMotion' || name === 'reduceMotion') updateNodeHoverMotion();
    if (name === 'reduceMotion') state.connectionManager?.setReducedMotion(enabled);
    if (name === 'nodeCardRadius') updateNodeCardRadius(enabled);
    if (name === 'connectionFlow') state.connectionManager?.setAnimationEnabled(enabled);
  };
  state.settingsPanel = createSettingsPanelLoader({
    icons: svgIcons,
    onApiSettingsChange: (settings) => {
      ++modelSettingsRequestId;
      onApiSettingsChange(settings);
    },
    onChange: onGeneralSettingChange,
    onLoadError: (message) => errorHandler.show(message),
  });
  let modelSettingsRequestId = 0;
  const refreshModelSettings = () => {
    const id = ++modelSettingsRequestId;
    return fetchApiSettings().then((settings) => {
      if (id === modelSettingsRequestId) onApiSettingsChange(apiSettingsSnapshot(settings));
    }).catch((error) => console.warn('API 配置读取失败', error));
  };
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEYS.modelPreferencesChanged) void refreshModelSettings();
  });
  // 新画布的首节点使用已加载的偏好。
  const modelSettingsRequest = refreshModelSettings();

  const prefetched = await startupProject;
  if (startupParams.get('new') === '1' && !startupParams.has('inspiration') && !prefetched?.nodes?.length) await modelSettingsRequest;
  await loadProject({ prefetched });
  resetCanvasHistory();
  startProjectAutosave();
  if (!desktop || projectReady) connectProjectSync();
  // 设置保存/同步失败时给出可见提示：此前这类失败只进 console，
  // 用户会以为设置已保存，重启后又被后端值覆盖。
  // 界面一致性由 SettingsPanel 自己订阅 settingsStore 的回滚事件处理（两个宿主都覆盖），
  // 这里只负责「告诉用户」，不再越权整块重渲染面板。
  setSettingsErrorHandler((message) => errorHandler.show(message, 6000));
  connectGeneralSettingsSync((settings) => {
    Object.entries(settings || {}).forEach(([name, value]) => onGeneralSettingChange(name, value));
    state.settingsPanel.refreshGeneral();
  });

  // 绘制网格
  drawGrid();

  // 事件
  bindEvents();

  // 初始变换
  updateInteractionMode();
  updateTransform();
  if (requestedAsset && projectReady && state.projectId === requestedProjectId) openHistoryAsset(requestedAsset);
  if (state.projectId) queueInspirationImport();
  if (desktop) {
    desktop.onCanvasTarget(handleDesktopCanvasTarget);
    desktop.onCanvasRename?.(() => {
      if (!state.projectId) return;
      if (document.body.classList.contains('canvas-ui-collapsed')) toggleCanvasUi();
      startEditProjectName();
    });
    function syncCanvasTheme() {
      const previous = getCurrentThemeKey();
      applyStoredTheme();
      if (previous !== getCurrentThemeKey()) refreshCanvasTheme();
    }
    window.addEventListener('storage', (event) => {
      if (event.key === STORAGE_KEYS.theme || event.key === null) syncCanvasTheme();
    });
    syncCanvasTheme();
  }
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
    state.canvasBgLight = localStorage.getItem(STORAGE_KEYS.canvasBgLight) || null;
    state.canvasBgDark = localStorage.getItem(STORAGE_KEYS.canvasBgDark) || null;
    const recentLight = localStorage.getItem(STORAGE_KEYS.canvasBgRecentLight);
    const recentDark = localStorage.getItem(STORAGE_KEYS.canvasBgRecentDark);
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
    localStorage.setItem(STORAGE_KEYS.canvasBgRecentDark, JSON.stringify(colors));
  } else {
    state.recentColorsLight = colors;
    localStorage.setItem(STORAGE_KEYS.canvasBgRecentLight, JSON.stringify(colors));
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
    localStorage.setItem(STORAGE_KEYS.canvasBgDark, normalized);
  } else {
    state.canvasBgLight = normalized;
    localStorage.setItem(STORAGE_KEYS.canvasBgLight, normalized);
  }

  if (!skipRecent) addToRecentColors(normalized);
  applyThemeToCanvas();
  updateColorPanel();
}

function resetCanvasBgColor() {
  const theme = getCurrentThemeKey();
  if (theme === 'dark') {
    state.canvasBgDark = null;
    localStorage.removeItem(STORAGE_KEYS.canvasBgDark);
  } else {
    state.canvasBgLight = null;
    localStorage.removeItem(STORAGE_KEYS.canvasBgLight);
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
  // [7.6] 2D 取色区的无障碍值：role="slider" 需要 aria-valuenow，
  // 而二维信息（饱和度 + 明度）用 aria-valuetext 一并播报给读屏。
  preview.setAttribute('aria-valuenow', String(Math.round(hsv.v * 100)));
  preview.setAttribute('aria-valuetext', `饱和度 ${Math.round(hsv.s * 100)}%，明度 ${Math.round(hsv.v * 100)}%`);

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
  button.title = button.ariaLabel = isDark ? '亮色模式' : '暗色模式';
}

function refreshCanvasTheme() {
  updateThemeButton();
  state.nodeManager?.refreshTheme();
  state.connectionManager?.redraw();
  applyThemeToCanvas();
  updateColorPanel();
  // The new snapshot needs the repainted grid and connections in this frame.
  state.app.render();
}

function toggleTheme(event) {
  return switchThemeWithReveal(event.currentTarget, (next) => {
    if (next === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    localStorage.setItem(STORAGE_KEYS.theme, next);
    refreshCanvasTheme();
  }).catch((error) => console.error('主题切换失败', error));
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
  focusNodes = focusNodes.filter((node) => !state.nodeManager?.isCanvasHidden?.(node.id));
  if (focusNodes.length === 0 && nodeMap && nodeMap.size > 0) {
    focusNodes = Array.from(nodeMap.values()).filter((node) => !state.nodeManager?.isCanvasHidden?.(node.id));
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
  let anyNode = false;
  for (const [id, node] of nodeMap.entries()) {
    if (state.nodeManager?.isCanvasHidden?.(id)) continue;
    anyNode = true;
    const r = getNodeRect(node);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  if (!anyNode) {
    const r = getCurrentViewRect();
    return { x: r.x - 500, y: r.y - 500, w: r.w + 1000, h: r.h + 1000 };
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
// [R-24] 上一次渲染是否处于聚合模式，用于阈值滞回（避免 300 上下抖动导致全量重建）。
let minimapClusterMode = false;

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
    // [R-24] 节点数超过阈值时按网格聚合：key 从「节点 id」换成「格坐标」，
    // 同格节点合并成一个矩形 DOM，DOM 数量上限即网格数量（约 20×14），
    // 与节点总数解耦。未超阈值时每格本来就只有一个节点，行为与原来完全一致。
    const cluster = nodeMap.size > MINIMAP_CLUSTER_THRESHOLD
      || (minimapClusterMode && nodeMap.size > MINIMAP_CLUSTER_EXIT_THRESHOLD);
    minimapClusterMode = cluster;
    const cellSize = Math.max(4, Math.round(mapW / MINIMAP_CLUSTER_DIVISIONS));
    const cells = new Map();
    nodeMap.forEach((node, id) => {
      if (state.nodeManager?.isCanvasHidden?.(id)) return;
      const r = getNodeRect(node);
      const left   = ox + (r.x - bounds.x) * scale;
      const top    = oy + (r.y - bounds.y) * scale;
      const width  = Math.max(3, r.w * scale);
      const height = Math.max(3, r.h * scale);
      const isSelected = state.selectedNodeIds?.has?.(id) || state.selectedNodeId === id;
      const key = cluster
        ? `${Math.floor(left / cellSize)},${Math.floor(top / cellSize)}`
        : id;
      const cell = cells.get(key);
      if (!cell) {
        cells.set(key, {
          key, cluster, count: 1, selectedCount: isSelected ? 1 : 0,
          left, top, right: left + width, bottom: top + height,
        });
        return;
      }
      cell.left = Math.min(cell.left, left);
      cell.top = Math.min(cell.top, top);
      cell.right = Math.max(cell.right, left + width);
      cell.bottom = Math.max(cell.bottom, top + height);
      cell.count += 1;
      if (isSelected) cell.selectedCount += 1;
    });
    cells.forEach((cell) => {
      // 聚合块裁剪到所属格内：节点只按左上角分桶、矩形却取格内包围盒并集，
      // 大节点会把块拉到相邻格，造成相邻簇互相重叠、可读性下降。
      if (cell.cluster && cell.count > 1) {
        const [col, row] = cell.key.split(',').map(Number);
        cell.right = Math.min(cell.right, (col + 1) * cellSize);
        cell.bottom = Math.min(cell.bottom, (row + 1) * cellSize);
      }
      const width = Math.max(3, cell.right - cell.left);
      const height = Math.max(3, cell.bottom - cell.top);
      // 只有「格内节点全部被选中」才算选中：此前任一节点选中就把整格标成选中，
      // 同格内未选中的节点会被误显示为已选中。部分选中另给一个半选态，
      // 否则部分选中会从「误报已选」变成「完全无提示」。
      const selected = cell.selectedCount > 0 && cell.selectedCount === cell.count;
      const partial = cell.selectedCount > 0 && !selected;
      const hash = `${cell.left.toFixed(1)},${cell.top.toFixed(1)},${width.toFixed(1)},${height.toFixed(1)},${selected},${partial},${cell.count}`;
      const old = minimapNodeCache.get(cell.key);
      if (old?.hash === hash) {
        newCache.set(cell.key, old);
        return;
      }

      let el = old?.el;
      if (!el) {
        el = document.createElement('div');
        el.className = 'minimap-node';
        content.appendChild(el);
      }
      // 聚合态下 key 是格坐标（"12,7"），不能占用 data-node-id ——
      // 全仓的 nodeId 都是数值型节点 id 语义，塞进格坐标会污染按属性做通用查询的代码。
      if (cell.cluster) {
        delete el.dataset.nodeId;
        el.dataset.cellKey = cell.key;
      } else {
        delete el.dataset.cellKey;
        el.dataset.nodeId = cell.key;
      }
      el.className = `minimap-node${selected ? ' selected' : ''}${partial ? ' is-partial' : ''}${cell.count > 1 ? ' is-clustered' : ''}`;
      el.style.left = `${cell.left}px`;
      el.style.top = `${cell.top}px`;
      el.style.width = `${width}px`;
      el.style.height = `${height}px`;
      newCache.set(cell.key, { hash, el });
    });
  } else {
    minimapClusterMode = false;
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
    state.nodeManager?.canvasImages?.schedule();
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

  if (e?.type === 'pointercancel') return true;
  state.connectionManager?.clearSelection();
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
  // 判断框选方向：从右往左（end.wx < start.wx）为 rtl，否则为 ltr
  const direction = end.wx < start.wx ? 'rtl' : 'ltr';
  state.nodeManager.selectNodesInRect(rect, e?.shiftKey ?? false, direction);
  return true;
}

function isCanvasWheelTarget(target, event) {
  if (!target?.closest) return false;
  if (target.closest('#project-controls, #toolbar, #map-controls, #context-menu')) return false;
  const menu = target.closest('.generation-param-menu, .text-node-param-menu');
  if (menu && menu.scrollHeight > menu.clientHeight) return false;
  const promptEditor = target.closest('.generation-prompt-editor, .text-node-prompt-editor');
  if (promptEditor && promptEditor.scrollHeight > promptEditor.clientHeight) return false;
  if (target.closest('.canvas-node.text-editing .canvas-text-editor') && !(event?.ctrlKey || event?.altKey || event?.metaKey)) return false;
  return !!target.closest('.canvas-node, #canvas-container canvas, .connection-disconnect-btn');
}

function isCanvasPointerTarget(target) {
  if (!target?.closest) return false;
  if (target.closest('#project-controls, #toolbar, #map-controls, #context-menu')) return false;
  return !!target.closest('.canvas-node, #canvas-container canvas, .connection-disconnect-btn');
}

function handleCanvasWheel(e) {
  if (!isCanvasWheelTarget(e.target, e)) return;
  if (state.isKnifeCutting) {
    e.preventDefault();
    return;
  }
  e.preventDefault();
  state.nodeManager?.hideInputTextPreview();
  if (!readSetting('wheelZoom') && !e.ctrlKey && !e.altKey) {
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
  if (window.zhenhuiDesktop) {
    try {
      await window.zhenhuiDesktop.showHome();
    } catch (error) {
      errorHandler.show(`无法返回首页：${error.message}`, 6000);
    }
    return;
  }
  state.nodeManager?.deselectAll();
  state.nodeManager?.hideFloatingToolbar();
  if (projectReady) await saveProject(true);
  location.href = '/?home=1';
}

// [R34] showProjectDeleteConfirmation / newProjectName 已删除：仅定义无调用，
// project-home.js 有各自的实现（project-home.js:45）。

async function renameProject(newName) {
  if (!state.projectId || !newName?.trim()) return false;
  const trimmed = newName.trim();
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(state.projectId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: trimmed })
    });
    // [M1] 此前**完全不看响应状态**：服务端 500/404/409 时本地照样把标题改成新名字并
    // 返回 true，界面与服务器长期不一致（刷新即回退），且没有任何提示。
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const label = document.querySelector('.project-name-display');
    if (label) label.textContent = trimmed;
    window.zhenhuiDesktop?.setCanvasTitle(trimmed);
    return true;
  } catch (error) {
    console.error('重命名失败', error);
    errorHandler.show('画布重命名失败，名称未保存，请稍后重试', 6000);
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
  const abortController = new AbortController();
  const finishEdit = async (shouldSave = true) => {
    if (isFinishing) return;
    isFinishing = true;
    abortController.abort();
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
  };
  const outsideClickHandler = (e) => {
    if (!e.target.closest('.project-name-input') && !e.target.closest('.project-name-panel')) {
      e.stopPropagation();
      finishEdit(true);
    }
  };
  document.addEventListener('pointerdown', outsideClickHandler, { capture: true, signal: abortController.signal });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finishEdit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finishEdit(false);
    }
  }, { signal: abortController.signal });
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
    renderJunctionTrail: (trail) => renderKnifeTrail(trail, true),
    clearJunctionTrail: () => {
      state.junctionSvg?.remove();
      state.junctionSvg = null;
    },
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
    const inputMenuTypes = new Set(['image-generation', 'text', 'junction']);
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

// 切割线是否命中连线
function knifeHitsConnection(a, b, connection) {
  const ends = state.nodeManager?.connectionVisualPoints?.(connection.fromNodeId, connection.toNodeId);
  if (!ends) return false;
  const { from, to } = ends;

  const threshold = Math.max(8, KNIFE_HIT_THRESHOLD / state.scale);
  let prev = getCurvePoint(from, to, 0);
  for (let i = 1; i <= KNIFE_BEZIER_SEGMENTS; i++) {
    const cur = getCurvePoint(from, to, i / KNIFE_BEZIER_SEGMENTS);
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

  // [P1-4.2] 直接遍历活节点/活连线对象，去掉每 pointermove 都跑的 serializeNodes /
  // serializeConnections 全量深拷贝（getNodeRect 与 knifeHitsConnection 本就吃活对象）。
  const nodeHits = new Set();
  for (const node of state.nodeManager.nodes.values()) {
    if (state.nodeManager.isCanvasHidden(node.id)) continue;
    if (segmentIntersectsRect(from, to, getNodeRect(node))) nodeHits.add(node.id);
  }

  const toRemove = [];
  for (const conn of state.connectionManager.connections) {
    if (nodeHits.has(conn.fromNodeId) || nodeHits.has(conn.toNodeId)) continue;
    if (knifeHitsConnection(from, to, conn)) toRemove.push(conn);
  }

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
function renderKnifeTrail(trail = state.knifeTrail, junction = false) {
  const key = junction ? 'junctionSvg' : 'knifeSvg';
  if (!state[key]) {
    state[key] = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    state[key].id = junction ? 'junction-trail-svg' : 'knife-trail-svg';
    state[key].style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:9999;';
    document.body.appendChild(state[key]);
  }

  state[key].innerHTML = '';
  if (trail.length < 2) return;

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const screenPts = trail.map((pt) => ({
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
  if (junction) path.classList.add('junction-trail-path');
  state[key].appendChild(path);
}

// 清理切割状态
function cleanupKnifeMode() {
  state.isKnifeCutting = false;
  state.knifeMoved = false;
  state.knifeStart = null;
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
  if (e.button !== 2 || !e.ctrlKey || e.shiftKey) return false;
  const point = getCanvasPointFromEvent(e);
  const clickedNode = state.nodeManager.getNodeAt(point.wx, point.wy, { ignoreExpandedCollections: true });
  if (clickedNode) return false;

  e.preventDefault();
  e.stopPropagation();
  state.connectionManager?.setHoveredConnection(null);
  state.isKnifeCutting = true;
  state.knifeMoved = false;
  state.knifeStart = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
  state.knifeTrail = [{ x: point.wx, y: point.wy }];
  state.knifeChanged = false;
  return true;
}

// 继续切割
function continueKnifeCut(e) {
  if (!state.isKnifeCutting) return;
  if (!e.ctrlKey || !(e.buttons & 2)) {
    endKnifeCut(e);
    return;
  }
  if (!state.knifeMoved) {
    const start = state.knifeStart;
    if (start && Math.hypot((e.clientX ?? 0) - start.x, (e.clientY ?? 0) - start.y) < 3) return;
    state.knifeMoved = true;
    document.body.classList.add('canvas-knife');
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
}).catch((error) => {
  // [M8] 此前这里只有 `console.error`：init 失败（PixiJS 初始化失败、settings 接口 5xx、
  // 画布容器尺寸为 0、主题/图标注入抛错…）时用户看到的是**纯白页面**，连「出错了」都不知道，
  // 只能反复刷新。与后端「失败要可观测、不能静默」是同一条原则，反向推广到前端。
  console.error('画布初始化失败', error);
  const message = '画布初始化失败，请刷新页面重试；若反复出现，请确认后端服务已启动。';
  // 双保险：errorHandler.init() 是 init() 的第一行，正常情况下可用；但它本身或 PixiJS
  // 之前的那几步抛错时它可能没初始化成功 —— 那种情况下再往 DOM 里插一条可见提示，
  // 避免退化成「白屏且无任何说明」这个最糟的形态。
  //
  // ⚠️ 判定不能用「show() 有没有抛异常」：ErrorHandler.show 在 container 尚未创建时
  // 是 `if (!this.container) return;` —— **静默早退，不抛错**。必须直接查 container。
  let notified = false;
  try {
    if (errorHandler.container) {
      errorHandler.show(message, 15000);
      notified = true;
    }
  } catch (notifyError) {
    console.error('错误提示组件不可用', notifyError);
  }
  if (!notified && !document.querySelector('.fatal-init-error')) {
    const banner = document.createElement('div');
    banner.className = 'fatal-init-error';
    banner.setAttribute('role', 'alert');
    banner.textContent = message;
    // 内联样式是刻意的：这是「样式表本身可能没加载成功」时的兜底，不能依赖外部 CSS。
    banner.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;'
      + 'padding:32px;text-align:center;z-index:2147483647;'
      + 'background:var(--Background-Canvas, #F3F5F8);color:var(--Text-Main, #1F2328);'
      + 'font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;';
    document.body.appendChild(banner);
  }
});
