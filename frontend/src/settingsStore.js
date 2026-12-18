// 通用设置存储与页面动画偏好同步
//
// 从 SettingsPanel.js 剥离（R7 / R16 第 3 步）：此前「设置面板 UI 模块」同时充当全局
// 设置 store —— NodeManager.js:8、main.js、project-home.js 都要从 UI 模块导入存储 API，
// 于是 UI 重构会被「谁在用我的单例」绑住（3688 行的 NodeManager 深层依赖一个 UI 模块）。
// 现在：存储归本模块，UI 归 SettingsPanel.js。
//
// 数据流：后端 `/api/settings/general`（GET / PUT / SSE）为唯一事实来源；
// localStorage 仅作本地缓存，并在后端标记未初始化时用于迁移旧值。
//
// 失败语义：写入失败必须让「界面」与「服务器真值」重新一致，并且如实告诉用户做到了
// 哪一步。三件事分开处理：
//   1) 有服务器基线 → 用基线**完整覆盖**内存与 localStorage，告知「已恢复为服务器上的值」；
//   2) 没有基线（启动时 GET 就没成功）→ 先重新 GET 拿真值再对齐；拿不到就说「无法确认」，
//      绝不谎称已恢复；
//   3) 断线重连告警走同一条通知通道，所以没有 toast 的宿主（首页）也能内联看到。
//
import { createSseReconnect } from './sseReconnect.js';
import { describeSseFailure } from './sseDiagnostics.js';
// [R-39] 键名集中到 storageKeys.js，这里只保留「默认值」这一半信息
import { STORAGE_KEYS } from './storageKeys.js';

const SETTINGS = {
  loadRecent: [STORAGE_KEYS.loadRecent, true],
  startupPage: [STORAGE_KEYS.startupPage, 'inspiration', 'string'],
  reduceMotion: [STORAGE_KEYS.reduceMotion, false],
  muteFeedback: [STORAGE_KEYS.muteFeedback, false],
  preserveConnections: [STORAGE_KEYS.copyPreserveConnections, true],
  showGenerationTime: [STORAGE_KEYS.showGenerationTime, true],
  wheelZoom: [STORAGE_KEYS.wheelZoom, true],
  nodeHoverMotion: [STORAGE_KEYS.nodeHoverMotion, false],
  nodeCardRadius: [STORAGE_KEYS.nodeCardRadius, true],
  connectionFlow: [STORAGE_KEYS.connectionFlow, true],
  xDelete: [STORAGE_KEYS.xDelete, false],
  outputToPreview: [STORAGE_KEYS.outputToPreview, false],
};

let syncedGeneralSettings;
// 最后一次被服务器确认（GET/SSE 推来，或 PUT 成功返回）的状态；null = 还没拿到过任何
// 服务器真值。写入失败时以它为准对齐本地，而不是「回滚到调用前」—— 后者会连带撤销期间
// 其他字段的改动，只回滚单个字段又会漏掉合并发送的部分。
let serverConfirmedSettings = null;
let serverRevision = null;
let pendingSettings = {};
let inFlightSettings = null;
const GENERAL_SETTINGS_CLIENT_ID = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now() + Math.random());

const SETTINGS_WRITE_RETRY_DELAY = 1500;
let generalSettingsOnChange = null;
let generalSettingsErrorHandler = null;
const generalSettingsNoticeListeners = new Set();

// 由宿主页面注入提示通道：本模块刻意不依赖 DOM，只负责上报。
// 只有画布页有 toast 通道；首页不注入，靠 subscribeGeneralSettingsNotice 由面板内联显示。
export function setSettingsErrorHandler(handler) {
  generalSettingsErrorHandler = handler;
}

/**
 * 订阅「需要让用户看到、且界面可能需要重渲染」的设置事件。
 * detail: { reason, message }，reason ∈ write-failed | baseline-unknown | storage-unavailable
 *         | stream-reconnecting | stream-online；online 时 message 为空串（用于清除告警）。
 * 与 setSettingsErrorHandler 的分工：那个负责「告诉用户」（宿主可选），这个负责
 * 「修正界面」并兜住没有 toast 的宿主。返回退订函数。
 */
export function subscribeGeneralSettingsNotice(listener) {
  generalSettingsNoticeListeners.add(listener);
  return () => generalSettingsNoticeListeners.delete(listener);
}

function emitGeneralSettingsNotice(detail) {
  generalSettingsNoticeListeners.forEach((listener) => {
    try {
      listener(detail);
    } catch (error) {
      console.error('[settingsStore] 通知订阅者执行失败:', error);
    }
  });
}

