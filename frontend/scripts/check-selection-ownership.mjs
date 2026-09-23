// [R16] 选中态所有权门禁
//
// 背景：选中态有两份——`NodeManager.selectedId/selectedIds` 是源，
// `state.selectedNodeId/state.selectedNodeIds` 是 main.js 消费的镜像。
// 此前镜像靠 9 处手工赋值同步，漏写一处即产生「高亮/参数面板与真实选中不一致」的
// 隐性 bug（不报错、只在特定操作序列下出现）。
//
// 现在镜像写入收敛到唯一入口 `NodeManager.setSelection(ids, {active})`。
// 本脚本锁定三类不变量：
//   1) **行为**（[7.1] 新增）：setSelection 必须真的把源同步到镜像 —— 含 active 推断、
//      显式 active、空集合三种语义；
//   2) **结构**：镜像赋值全文件只允许 1 处（防止有人绕过 setSelection 手工写镜像）；
//   3) **结构**：setSelection 调用点不得少于当前选中入口数（防止退回手工镜像）。
//
// [7.1 门禁升级] 原实现用正则断言 setSelection **方法体里出现了哪两行赋值语句** ——
// 那是"文本长得像就算过"：把方法体改成 `this.state.selectedNodeId = null;` 仍会通过。
// 现在行为面改为**真正调用**（import NodeManager 后走一遍），结构面保留文本断言 ——
// 「全文件只有 1 处写入」这种全属性约束无法用行为表达，只能静态检查。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { NodeManager } from "../src/NodeManager.js";

const here = dirname(fileURLToPath(import.meta.url));
const nodes = readFileSync(join(here, "..", "src", "NodeManager.js"), "utf8");
const clipboard = readFileSync(join(here, "..", "src", "ClipboardController.js"), "utf8");

const makeManager = () => {
  const manager = Object.create(NodeManager.prototype);
  manager.state = {};
  return manager;
};

// ---------------------------------------------------------------------------
// 1) 行为面：源 → 镜像 的同步必须真的发生
// ---------------------------------------------------------------------------
{
  // 显式 active：源与镜像都要落到位
  const manager = makeManager();
  manager.setSelection([1, 2], { active: 2 });

  assert.equal(manager.selectedId, 2, 'selectedId 应等于显式 active');
  assert.deepEqual([...manager.selectedIds], [1, 2], 'selectedIds 应等于传入集合');
  assert.equal(manager.state.selectedNodeId, 2, '镜像 selectedNodeId 必须与源一致');
  assert.deepEqual(
    [...manager.state.selectedNodeIds],
    [1, 2],
    '镜像 selectedNodeIds 必须与源一致（这正是原先 9 处手工赋值最容易漏掉的一点）',
  );
}

{
  // 未传 active：推断为集合最后一个（与原实现 at(-1) 语义一致）
  const manager = makeManager();
  manager.setSelection([3, 5, 7], {});

  assert.equal(manager.selectedId, 7, '未传 active 时应推断为集合最后一个');
  assert.equal(manager.state.selectedNodeId, 7, '镜像应同步推断出的 active');
}

{
  // 显式 active=null：不推断，用于「集合非空但无活动节点」
  const manager = makeManager();
  manager.setSelection([1, 2], { active: null });

  assert.equal(manager.selectedId, null, '显式 null 不应被推断覆盖');
  assert.equal(manager.state.selectedNodeId, null, '镜像应同步为 null');
  assert.deepEqual([...manager.state.selectedNodeIds], [1, 2], '集合仍应写入镜像');
}

{
  // 空集合：active 应落到 null（否则会出现「无选中却有活动节点」的错位）
  const manager = makeManager();
  manager.setSelection([], {});

  assert.equal(manager.selectedId, null, '空集合的 active 应为 null');
  assert.equal(manager.state.selectedNodeId, null, '空集合时镜像 active 也应为 null');
  assert.deepEqual([...manager.state.selectedNodeIds], [], '空集合应写入空镜像集合');
}

{
  // 镜像必须是**独立副本**：之后改源不应牵连已写入的镜像
  const manager = makeManager();
  manager.setSelection([1], {});
  manager.selectedIds.add(2);
  assert.deepEqual(
    [...manager.state.selectedNodeIds],
    [1],
    '镜像是 new Set(...) 快照，不应与源共享同一个 Set 实例',
  );
}

// ---------------------------------------------------------------------------
// 2) 结构面：镜像写入全文件必须唯一（行为无法表达"全属性"约束）
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// 3) 结构面：不可退回手工镜像 —— 调用点不少于当前选中入口数（9 处）
// ---------------------------------------------------------------------------
const calls = [
  ...(nodes.match(/this\.setSelection\(/g) || []),
  ...(clipboard.match(/this\.nm\.setSelection\(/g) || []),
];
assert.ok(
  calls.length >= 9,
  `setSelection() 调用应 ≥ 9 处（当前选中入口数），实际 ${calls.length} 处 —— 若有入口退回手工镜像赋值，请改回 setSelection`,
);

console.log(
  `check-selection-ownership: OK（行为 5 组往返 + 镜像写入各 1 处 + setSelection 调用 ${calls.length} 处）`,
);
