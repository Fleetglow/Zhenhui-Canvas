// [R7 / R16-3] 设置存储与设置 UI 的职责分离门禁
//
// 背景：此前「设置面板 UI 模块」同时充当全局设置 store —— 3688 行的 NodeManager 与
// main.js / project-home.js 都要从 `SettingsPanel.js` 导入 `readSetting` 等存储 API，
// UI 重构会被「谁在用我的单例」绑住。
//
// 现在：存储归 `settingsStore.js`（无 DOM 依赖），UI 归 `SettingsPanel.js`。
// 本脚本锁定该边界，防止存储 API 回流到 UI 模块。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = (name) => readFileSync(join(here, "..", "src", name), "utf8");

const store = src("settingsStore.js");
const panel = src("SettingsPanel.js");
const nodes = src("NodeManager.js");

const STORE_API = ["readSetting", "writeSetting", "applyGeneralSettings", "loadGeneralSettings", "connectGeneralSettingsSync"];

// ---- 1. settingsStore.js 导出全部存储 API ----
for (const api of STORE_API) {
  assert.match(
    store,
    new RegExp(`export (async )?function ${api}\\b`),
    `settingsStore.js 应导出 ${api}`,
  );
}

// ---- 2. SettingsPanel.js 不得再定义/导出存储 API（只允许导入使用） ----
for (const api of STORE_API) {
  assert.doesNotMatch(
    panel,
    new RegExp(`export (async )?function ${api}\\b`),
    `SettingsPanel.js 不应再导出 ${api} —— 存储 API 归 settingsStore.js`,
  );
}

// ---- 3. SettingsPanel.js 不直接持有设置表与同步单例（那是 store 的职责） ----
assert.doesNotMatch(panel, /let syncedGeneralSettings/, "SettingsPanel.js 不应持有 syncedGeneralSettings（应归 settingsStore.js）");
assert.doesNotMatch(panel, /const SETTINGS = \{/, "SettingsPanel.js 不应持有 SETTINGS 表（应归 settingsStore.js）");

// ---- 4. 消费方从 store 导入，而非从 UI 模块 ----
for (const [file, source] of [["main.js", src("main.js")], ["project-home.js", src("project-home.js")], ["NodeManager.js", nodes]]) {
  assert.doesNotMatch(
    source,
    /import \{[^}]*readSetting[^}]*\} from '\.\/SettingsPanel\.js'/,
    `${file} 不应从 SettingsPanel.js 导入 readSetting —— 请从 settingsStore.js 导入`,
  );
}
assert.match(nodes, /import \{ readSetting \} from '\.\/settingsStore\.js'/, "NodeManager.js 应从 settingsStore.js 导入 readSetting");

console.log("check-settings-store: OK（存储归 settingsStore.js，UI 模块不再兼任全局 store）");
