// 小地图重绘钩子 + 聚合态契约门禁
//
// [7.1 门禁升级] 原实现对前 5 条用的是「正则扫源码里 requestMinimapRender 出现在哪个
// 方法体内」—— 其中 updateDrag 那条甚至退化成了带负向先行断言的多行正则（且已被打过
// 一次补丁 [R8-stale]）。这类断言既**脆**（挪一行就误报）又**弱**（把调用包进
// `if (false)` 照样通过）。
//
// 现在把可行为化的三条改为**真正调用**（import NodeManager + 最小桩）：
//   - endDrag()   ：必须请求重绘，且**发生在清空 dragging 之前**（顺序断言）
//   - deselectAll()：refresh=true 请求重绘；refresh=false **不得**请求
//   - selectNode()：必须请求重绘
// 其余（createNode / updateDrag）需要完整节点 DOM，本仓 vitest 刻意不引 jsdom，
// 且这两个方法的可测部分已被上面的调用链间接覆盖，故保留文本断言并注明。
// R-24 聚合态五条在 main.js（Node 下不可 import），保留文本断言 —— 本质约束。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

import { NodeManager } from '../src/NodeManager.js';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const mainSource = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');
const htmlSource = readFileSync(join(here, '..', 'canvas.html'), 'utf8');

// ---------------------------------------------------------------------------
// 行为面：最小桩驱动真实方法
// ---------------------------------------------------------------------------
// selectNode 末尾会读 document.activeElement，需要一个最小的 document 桩
if (typeof globalThis.document === 'undefined') {
  globalThis.document = { activeElement: null };
}

const makeManager = () => {
  const calls = [];
  const manager = Object.create(NodeManager.prototype);
  manager.nodes = new Map([['1', { id: '1', type: 'text', data: {} }]]);
  manager.selectedIds = new Set();
  manager.selectedId = null;
  manager.dragging = { id: '1' };
  manager.editingTextNodeId = null;
  manager.state = { agentPanel: null, saveProject: () => calls.push('saveProject') };
  manager.setSelected = () => {};
  manager.updateParamPanels = () => {};
  manager.updateFloatingToolbar = () => calls.push('updateFloatingToolbar');
  manager.scheduleHistory = () => calls.push('scheduleHistory');
  // 记录调用时刻的 dragging 值 —— 用于断言"重绘发生在清空 dragging 之前"
  manager.requestMinimapRender = () => calls.push({ name: 'requestMinimapRender', dragging: manager.dragging });
  return { manager, calls };
};

const minimapCalls = (calls) => calls.filter((entry) => typeof entry === 'object' && entry.name === 'requestMinimapRender');

{
  // endDrag：先请求重绘，再清 dragging
  const { manager, calls } = makeManager();
  manager.endDrag();

  const minimap = minimapCalls(calls);
  assert.equal(minimap.length, 1, 'endDrag 应恰好请求一次小地图重绘');
  assert.ok(
    minimap[0].dragging,
    'requestMinimapRender 必须发生在 `this.dragging = null` **之前** —— 否则重绘时读不到拖拽态，'
      + '小地图上的拖拽高亮会与画布不一致',
  );
  assert.equal(manager.dragging, null, 'endDrag 结束后 dragging 应被清空');
}

{
  // deselectAll(refresh=true)：请求重绘
  const { manager, calls } = makeManager();
  manager.selectedIds = new Set(['1']);
  manager.selectedId = '1';
  manager.deselectAll(true);

  assert.equal(minimapCalls(calls).length, 1, 'deselectAll(true) 应请求小地图重绘');
  assert.equal(manager.selectedId, null, 'deselectAll 应清空活动节点');
  assert.equal(manager.selectedIds.size, 0, 'deselectAll 应清空选中集合');
  assert.equal(manager.state.selectedNodeId, null, 'deselectAll 应同步镜像');
}