// 一条事件的两个受众：用户（toast，若宿主有）与界面（订阅者）。
function notifySettings(reason, message, { level = 'error' } = {}) {
  if (!message) {
    emitGeneralSettingsNotice({ reason, message: '' });
    return;
  }
  if (level === 'warn') console.warn('[settingsStore]', message);
  else console.error('[settingsStore]', message);
  emitGeneralSettingsNotice({ reason, message });
  try {
    generalSettingsErrorHandler?.(message);
  } catch (handlerError) {
    console.error('[settingsStore] 提示回调执行失败:', handlerError);
  }
}

function readStoredValue(key) {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    console.warn('[settingsStore] 读取本地缓存失败：', error);
    return null;
  }
}

function writeStoredValue(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    console.warn('[settingsStore] 写入本地缓存失败：', error);
    return false;
  }
}

const STARTUP_PAGES = new Set(['inspiration', 'chat', 'projects', 'history', 'recentCanvas']);

function normalizeSetting(name, value) {
  const setting = SETTINGS[name];
  if (!setting) return value;
  if (setting[2] === 'string') return STARTUP_PAGES.has(value) ? value : setting[1];
  return Boolean(value);
}

function storedSetting(name, value) {
  return SETTINGS[name][2] === 'string' ? value : value ? '1' : '0';
}

