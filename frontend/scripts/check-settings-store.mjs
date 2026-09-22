// [R7 / R16-3] 设置存储与设置 UI 的职责分离门禁
//
// 背景：此前「设置面板 UI 模块」同时充当全局设置 store —— 3688 行的 NodeManager 与
// main.js / project-home.js 都要从 `SettingsPanel.js` 导入 `readSetting` 等存储 API，
// UI 重构会被「谁在用我的单例」绑住。
//
// 现在：存储归 `settingsStore.js`（无 DOM 依赖），UI 归 `SettingsPanel.js`。
// 本脚本锁定该边界，防止存储 API 回流到 UI 模块。
//
// [7.1 门禁升级] 第 1 条原先是断言 settingsStore.js 的**源码文本**里有
// `export function readSetting` —— 只要那行字在就通过，哪怕函数体是 `throw new Error()`。
// 现改为**真正 import 该模块**并断言这 5 个 API 是可调用的函数。
// 第 2/3/4 条是**模块职责边界**（谁定义/导出什么、谁从哪导入）—— 这类全属性约束无法用
// 行为表达（"UI 模块不应导出 X" 是"不存在"断言），且 main.js / project-home.js 在 Node 下
// 不可 import（加载即访问 window），故保留文本断言。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as settingsStore from "../src/settingsStore.js";

const here = dirname(fileURLToPath(import.meta.url));
const src = (name) => readFileSync(join(here, "..", "src", name), "utf8");

const panel = src("SettingsPanel.js");
const nodes = src("NodeManager.js");

const STORE_API = ["readSetting", "writeSetting", "applyGeneralSettings", "loadGeneralSettings", "connectGeneralSettingsSync"];

// ---------------------------------------------------------------------------
// 1) 行为面：settingsStore.js 必须真的导出这 5 个可调用 API
// ---------------------------------------------------------------------------
for (const api of STORE_API) {
  assert.equal(
    typeof settingsStore[api],
    "function",
    `settingsStore.js 应导出可调用的 ${api}（实际 typeof = ${typeof settingsStore[api]}）`,
  );
}

// 反向：store 模块不得依赖 DOM —— 否则它就没法被 Node/测试直接 import，
// 「存储与 UI 解耦」的目标也就没达成。
assert.doesNotMatch(
  src("settingsStore.js"),
  /\bdocument\.|window\.(addEventListener|location)/,
  "settingsStore.js 不应依赖 DOM —— 存储层必须与 UI 解耦（这是 R7 拆分的目的）",
);

// ---------------------------------------------------------------------------
// 2) 结构面：SettingsPanel.js 不得再定义/导出存储 API（"不存在"断言，无法行为化）
// ---------------------------------------------------------------------------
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

console.log("check-settings-store: OK（5 个存储 API 可调用且无 DOM 依赖，UI 模块不再兼任全局 store）");
