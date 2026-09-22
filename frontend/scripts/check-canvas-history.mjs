import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createSaveRetryScheduler, SAVE_RETRY_SLOW_DELAY } from '../src/projectSaveRetry.js';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const start = source.indexOf('const CANVAS_HISTORY_LIMIT = 30;');
const end = source.indexOf('\nfunction projectSnapshot()', start);
assert.ok(start >= 0 && end > start, 'canvas history implementation was not found');

const model = { nodes: [], connections: [], restoredSelection: [], minimapRenders: 0, savesScheduled: 0 };
// [D-25] errorHandler.show 探针：记录历史被压缩时给用户的提示（见 context.errorHandler）。
const notices = [];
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
  // [R8-stale] 同理：切片区间内 main.js 创建了「保存失败重试排程器」（projectSaveRetry.js）。
  // 这里注入**真实实现**、只把定时器换成空操作 —— 早先用一个恒返回 false 的替身，
  // 等于让切片里的 scheduleProjectRetry 变成空操作，接线写错也不会报错。
  createSaveRetryScheduler: (options) => createSaveRetryScheduler({
    ...options,
    scheduleTimer: () => ({}),
    cancelTimer: () => {},
  }),
  // onSlowMode 闭包引用：不进沙箱的话，一旦真被触发就是 ReferenceError。
  SAVE_RETRY_SLOW_DELAY,
  // [D-25] 用探针替换空桩：历史被压缩时必须**调用一次** errorHandler.show 告知用户，
  // 且不重复打扰。早先用空桩等于把「有没有提示」这条行为整个测掉了。
  errorHandler: { show: (message, duration) => { notices.push({ message, duration }); } },
  scheduleMinimapRender: () => { model.minimapRenders += 1; },
  // [M2] restoreCanvasHistory 恢复快照后必须**排程一次项目保存**：撤销/重做改变了画布
  // 内容却不落盘时，右下角状态点仍显示「已保存」—— 与 C1 同源的「谎报」问题。
  // 用探针替换空桩，让「撤销后必须排程保存」成为可断言的行为（见下方 savesScheduled 断言），
  // 而不是「某个函数被调到就算过」。
  scheduleProjectSave: () => { model.savesScheduled += 1; },
  console,
});
const implementation = source.slice(start, end);
new vm.Script(`${implementation}\nglobalThis.historyApi = { resetCanvasHistory, captureCanvasHistory, scheduleCanvasHistory, beginCanvasHistoryBatch, endCanvasHistoryBatch, undoCanvas, redoCanvas, budget: CANVAS_HISTORY_BUDGET_CHARS, limit: CANVAS_HISTORY_LIMIT };`).runInContext(context);
const history = context.historyApi;
const reset = () => {
  model.nodes = [];
  model.connections = [];
  model.restoredSelection = [];
  model.savesScheduled = 0;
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
// [M2] 撤销改变了画布内容 → 必须排程保存（否则状态点谎报「已保存」，服务端仍是旧内容）。
assert.ok(model.savesScheduled > 0, 'undo must schedule a project save');
const savesAfterUndo = model.savesScheduled;
assert.equal(history.redoCanvas(), true);
assert.deepEqual(model.nodes, [{ id: 1, type: 'text' }]);
assert.deepEqual(model.connections, [{ fromNodeId: 1, toNodeId: 2 }]);
assert.ok(model.savesScheduled > savesAfterUndo, 'redo must schedule a project save');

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
notices.length = 0;
for (let id = 1; id <= 35; id += 1) {
  model.nodes.push({ id });
  history.captureCanvasHistory();
}
// [D-25] 撤销栈被压缩必须告知用户（此前只进控制台），且只打扰一次。
assert.equal(notices.length, 1, 'capping the undo history must notify the user exactly once');
assert.match(notices[0].message, /撤销/, 'the undo cap notice must describe the undo stack');
for (let id = 36; id <= 38; id += 1) {
  model.nodes.push({ id });
  history.captureCanvasHistory();
}
assert.equal(notices.length, 1, 'the undo cap notice must not repeat while the cap keeps trimming');
let undoCount = 0;
while (history.undoCanvas()) undoCount += 1;
assert.equal(undoCount, 30, 'canvas history must be capped at 30 steps');
assert.equal(model.nodes.length, 8);

reset();
model.nodes = [{ id: 1 }];
history.scheduleCanvasHistory(10);
model.nodes.push({ id: 2 });
history.scheduleCanvasHistory(10);
await new Promise((resolve) => setTimeout(resolve, 20));
history.undoCanvas();
assert.deepEqual(model.nodes, [], 'debounced changes should be grouped into one history step');
assert.ok(model.minimapRenders > 0, 'history restore should refresh the minimap');

// [R-21] 单份快照本身就超预算时，裁剪必须留下它 —— 否则栈被清空，用户点撤销毫无反应
// （且此前没有任何提示）。这里造一份 > CANVAS_HISTORY_BUDGET_CHARS 的快照推进栈，
// 再推一份正常快照触发裁剪，断言撤销仍可用且恢复出来的正是那份大快照。
reset();
const hugePayload = 'x'.repeat(history.budget + 1);
model.nodes = [{ id: 1, payload: hugePayload }];
history.captureCanvasHistory();
model.nodes = [{ id: 2 }];
history.captureCanvasHistory();
assert.equal(history.undoCanvas(), true, 'a single over-budget snapshot must stay on the undo stack');
assert.equal(model.nodes[0].payload.length, hugePayload.length, 'the surviving entry must be the over-budget snapshot');

// [D-25] 重做栈受限时文案必须说「重做」而不是「撤销」：canvasHistoryPush 同时服务两个栈，
// 推 'redo' 时丢的是最早被撤销的那批状态 —— 沿用撤销文案就是错误的数据丢弃告知。
// 构造：撤销栈只留小快照（不会触发撤销侧提示），把超大快照放在「当前状态」，
// 连续撤销两次后重做栈累积 [超大, 小] 超预算 → 裁剪丢弃最早那份。
reset();
notices.length = 0;
model.nodes = [{ id: 1 }];
history.captureCanvasHistory();
model.nodes = [{ id: 2 }];
history.captureCanvasHistory();
model.nodes = [{ id: 3, payload: hugePayload }];
history.captureCanvasHistory();
assert.equal(notices.length, 0, 'filling the small undo stack must not notify');
assert.equal(history.undoCanvas(), true);
assert.equal(history.undoCanvas(), true);
assert.equal(notices.length, 1, 'capping the redo stack must notify the user');
assert.match(notices[0].message, /重做/, 'the redo cap notice must describe the redo stack');
assert.doesNotMatch(notices[0].message, /撤销/, 'the redo cap notice must not talk about the undo stack');

console.log('canvas undo and redo runtime checks passed');
