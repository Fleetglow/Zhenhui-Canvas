// [R16-2] NodeManager 浮层 UI 状态的对外契约门禁
//
// 背景：main.js 的 `applyProject` 需要在重建节点前后「保存 → 恢复」生成浮层的三个
// 状态字段（`openGenerationMenu` / `openGenerationParamsNodeId` /
// `forceOpenGenerationParams`，restoreNodes 会重置它们）。此前 main.js 直接读写
// NodeManager 的私有字段，双方无契约 —— NodeManager 改内部结构时 main.js 会静默失效。
// 现已收敛为 `getUiState()` / `setUiState()` 显式契约。
//
// [7.1 门禁升级] 原实现用正则去抓 getUiState/setUiState **方法体里是否出现字段名** ——
// 那是"文本长得像就算过"：把 getter 改成 `return {}` 也会通过，只要方法体里还留着那几个字。
// 现在改为**真正调用**：import NodeManager，走一遍 setUiState → getUiState 往返，
// 断言三个字段真的被恢复。行为面用行为测；结构面（main.js 不得直读私有字段）保留文本断言
// —— main.js 在 Node 下不可 import（模块加载即访问 window），这是本质约束。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { NodeManager } from "../src/NodeManager.js";

const here = dirname(fileURLToPath(import.meta.url));
const main = readFileSync(join(here, "..", "src", "main.js"), "utf8");

const PRIVATE_FIELDS = [
  "openGenerationMenu",
  "openGenerationParamsNodeId",
  "forceOpenGenerationParams",
];

// ---------------------------------------------------------------------------
// 1) 行为面：setUiState → getUiState 往返必须真的恢复三个字段
// ---------------------------------------------------------------------------
const makeManager = () => Object.create(NodeManager.prototype);

{
  const manager = makeManager();
  const snapshot = {
    openGenerationMenu: "7:ratio",
    openGenerationParamsNodeId: 7,
    forceOpenGenerationParams: true,
  };

  manager.setUiState(snapshot);
  assert.deepEqual(
    manager.getUiState(),
    snapshot,
    "setUiState 后 getUiState 应逐字段还原（这是 main.js 重建节点前后保存/恢复状态的唯一依据）",
  );
}

{
  // 部分快照：只给一个字段，其余应保持原值（`in` 判定的语义）
  const manager = makeManager();
  manager.openGenerationMenu = "keep-me";
  manager.openGenerationParamsNodeId = 42;
  manager.forceOpenGenerationParams = false;

  manager.setUiState({ openGenerationParamsNodeId: 99 });

  assert.equal(manager.openGenerationMenu, "keep-me", "未出现在快照里的字段不应被改动");
  assert.equal(manager.openGenerationParamsNodeId, 99, "快照里的字段应被更新");
  assert.equal(manager.forceOpenGenerationParams, false, "未出现在快照里的字段不应被改动");
}

{
  // 多余键必须被忽略（避免外部快照污染实例）
  const manager = makeManager();
  manager.setUiState({ openGenerationMenu: "x", bogusField: "should-be-ignored" });
  assert.equal(manager.bogusField, undefined, "未知键不应被写入实例");
  assert.equal(manager.openGenerationMenu, "x", "已知键应正常写入");
}

{
  // 空/缺省入参不得抛错
  const manager = makeManager();
  assert.doesNotThrow(() => manager.setUiState(), "setUiState() 无参不应抛错");
  assert.doesNotThrow(() => manager.setUiState(null), "setUiState(null) 不应抛错");
}

{
  // getUiState 必须返回**快照**而非活引用：改返回值不应影响实例
  const manager = makeManager();
  manager.openGenerationMenu = "original";
  const snapshot = manager.getUiState();
  snapshot.openGenerationMenu = "mutated";
  assert.equal(manager.openGenerationMenu, "original", "getUiState 应返回快照，不是活引用");
}

// ---------------------------------------------------------------------------
// 2) 结构面：main.js 不得直读直写这三个私有字段（main.js 不可 import，保留文本断言）
// ---------------------------------------------------------------------------
for (const field of PRIVATE_FIELDS) {
  assert.doesNotMatch(
    main,
    new RegExp(`nodeManager\\.${field}\\b`),
    `main.js 不应直接访问 NodeManager.${field} —— 请改用 getUiState() / setUiState()`,
  );
}

assert.match(main, /nodeManager\.getUiState\(\)/, "main.js 应通过 getUiState() 保存浮层状态");
assert.match(main, /nodeManager\.setUiState\(/, "main.js 应通过 setUiState() 恢复浮层状态");

console.log("check-node-ui-contract: OK（往返还原 + 部分快照 + 多余键忽略 + main.js 未直读私有字段）");
