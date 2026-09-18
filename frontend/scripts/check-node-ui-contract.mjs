// [R16-2] NodeManager 浮层 UI 状态的对外契约门禁
//
// 背景：main.js 的 `applyProject` 需要在重建节点前后「保存 → 恢复」生成浮层的三个
// 状态字段（`openGenerationMenu` / `openGenerationParamsNodeId` /
// `forceOpenGenerationParams`，restoreNodes 会重置它们）。此前 main.js 直接读写
// NodeManager 的私有字段，双方无契约 —— NodeManager 改内部结构时 main.js 会静默失效。
// 现已收敛为 `getUiState()` / `setUiState()` 显式契约。
//
// 本脚本锁定该不变量：main.js 不得再直接访问这三个字段。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const nodes = readFileSync(join(here, "..", "src", "NodeManager.js"), "utf8");
const main = readFileSync(join(here, "..", "src", "main.js"), "utf8");

const PRIVATE_FIELDS = [
  "openGenerationMenu",
  "openGenerationParamsNodeId",
  "forceOpenGenerationParams",
];

// ---- 1. main.js 不得直读直写这三个字段 ----
for (const field of PRIVATE_FIELDS) {
  const direct = new RegExp(`nodeManager\\.${field}\\b`);
  assert.doesNotMatch(
    main,
    direct,
    `main.js 不应直接访问 NodeManager.${field} —— 请改用 getUiState() / setUiState()`,
  );
}

// ---- 2. main.js 必须通过契约方法读写 ----
assert.match(main, /nodeManager\.getUiState\(\)/, "main.js 应通过 getUiState() 保存浮层状态");
assert.match(main, /nodeManager\.setUiState\(/, "main.js 应通过 setUiState() 恢复浮层状态");

// ---- 3. NodeManager 侧契约方法存在且字段齐全 ----
const getter = nodes.match(/getUiState\(\) \{([\s\S]*?)\n {2}\}/);
const setter = nodes.match(/setUiState\(uiState = \{\}\) \{([\s\S]*?)\n {2}\}/);
assert.ok(getter, "NodeManager 应包含 getUiState()");
assert.ok(setter, "NodeManager 应包含 setUiState(uiState = {})");
for (const field of PRIVATE_FIELDS) {
  assert.match(getter[1], new RegExp(`\\b${field}\\b`), `getUiState() 应返回 ${field}`);
  assert.match(setter[1], new RegExp(`\\b${field}\\b`), `setUiState() 应恢复 ${field}`);
}

console.log("check-node-ui-contract: OK（main.js 未直读私有字段，契约方法齐全）");
