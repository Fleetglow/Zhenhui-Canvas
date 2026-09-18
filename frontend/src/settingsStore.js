// 通用设置存储（无 DOM 依赖）
//
// 从 SettingsPanel.js 剥离（R7 / R16 第 3 步）：此前「设置面板 UI 模块」同时充当全局
// 设置 store —— NodeManager.js:8、main.js、project-home.js 都要从 UI 模块导入存储 API，
// 于是 UI 重构会被「谁在用我的单例」绑住（3688 行的 NodeManager 深层依赖一个 UI 模块）。
// 现在：存储归本模块，UI 归 SettingsPanel.js。
//
// 数据流：后端 `/api/settings/general`（GET / PUT / SSE）为唯一事实来源；
// localStorage 仅作本地缓存，并在后端标记未初始化时用于迁移旧值。
//
// 断言机制：check-settings-store.mjs

const SETTINGS = {
  loadRecent: ['zhenhui-load-recent-project', true],
  preserveConnections: ['zhenhui-copy-preserve-connections', true],
  showGenerationTime: ['zhenhui-show-generation-time', true],
  wheelZoom: ['zhenhui-wheel-zoom', true],
  nodeHoverMotion: ['zhenhui-node-hover-motion', false],
  nodeCardRadius: ['zhenhui-node-card-radius', true],
  connectionFlow: ['zhenhui-connection-flow', true],
  xDelete: ['zhenhui-x-delete', false],
  outputToPreview: ['zhenhui-output-to-preview', false],
};

let syncedGeneralSettings;
const GENERAL_SETTINGS_CLIENT_ID = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now() + Math.random());

export function applyGeneralSettings(settings) {
  syncedGeneralSettings = settings || {};
  Object.entries(SETTINGS).forEach(([name, [key]]) => {
    if (name in syncedGeneralSettings) localStorage.setItem(key, syncedGeneralSettings[name] ? '1' : '0');
  });
}

export function connectGeneralSettingsSync(onChange) {
  const source = new EventSource(`/api/settings/general/stream?clientId=${encodeURIComponent(GENERAL_SETTINGS_CLIENT_ID)}`);
  source.onmessage = (event) => {
    try {
      const settings = JSON.parse(event.data);
      applyGeneralSettings(settings);
      onChange?.(settings);
    } catch (err) {
      console.error('[settingsStore] 同步设置失败:', err);
    }
  };
  return source;
}

export async function loadGeneralSettings() {
  try {
    const response = await fetch('/api/settings/general');
    if (!response.ok) return;
    const data = await response.json();
    if (!data.initialized) {
      const migrated = Object.fromEntries(Object.entries(SETTINGS).filter(([name]) => localStorage.getItem(SETTINGS[name][0]) != null).map(([name, [, fallback]]) => [name, readSetting(name) ?? fallback]));
      if (Object.keys(migrated).length) {
        applyGeneralSettings({ ...data.settings, ...migrated });
        await fetch('/api/settings/general', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Client-Id': GENERAL_SETTINGS_CLIENT_ID }, body: JSON.stringify(syncedGeneralSettings) });
        return;
      }
    }
    applyGeneralSettings(data.settings);
  } catch (err) {
    console.error('[settingsStore] 加载设置失败:', err);
  }
}

export function readSetting(name) {
  const [key, fallback] = SETTINGS[name] || [];
  if (!key) return false;
  if (syncedGeneralSettings && name in syncedGeneralSettings) return Boolean(syncedGeneralSettings[name]);
  const stored = localStorage.getItem(key);
  return stored == null ? fallback : stored === '1';
}

export function writeSetting(name, value) {
  localStorage.setItem(SETTINGS[name][0], value ? '1' : '0');
  syncedGeneralSettings = { ...(syncedGeneralSettings || {}), [name]: value };
  fetch('/api/settings/general', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Client-Id': GENERAL_SETTINGS_CLIENT_ID }, body: JSON.stringify(syncedGeneralSettings) }).catch((err) => {
    console.error('[settingsStore] 保存设置失败:', err);
  });
}
