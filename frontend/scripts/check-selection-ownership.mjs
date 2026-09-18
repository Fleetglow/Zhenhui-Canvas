// [R16] 选中态所有权门禁
//
// 背景：选中态有两份——`NodeManager.selectedId/selectedIds` 是源，
// `state.selectedNodeId/state.selectedNodeIds` 是 main.js 消费的镜像。
// 此前镜像靠 9 处手工赋值同步，漏写一处即产生「高亮/参数面板与真实选中不一致」的
// 隐性 bug（不报错、只在特定操作序列下出现）。
//
// 现在镜像写入收敛到唯一入口 `NodeManager.setSelection(ids, {active})`。
// 本脚本锁定该不变量：
//   1) 镜像赋值全文件只允许 1 处，且必须位于 setSelection 方法体内
//   2) setSelection 调用点不得少于当前选中入口数（防止退回手工镜像）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const nodes = readFileSync(join(here, "..", "src", "NodeManager.js"), "utf8");

// ---- 1. 镜像写入必须唯一 ----
const activeWrites = [...nodes.matchAll(/this\.state\.selectedNodeId\s*=/g)];
const collectionWrites = [...nodes.matchAll(/this\.state\.selectedNodeIds\s*=/g)];

assert.equal(
  activeWrites.length,
  1,
  `state.selectedNodeId 应只有 1 处写入（在 setSelection 内），实际 ${activeWrites.length} 处 —— 新增选中逻辑请改用 this.setSelection()`,
);
assert.equal(
  collectionWrites.length,
  1,
  `state.selectedNodeIds 应只有 1 处写入（在 setSelection 内），实际 ${collectionWrites.length} 处 —— 新增选中逻辑请改用 this.setSelection()`,
);

// ---- 2. setSelection 存在，且那两处写入确实在它体内 ----
const body = nodes.match(/setSelection\(ids, \{ active \} = \{\}\) \{([\s\S]*?)\n {2}\}/);
assert.ok(body, "NodeManager 应包含 setSelection(ids, { active }) 方法");
assert.match(body[1], /this\.state\.selectedNodeId\s*=\s*this\.selectedId/, "setSelection 内应写入 state.selectedNodeId");
assert.match(body[1], /this\.state\.selectedNodeIds\s*=\s*new Set\(this\.selectedIds\)/, "setSelection 内应写入 state.selectedNodeIds");

// ---- 3. 不可退回手工镜像：调用点不少于当前选中入口数（9 处） ----
const calls = nodes.match(/this\.setSelection\(/g) || [];
assert.ok(
  calls.length >= 9,
  `this.setSelection() 调用应 ≥ 9 处（当前选中入口数），实际 ${calls.length} 处 —— 若有入口退回手工镜像赋值，请改回 setSelection`,
);

console.log(`check-selection-ownership: OK（镜像写入 1 处，setSelection 调用 ${calls.length} 处）`);
