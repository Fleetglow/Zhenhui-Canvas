// [R26] Agent 工具清单三处一致性门禁：
// 后端 AGENT_TOOLS（constants.py）与前端 OPERATION_LABELS、hasCanvasOperations 工具集
// 必须保持一致，否则 Agent 返回的工具将无法展示/执行。
// 语义约定：generate_images 是后台生成工具，plan_update/ask_user 是交互控制工具，均不操作画布，刻意不在
// hasCanvasOperations 的画布工具集内。
//
// [7.1 门禁升级] 原先的解析用 `^ {4}"([a-z_]+)":` / `^ {2}([a-z_]+):` —— 把**缩进与引号**
// 变成了 CI 契约：给 AGENT_TOOLS 换个缩进、改成单引号、或把这段搬到别的模块，都会误报。
// 这正是"重构刹车"的典型（见修复计划 §7.1）。现改为**格式无关**的解析：
// 只在块内按 `键: 值` 提取键名，不约束缩进/引号/换行。
// 仍然保留跨语言比对 —— Node 无法 import Python 的 AGENT_TOOLS，这一点是本质约束；
// 彻底解法是让两侧读同一份数据（共享 JSON），已列为后续项，不在本批范围。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const backend = readFileSync(join(here, "..", "..", "backend", "constants.py"), "utf8");
const panel = readFileSync(join(here, "..", "src", "AgentPanel.js"), "utf8");

// 从 `NAME = { ... }` 块中提取**顶层**键名，不依赖缩进宽度与引号风格。
// 「顶层」的判定方式：取块内所有键行中最小的缩进量作为基准（而非硬编码 4 空格）——
// 这样无论块用 2/4 空格还是 Tab 缩进，都能正确只取第一层键，不会误吞嵌套结构的键。
const extractBlockKeys = (source, blockPattern, label) => {
  const block = source.match(blockPattern);
  assert.ok(block, `${label} 定义未找到`);
  const entries = [];
  for (const line of block[1].split(/\r?\n/)) {
    const match = line.match(/^([ \t]*)["']?([a-z][a-z0-9_]*)["']?\s*:/);
    if (!match) continue;
    entries.push({ indent: match[1].replace(/\t/g, '    ').length, key: match[2] });
  }
  assert.ok(entries.length > 0, `${label} 未解析出任何键 —— 块结构可能已变，请检查解析逻辑`);
  const baseIndent = Math.min(...entries.map((entry) => entry.indent));
  const keys = entries.filter((entry) => entry.indent === baseIndent).map((entry) => entry.key);
  assert.ok(keys.length > 0, `${label} 顶层键解析为空`);
  return keys;
};

// ---- 清单 1：后端 AGENT_TOOLS 键集（constants.py） ----
const backendBlock = backend.match(/AGENT_TOOLS\s*=\s*\{([\s\S]*?)\n\}/);
assert.ok(backendBlock, "constants.py 应包含 AGENT_TOOLS 定义");
const backendTools = extractBlockKeys(backend, /AGENT_TOOLS\s*=\s*\{([\s\S]*?)\n\}/, "AGENT_TOOLS");

// ---- 清单 2：前端 OPERATION_LABELS 键集（AgentPanel.js） ----
const labelTools = extractBlockKeys(panel, /OPERATION_LABELS\s*=\s*\{([\s\S]*?)\n\};/, "OPERATION_LABELS");

// ---- 清单 3：前端 hasCanvasOperations 的画布工具集 ----
const canvasBlock = panel.match(/hasCanvasOperations\([^)]*\)\s*\{\s*const tools = new Set\(\[([\s\S]*?)\]\);/);
assert.ok(canvasBlock, "AgentPanel.js 应包含 hasCanvasOperations 的工具集");
const canvasTools = [...canvasBlock[1].matchAll(/["']([a-z][a-z0-9_]*)["']/g)].map((m) => m[1]);

// ---- 断言 1：后端与前端标签清单两两全等（数量 + 集合） ----
assert.equal(backendTools.length, labelTools.length, `AGENT_TOOLS 与 OPERATION_LABELS 数量不一致（后端 ${backendTools.length} vs 前端 ${labelTools.length}）`);
assert.deepEqual([...backendTools].sort(), [...labelTools].sort(), "AGENT_TOOLS 与 OPERATION_LABELS 键集不一致");

// ---- 断言 2：画布工具集只包含画布操作，后台/交互工具不进入画布执行器 ----
const nonCanvas = backendTools.filter((tool) => !canvasTools.includes(tool));
assert.deepEqual(
  [...nonCanvas].sort(),
  ["ask_user", "generate_images", "plan_update"],
  "画布工具集与后端全集的差异应为后台生成和交互控制工具",
);
const unknown = canvasTools.filter((tool) => !backendTools.includes(tool));
assert.deepEqual(unknown, [], `画布工具集包含后端不存在的工具：${unknown.join(", ")}`);

// ---- 断言 3：后端工具描述非空（Agent 系统提示词由它拼接） ----
for (const match of backendBlock[1].matchAll(/["']?([a-z][a-z0-9_]*)["']?\s*:\s*["']([^"']*)["']/g)) {
  assert.ok(match[2].trim().length > 0, `工具 ${match[1]} 的描述为空`);
}

console.log(`check-agent-tools: OK（后端 ${backendTools.length} 个工具，前端标签 ${labelTools.length} 个，画布工具 ${canvasTools.length} 个）`);
