// localStorage 键名的**唯一真相源**（R-39）。
//
// 此前 15+ 个 `zhenhui-*` 键名散落在 6 个文件里：
//   main.js / project-home.js / projectDraftStore.js / settingsStore.js
//   / AgentPanel.js / PromptTemplateLibrary.js
// 其中 `zhenhui-canvas-theme` 还在 main.js 与 project-home.js 各写了一遍 ——
// 改键名要改 6 处，漏一处就是「本页写了、另一页读不到」的静默分叉，
// 而这类问题在代码里几乎看不出来（两处字符串长得一模一样时你不会怀疑它）。
//
// 现在键名集中在这里，改动只改一处；修改前仍需检查表外硬编码。
//
// 结构：STORAGE_KEYS 是**平铺的一层表**（`STORAGE_KEYS.theme`、`STORAGE_KEYS.draftPrefix` …），
// 下面注释里的分组只是分隔线，**没有嵌套层级** —— 不要写成 `STORAGE_KEYS.canvas.theme`。
// 本文件**只放键名**，不放默认值 —— 默认值属于各自的 store（如 settingsStore 的 SETTINGS 表）。
//
// ── 表外硬编码清单（无法 import 本模块，只能各自写死字面量）─────────────────────
// 改动下列键名时必须同步修改，否则会出现「本页写了、另一页读不到」的静默分叉：
//   1. index.html:7  —— 防首屏主题闪烁的阻塞内联脚本，写死 `'zhenhui-canvas-theme'`。
//                       必须内联：模块 import 在解析后才会执行，来不及阻止首屏闪浅色。
//   2. canvas.html:7 —— 同上。

export const STORAGE_KEYS = {
  // ---- 画布外观 ----
  theme: 'zhenhui-canvas-theme',
  canvasBgLight: 'zhenhui-canvas-bg-light',
  canvasBgDark: 'zhenhui-canvas-bg-dark',
  canvasBgRecentLight: 'zhenhui-canvas-bg-recent-light',
  canvasBgRecentDark: 'zhenhui-canvas-bg-recent-dark',

  // ---- 画布视图开关 ----
  gridVisible: 'zhenhui-canvas-grid-visible',
  snapEnabled: 'zhenhui-canvas-snap-enabled',
  minimapVisible: 'zhenhui-canvas-minimap-visible',
  interactionMode: 'zhenhui-canvas-interaction-mode',

  // ---- 通用设置（键名被 settingsStore 的 SETTINGS 表引用，默认值在那里）----
  loadRecent: 'zhenhui-load-recent-project',
  startupPage: 'zhenhui-startup-page',
  reduceMotion: 'zhenhui-reduce-motion',
  muteFeedback: 'zhenhui-mute-feedback',
  copyPreserveConnections: 'zhenhui-copy-preserve-connections',
  showGenerationTime: 'zhenhui-show-generation-time',
  wheelZoom: 'zhenhui-wheel-zoom',
  nodeHoverMotion: 'zhenhui-node-hover-motion',
  nodeCardRadius: 'zhenhui-node-card-radius',
  connectionFlow: 'zhenhui-connection-flow',
  xDelete: 'zhenhui-x-delete',
  outputToPreview: 'zhenhui-output-to-preview',
  recentNodeSettings: 'zhenhui-recent-node-settings',
  modelPreferencesChanged: 'zhenhui-model-preferences-changed',

  // ---- 未保存草稿与恢复计数（前缀，后面拼 projectId）----
  draftPrefix: 'zhenhui-canvas-pending-project-save',
  stashFailure: 'zhenhui-pending-save-failed',
  restoreAttemptsPrefix: 'zhenhui-pending-restore-attempts',
  inspirationImportPrefix: 'zhenhui:inspiration-import:',

  // ---- 面板视图状态 ----
  agentPanelWidth: 'zhenhui-agent-panel-width',
  fullscreenEditorZoom: 'zhenhui-fullscreen-editor-zoom',
  conversationImageSettings: 'zhenhui:chat:image-settings',
  welcomeBackground: 'zhenhui-welcome-background',
  inspirationFavorites: 'zhenhui:inspiration:favorites',
  inspirationHiddenSource: 'zhenhui:inspiration:hidden-source',
  inspirationSourcePreferences: 'zhenhui:inspiration:source-preferences',
  promptTemplateView: 'zhenhui-prompt-template-view',
};

export default STORAGE_KEYS;
