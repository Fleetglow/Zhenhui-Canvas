import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const start = source.indexOf('const CANVAS_HISTORY_LIMIT = 30;');
const end = source.indexOf('\nfunction projectSnapshot()', start);
assert.ok(start >= 0 && end > start, 'canvas history implementation was not found');

const model = { nodes: [], connections: [], restoredSelection: [], minimapRenders: 0 };
const clone = (value) => JSON.parse(JSON.stringify(value));
const state = {
  nodeManager: {
    selectedIds: new Set(),
    serializeNodes: () => clone(model.nodes),
    finishTextEditing: () => {},
    restoreNodes: (nodes) => { model.nodes = clone(nodes); },
    restoreSelection(ids) {
      const existing = new Set(model.nodes.map((node) => node.id));
      model.restoredSelection = ids.filter((id) => existing.has(id));
      this.selectedIds = new Set(model.restoredSelection);
    },
    // [R8-stale] main.js 的 restoreCanvasHistory 在恢复快照后调用
    // state.nodeManager?.resumeGenerations()（续接被历史回滚中断的生成任务），
    // sandbox stub 需提供该方法 —— 属脚手架缺 stub，不是产品缺陷。
    resumeGenerations: () => {},
  },
  connectionManager: {
    serializeConnections: () => clone(model.connections),
    restoreConnections: (connections) => { model.connections = clone(connections); },
  },
};

const context = vm.createContext({
  state,
  setTimeout,
  clearTimeout,
  // [R8-stale] main.js:176 新增 `window.playSuccessSound = ...`（成功音效），
  // 落在本脚本的 VM 切片区间内，sandbox 需提供 window 全局才能执行该赋值。
  // 这是测试脚手架缺 global，不是产品缺陷；window 仅被赋值，空对象即可。
  window: {},
  // [R8-stale] 同理：切片区间内 main.js:174 的 CLIENT_ID 使用 crypto.randomUUID，
  // sandbox 需提供 Node 22 自带的 WebCrypto 全局。
  crypto,
  scheduleMinimapRender: () => { model.minimapRenders += 1; },
  console,
});
const implementation = source.slice(start, end);
new vm.Script(`${implementation}\nglobalThis.historyApi = { resetCanvasHistory, captureCanvasHistory, scheduleCanvasHistory, beginCanvasHistoryBatch, endCanvasHistoryBatch, undoCanvas, redoCanvas };`).runInContext(context);
const history = context.historyApi;
const reset = () => {
  model.nodes = [];
  model.connections = [];
  model.restoredSelection = [];
  state.nodeManager.selectedIds = new Set();
  history.resetCanvasHistory();
};

reset();
model.nodes = [{ id: 1, type: 'text' }];
model.connections = [{ fromNodeId: 1, toNodeId: 2 }];
history.captureCanvasHistory();
assert.equal(history.undoCanvas(), true);
assert.deepEqual(model.nodes, []);
assert.deepEqual(model.connections, []);
assert.equal(history.redoCanvas(), true);
assert.deepEqual(model.nodes, [{ id: 1, type: 'text' }]);
assert.deepEqual(model.connections, [{ fromNodeId: 1, toNodeId: 2 }]);

reset();
model.nodes = [{ id: 1 }];
history.captureCanvasHistory();
history.undoCanvas();
model.nodes = [{ id: 2 }];
history.captureCanvasHistory();
assert.equal(history.redoCanvas(), false, 'a new operation after undo must clear redo');
assert.deepEqual(model.nodes, [{ id: 2 }]);

reset();
history.beginCanvasHistoryBatch();
model.nodes = [{ id: 1 }];
history.scheduleCanvasHistory();
model.nodes.push({ id: 2 });
history.scheduleCanvasHistory();
assert.equal(history.undoCanvas(), true, 'undo during an async batch should be queued');
history.endCanvasHistoryBatch();
await new Promise((resolve) => setTimeout(resolve, 10));
assert.deepEqual(model.nodes, [], 'queued undo must remove the whole async batch');

reset();
model.nodes = [{ id: 1 }];
history.captureCanvasHistory();
state.nodeManager.selectedIds = new Set([1, 2]);
model.nodes.push({ id: 2 });
history.captureCanvasHistory();
history.undoCanvas();
assert.deepEqual([...model.restoredSelection], [1], 'only selected nodes that still exist should remain selected');

reset();
for (let id = 1; id <= 35; id += 1) {
  model.nodes.push({ id });
  history.captureCanvasHistory();
}
let undoCount = 0;
while (history.undoCanvas()) undoCount += 1;
assert.equal(undoCount, 30, 'canvas history must be capped at 30 steps');
assert.equal(model.nodes.length, 5);

reset();
model.nodes = [{ id: 1 }];
history.scheduleCanvasHistory(10);
model.nodes.push({ id: 2 });
history.scheduleCanvasHistory(10);
await new Promise((resolve) => setTimeout(resolve, 20));
history.undoCanvas();
assert.deepEqual(model.nodes, [], 'debounced changes should be grouped into one history step');
assert.ok(model.minimapRenders > 0, 'history restore should refresh the minimap');

console.log('canvas undo and redo runtime checks passed');