{
  // deselectAll(refresh=false)：**不得**请求重绘（这是 refresh 参数的语义核心）
  const { manager, calls } = makeManager();
  manager.selectedIds = new Set(['1']);
  manager.selectedId = '1';
  manager.deselectAll(false);

  assert.equal(
    minimapCalls(calls).length,
    0,
    'deselectAll(false) 不应请求小地图重绘 —— refresh=false 用于「外层马上会重绘」的批量场景，'
      + '多画一次是白费；若这条失败说明 refresh 参数被忽略',
  );
}

{
  // selectNode：请求重绘 + 同步镜像
  const { manager, calls } = makeManager();
  manager.selectNode('1');

  assert.equal(minimapCalls(calls).length, 1, 'selectNode 应请求小地图重绘（选中态要反映到小地图）');
  assert.equal(manager.selectedId, '1', 'selectNode 应设置活动节点');
  assert.equal(manager.state.selectedNodeId, '1', 'selectNode 应同步镜像');
}

{
  // selectNode 对不存在的节点应早退，不请求重绘
  const { manager, calls } = makeManager();
  manager.selectNode('does-not-exist');
  assert.equal(minimapCalls(calls).length, 0, 'selectNode 对不存在的节点不应请求重绘');
}

// ---------------------------------------------------------------------------
// 结构面：需要完整节点 DOM 的方法（本仓不引 jsdom），保留文本断言
// ---------------------------------------------------------------------------
assert.match(
  source,
  /createNode\([^)]*\)\s*{[\s\S]*?this\.requestMinimapRender\(\);[\s\S]*?return id;/,
  'createNode should request a minimap render after node geometry changes',
);

// [R8-stale] 原断言锚定 updateDrag 内的字面量 `node.container.style.left = \`${newX}px\``
// 已过期：updateDrag 重构为 items.forEach 内直接写 node.x/node.y（不再有 newX 中间变量）。
// 意图不变：拖动过程中位置更新后仍触发 requestMinimapRender。
assert.match(
  source,
  /updateDrag\([^)]*\)\s*{(?:(?!\n {2}endDrag\(\)).)*node\.container\.style\.left = `\$\{node\.x\}px`;(?:(?!\n {2}endDrag\(\)).)*this\.requestMinimapRender\(\);/s,
  'updateDrag should request a minimap render during node movement',
);

// ---------------------------------------------------------------------------
// R-24 聚合态（在 main.js 中，Node 下不可 import）—— 保留文本断言
// D2 聚合态把格坐标写进 dataset.nodeId（污染数值型 nodeId 语义）→ 必须改用 data-cell-key；
// D5 阈值无滞回，300 上下抖动会全量重建 DOM → 必须有独立的退出阈值；
// D4 聚合块取格内包围盒并集会被大节点拉进相邻格 → 必须裁剪到格边界；
// D1 写入 is-clustered 却没有 CSS 规则（死类名）→ canvas.html 必须有对应样式；
// D6 任一节点选中就把整格标成选中 → 全选才算 selected，部分选中另给半选态。
// ---------------------------------------------------------------------------
assert.match(
  mainSource,
  /if \(cell\.cluster\) \{\s*\r?\n\s*delete el\.dataset\.nodeId;\s*\r?\n\s*el\.dataset\.cellKey = cell\.key;/,
  'clustered cells must not occupy data-node-id',
);
assert.match(mainSource, /MINIMAP_CLUSTER_EXIT_THRESHOLD/, 'cluster mode needs a hysteresis exit threshold');
assert.match(
  mainSource,
  /cell\.right = Math\.min\(cell\.right, \(col \+ 1\) \* cellSize\);/,
  'cluster block must be clamped inside its own cell',
);
assert.match(mainSource, /cell\.selectedCount === cell\.count/, 'a cluster is selected only when every node in it is selected');
assert.match(mainSource, /partial \? ' is-partial' : ''/, 'partially selected clusters need their own state');
assert.match(htmlSource, /\.minimap-node\.is-partial/, 'is-partial must have a style rule (no dead class names)');
assert.match(htmlSource, /\.minimap-node\.is-clustered/, 'is-clustered must have a style rule (no dead class names)');

console.log('minimap refresh hooks are wired（endDrag/deselectAll/selectNode 行为断言 + 其余文本断言）');
