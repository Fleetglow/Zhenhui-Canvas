// [R26] Agent 工具清单三处一致性门禁：
// 后端 AGENT_TOOLS（main.py）与前端 OPERATION_LABELS、hasCanvasOperations 工具集
// 必须保持一致，否则 Agent 返回的工具将无法展示/执行。
// 语义约定：generate_images 是后台生成工具（不操作画布），刻意不在
// hasCanvasOperations 的画布工具集内——因此第三份清单断言为"全集减去 generate_images"。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const backend = readFileSync(join(here, "..", "..", "backend", "main.py"), "utf8");
const panel = readFileSync(join(here, "..", "src", "AgentPanel.js"), "utf8");

// ---- 清单 1：后端 AGENT_TOOLS 键集（main.py，缩进 4 空格的双引号键） ----
const backendBlock = backend.match(/AGENT_TOOLS = \{([\s\S]*?)\n\}/);
assert.ok(backendBlock, "main.py 应包含 AGENT_TOOLS 定义");
const backendTools = [...backendBlock[1].matchAll(/^ {4}"([a-z_]+)":/gm)].map((m) => m[1]);

// ---- 清单 2：前端 OPERATION_LABELS 键集（AgentPanel.js，JS 2 空格缩进） ----
const labelsBlock = panel.match(/const OPERATION_LABELS = \{([\s\S]*?)\n\};/);
assert.ok(labelsBlock, "AgentPanel.js 应包含 OPERATION_LABELS 定义");
const labelTools = [...labelsBlock[1].matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);

// ---- 清单 3：前端 hasCanvasOperations 的画布工具集 ----
const canvasBlock = panel.match(/hasCanvasOperations\(message\) \{\s*const tools = new Set\(\[([\s\S]*?)\]\);/);
assert.ok(canvasBlock, "AgentPanel.js 应包含 hasCanvasOperations 的工具集");
const canvasTools = [...canvasBlock[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);

// ---- 断言 1：后端与前端标签清单两两全等（数量 + 集合） ----
assert.equal(backendTools.length, labelTools.length, `AGENT_TOOLS 与 OPERATION_LABELS 数量不一致（后端 ${backendTools.length} vs 前端 ${labelTools.length}）`);
assert.deepEqual([...backendTools].sort(), [...labelTools].sort(), "AGENT_TOOLS 与 OPERATION_LABELS 键集不一致");

// ---- 断言 2：画布工具集是后端全集的子集，且仅差 generate_images ----
const nonCanvas = backendTools.filter((tool) => !canvasTools.includes(tool));
assert.deepEqual(nonCanvas, ["generate_images"], "画布工具集与后端全集的差异应恰好只有后台生成 generate_images");
const unknown = canvasTools.filter((tool) => !backendTools.includes(tool));
assert.deepEqual(unknown, [], `画布工具集包含后端不存在的工具：${unknown.join(", ")}`);

// ---- 断言 3：后端工具描述非空（Agent 系统提示词由它拼接） ----
for (const match of backendBlock[1].matchAll(/^ {4}"([a-z_]+)":\s*"([^"]*)"/gm)) {
  assert.ok(match[2].trim().length > 0, `工具 ${match[1]} 的描述为空`);
}

console.log(`check-agent-tools: OK（后端 ${backendTools.length} 个工具，前端标签 ${labelTools.length} 个，画布工具 ${canvasTools.length} 个）`);