export function prefersReducedMotion() {
  return readSetting('reduceMotion') || Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

function applyGeneralSettings(settings, revision) {
  const version = typeof revision === 'string' && /^\d+$/.test(revision) ? BigInt(revision) : null;
  if (serverRevision === null || (version !== null && version >= serverRevision)) {
    serverRevision = version;
    serverConfirmedSettings = Object.fromEntries(Object.entries(SETTINGS).map(([name, [, fallback]]) =>
      [name, normalizeSetting(name, settings?.[name] ?? fallback)]));
  }
  syncedGeneralSettings = { ...serverConfirmedSettings, ...inFlightSettings, ...pendingSettings };
  Object.entries(SETTINGS).forEach(([name, [key]]) => {
    writeStoredValue(key, storedSetting(name, syncedGeneralSettings[name]));
  });
  globalThis.document?.documentElement?.classList.toggle('reduce-motion', syncedGeneralSettings.reduceMotion);
}

// 保存失败时清除本地未确认的修改，恢复服务器设置。
function alignLocalToServer(baseline) {
  const values = {};
  Object.entries(SETTINGS).forEach(([name, [key, fallback]]) => {
    const value = normalizeSetting(name, name in baseline ? baseline[name] : fallback);
    values[name] = value;
    writeStoredValue(key, storedSetting(name, value));
  });
  syncedGeneralSettings = values;
  globalThis.document?.documentElement?.classList.toggle('reduce-motion', Boolean(values.reduceMotion));
  serverConfirmedSettings = { ...values };
}

const generalSettingsStream = createSseReconnect({
  url: () => `/api/settings/general/stream?clientId=${encodeURIComponent(GENERAL_SETTINGS_CLIENT_ID)}`,
  label: '设置实时同步',
  onMessage: (event) => {
    try {
      const snapshot = JSON.parse(event.data);
      // 未初始化的快照不能覆盖等待迁移的本地缓存。
      if (snapshot.initialized === false) return;
      applyGeneralSettings(snapshot.settings ?? snapshot, snapshot.revision);
      generalSettingsOnChange?.(syncedGeneralSettings);
    } catch (err) {
      console.error('[settingsStore] 同步设置失败:', err);
    }
  },
  onStatus: ({ state, message, notice }) => {
    if (state === 'online') {
      notifySettings('stream-online', '', { level: 'warn' });
      return;
    }
    console.warn('[settingsStore]', message);
    // 只在达到阈值那一次打扰用户；重连本身仍会继续。
    if (!notice) return;
    // 与项目流共用同一份诊断（sseDiagnostics.js）：订阅触顶时给出「关闭标签页」的
    // 可操作指引，断网等其它原因则沿用泛化提示。
    describeSseFailure('settings', '设置实时同步已断开，正在自动重试…')
      .then((text) => notifySettings('stream-reconnecting', text, { level: 'warn' }));
  },
});

export function connectGeneralSettingsSync(onChange) {
  generalSettingsOnChange = onChange || generalSettingsOnChange;
  return generalSettingsStream.connect();
}

/** @returns {Promise<boolean>} 是否拿到了服务器真值（决定写入失败后有没有可对齐的基线） */
export async function loadGeneralSettings() {
  try {
    const response = await fetch('/api/settings/general', { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return false;
    let { settings, initialized, revision } = await response.json();
    if (!initialized && serverRevision === null) {
      const migrated = Object.fromEntries(Object.entries(SETTINGS).flatMap(([name, [key, , type]]) => {
        const value = readStoredValue(key);
        return value === null ? [] : [[name, type === 'string' ? normalizeSetting(name, value) : value === '1']];
      }));
      if (Object.keys(migrated).length) {
        try {
          ({ settings, revision } = await sendSettingsSnapshot(migrated));
        } catch {
          globalThis.document?.documentElement?.classList.toggle('reduce-motion', readSetting('reduceMotion'));
          notifySettings('write-failed', '旧设置迁移失败，已保留本地设置');
          return false;
        }
      }
    }
    const previous = syncedGeneralSettings;
    applyGeneralSettings(settings, revision);
    if (Object.keys(syncedGeneralSettings).some(name => previous?.[name] !== syncedGeneralSettings[name])) {
      generalSettingsOnChange?.(syncedGeneralSettings);
    }
    return true;
  } catch (err) {
    console.error('[settingsStore] 加载设置失败:', err);
    return false;
  }
}

export function readSetting(name) {
  const [key, fallback] = SETTINGS[name] || [];
  if (!key) return false;
  if (syncedGeneralSettings && name in syncedGeneralSettings) return normalizeSetting(name, syncedGeneralSettings[name]);
  const stored = readStoredValue(key);
  if (stored == null) return fallback;
  return SETTINGS[name][2] === 'string' ? normalizeSetting(name, stored) : stored === '1';
}

// 每次只发送修改过的字段。同一窗口顺序提交，并保留等待期间的新修改。

function sendSettingsSnapshot(snapshot) {
  return fetch('/api/settings/general', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': GENERAL_SETTINGS_CLIENT_ID },
    body: JSON.stringify(snapshot),
    signal: AbortSignal.timeout(10000),
  }).then(async (response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { settings: await response.json(), revision: response.headers.get('X-Settings-Revision') };
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 返回是否成功对齐到服务器真值。没基线时先补一次 GET：
// 「启动时后端还没起来 → GET 失败 → 用户改了设置 → PUT 也失败」是真实存在的时序，
// 此时若直接用空基线对齐，等于什么都没恢复，却告诉用户「已恢复」。
async function alignToServerState() {
  if (!serverConfirmedSettings && !(await loadGeneralSettings())) return false;
  pendingSettings = {};
  alignLocalToServer(serverConfirmedSettings);
  generalSettingsOnChange?.(syncedGeneralSettings);
  return true;
}

async function sendWithRetry(snapshot) {
  try {
    return await sendSettingsSnapshot(snapshot);
  } catch {
    await delay(SETTINGS_WRITE_RETRY_DELAY);
    return sendSettingsSnapshot(snapshot);
  }
}

async function flushSettingsWrite() {
  if (inFlightSettings || !Object.keys(pendingSettings).length) return;
  inFlightSettings = pendingSettings;
  pendingSettings = {};
  try {
    const { settings, revision } = await sendWithRetry(inFlightSettings);
    const previous = syncedGeneralSettings;
    inFlightSettings = null;
    applyGeneralSettings(settings, revision);
    if (Object.keys(syncedGeneralSettings).some(name => previous?.[name] !== syncedGeneralSettings[name])) {
      generalSettingsOnChange?.(syncedGeneralSettings);
    }
  } catch {
    pendingSettings = {};
    if (await alignToServerState()) {
      pendingSettings = {};
      notifySettings('write-failed', '设置保存失败，已恢复为服务器上的值（未保存的修改已全部丢弃）');
    } else {
      notifySettings('baseline-unknown', '设置保存失败，且暂时无法从服务器确认当前值：界面显示可能与服务器不一致，请恢复网络后重新检查设置');
    }
    inFlightSettings = null;
  }
  flushSettingsWrite();
}

export function writeSetting(name, value) {
  const [key] = SETTINGS[name] || [];
  if (!key) {
    // 拼错设置名是开发期错误，不是用户能理解或处理的事：只进控制台，不占用提示通道。
    console.error(`[settingsStore] 未知设置项「${name}」，未写入（请检查 SETTINGS 表）`);
    return;
  }
  value = normalizeSetting(name, value);
  if (!writeStoredValue(key, storedSetting(name, value))) {
    notifySettings('storage-unavailable', '本地设置缓存写入失败（可能是存储配额或隐私模式），本次修改未生效');
    return;
  }
  syncedGeneralSettings = { ...(syncedGeneralSettings || {}), [name]: value };
  if (name === 'reduceMotion') globalThis.document?.documentElement?.classList.toggle('reduce-motion', value);
  pendingSettings[name] = value;
  flushSettingsWrite();
}
