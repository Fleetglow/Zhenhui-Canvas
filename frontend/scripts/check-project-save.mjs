// 项目保存 / 草稿恢复的**接线**门禁（R-01）。
//
// 为什么单独一个脚本：projectDraftStore.js 与 projectSaveRetry.js 把纯逻辑抽出来之后，
// 单元测试覆盖的是模块自身；而这一批缺陷全都出在 main.js「怎么调用模块」上：
//   - 404 分支先弹「草稿已保留」，又落进通用 catch 再弹一条「将自动重试」，
//     而同一个分支刚把 projectRetryAt 设成 Infinity（永不再试）—— 两条提示自相矛盾；
//   - 退避预算耗尽后 schedule() 返回 false，projectRetryAt 停在已过期的时刻，
//     于是「每次编辑都立刻打后端 + 每次失败都弹一次耗尽提示」；
//   - 写草稿成功时顺手清了「恢复失败次数」，跨会话永远攒不到隔离阈值。
// 这三条都在模块边界之外，只有把 main.js 的这段实现真正跑起来才测得到。
//
// 手法与 check-canvas-history.mjs 相同：取源码片段在 VM 里求值，注入可控的时钟/定时器/
// fetch/localStorage，并注入**真实的** projectDraftStore 与排程器模块。
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import * as projectDraftStore from '../src/projectDraftStore.js';
import { createSaveRetryScheduler, SAVE_RETRY_BASE_DELAY, SAVE_RETRY_LIMIT, SAVE_RETRY_MAX_DELAY, SAVE_RETRY_SLOW_DELAY } from '../src/projectSaveRetry.js';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');

// 片段 A：保存相关的状态与真实排程器；片段 B：草稿读写与 saveProject 整块。
const sliceA = [source.indexOf('const PROJECT_SAVE_DELAY = 300;'), source.indexOf('\nlet canvasHistoryCurrent')];
const sliceB = [source.indexOf('// 草稿读写全部委托给 projectDraftStore'), source.indexOf('\nfunction handleSyncedProjectMessage')];
for (const [start, end] of [sliceA, sliceB]) {
  assert.ok(start >= 0 && end > start, 'project save implementation was not found in main.js');
}
const implementation = `${source.slice(...sliceA)}\n${source.slice(...sliceB)}`;

// ---------------------------------------------------------------------------
// 虚拟时钟：退避链同时用到 Date.now() 和 setTimeout，两者必须走同一个时钟，
// 否则「到点触发」永远等不到（真实时间不会因 fake timer 而前进）。
// ---------------------------------------------------------------------------
const RealDate = Date;
class ControlledDate extends RealDate {
  constructor(...args) {
    super(args.length ? args[0] : clock.now());
  }

  static now() {
    return clock.now();
  }
}
const clock = {
  value: 1700000000000,
  now: () => clock.value,
  set: (value) => { clock.value = value; },
  advance: (ms) => { clock.value += ms; },
};

const timers = {
  seq: 0,
  armed: new Map(),
  setTimeout(fn, delay) {
    this.seq += 1;
    this.armed.set(this.seq, { fn, due: clock.now() + delay, delay });
    return this.seq;
  },
  clearTimeout(id) {
    this.armed.delete(id);
  },
  list() {
    return [...this.armed.values()];
  },
  nextDelay() {
    const [first] = [...this.armed.values()];
    return first ? first.delay : null;
  },
  // 把虚拟时间推到目标点，途中按序触发到期定时器
  async advanceTo(target) {
    for (;;) {
      const due = [...this.armed.entries()].filter(([, timer]) => timer.due <= target).sort((a, b) => a[1].due - b[1].due);
      if (!due.length) break;
      const [id, timer] = due[0];
      this.armed.delete(id);
      clock.set(timer.due);
      timer.fn();
      await drain();
    }
    clock.set(target);
    await drain();
  },
};

// fetch/await 链跑空：被定时器触发的 saveProject 没人 await，靠微任务排空来收敛
async function drain() {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
}

function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

const log = { toasts: [], warns: [], errors: [], fetches: 0, scheduled: 0 };
const model = { snapshot: { nodes: [], connections: [] } };
const storage = createStorage();
let responses = [];
// 让某一次 fetch 悬挂在飞行中（用于验证「在途保存期间的编辑不得被静默丢弃」）。
// 置为对象即代表下一次 fetch 挂起，测试拿到的 release() 放行它。
let fetchGate = null;

// [R-28] 等待在途请求的自旋上限必须由超时推导：写死的小数字会让等待方比在途请求
// 更早放弃，force 路径的调用方会据此误判「保存失败」。
assert.match(
  source,
  /const PROJECT_SAVE_SPIN_LIMIT = Math\.ceil\(PROJECT_SAVE_TIMEOUT \/ 50\) \+ 20;/,
  'spin limit must be derived from PROJECT_SAVE_TIMEOUT',
);

const sandbox = {
  projectDraftStore,
  // 真实排程器，只有时钟与定时器换成沙箱可控版本
  createSaveRetryScheduler: (options) => createSaveRetryScheduler({
    now: clock.now,
    scheduleTimer: (fn, delay) => timers.setTimeout(fn, delay),
    cancelTimer: (id) => timers.clearTimeout(id),
    ...options,
  }),
  Date: ControlledDate,
  // main.js 的 onSlowMode 闭包引用了这个常量：漏注入时，一旦真的进入低频模式就是
  // ReferenceError，重试链当场断掉（本脚本第一个炸点正是它）。
  SAVE_RETRY_SLOW_DELAY,
  setTimeout: (fn, delay) => timers.setTimeout(fn, delay),
  clearTimeout: (id) => timers.clearTimeout(id),
  localStorage: storage,
  state: { projectId: 'p1', projectRevision: 3 },
  CLIENT_ID: 'test-client',
  errorHandler: { show: (message) => { log.toasts.push(message); } },
  projectSnapshot: () => model.snapshot,
  projectDataHash: () => `hash-${model.snapshot.nodes.length}`,
  applyProject: () => {},
  setProjectSaveStatus: () => {},
  scheduleProjectSave: () => {},
  fetch: (_url, options = {}) => {
    log.fetches += 1;
    const next = responses.shift() || { status: 200 };
    const response = {
      ok: next.status < 400,
      status: next.status,
      json: () => Promise.resolve(next.body ?? { revision: 4 }),
    };
    // { hang: true } = 后端挂起：永不 settle，只在 signal 被 abort 时拒绝。
    // 这是 [R-28] 超时保护的唯一测法（真实 fetch 的 abort 语义）。
    if (next.hang) {
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => {
          const error = new Error('模拟超时中止');
          error.name = 'AbortError';
          reject(error);
        });
      });
    }
    if (fetchGate) {
      const gate = fetchGate;
      fetchGate = null;
      return new Promise((resolve) => { gate.release = () => resolve(response); });
    }
    return Promise.resolve(response);
  },
  Blob: class { constructor(parts) { this.size = String(parts?.[0] ?? '').length; } },
  console: {
    log: () => {},
    warn: (...args) => { log.warns.push(args.map(String).join(' ')); },
    error: (...args) => { log.errors.push(args.map(String).join(' ')); },
  },
  crypto: globalThis.crypto,
  // [R-28] saveProject 用 AbortController 给 fetch 加超时；sandbox 不继承宿主的全局，
  // 缺这个桩会让求值直接 ReferenceError。
  AbortController: globalThis.AbortController,
  window: {},
  location: { search: '' },
  URLSearchParams,
  DEFAULT_NODE_WIDTH: 260,
};
vm.createContext(sandbox);
new vm.Script(`${implementation}
globalThis.saveApi = {
  saveProject, stashPendingProject, readPendingProject, clearPendingProject, warnPendingSaveFailure,
  recoverPendingDraft, serializeProject,
};
globalThis.saveState = {
  get ready() { return projectReady; }, set ready(v) { projectReady = v; },
  get retryAt() { return projectRetryAt; }, set retryAt(v) { projectRetryAt = v; },
  get busy() { return projectSaveBusy; }, set busy(v) { projectSaveBusy = v; },
  get failures() { return projectSaveFailures; }, set failures(v) { projectSaveFailures = v; },
  get noticeShown() { return projectSaveNoticeShown; }, set noticeShown(v) { projectSaveNoticeShown = v; },
  get saved() { return lastSavedProject; }, set saved(v) { lastSavedProject = v; },
  get dataHash() { return lastSavedDataHash; }, set dataHash(v) { lastSavedDataHash = v; },
  get dirty() { return projectSaveDirty; }, set dirty(v) { projectSaveDirty = v; },
  get timeout() { return PROJECT_SAVE_TIMEOUT; },
  get retry() { return projectSaveRetry; },
};`).runInContext(sandbox);

const api = sandbox.saveApi;
const saveState = sandbox.saveState;
const draftKey = () => projectDraftStore.draftKey(sandbox.state.projectId);

function reset() {
  log.toasts.length = 0;
  log.warns.length = 0;
  log.errors.length = 0;
  log.fetches = 0;
  responses = [];
  fetchGate = null;
  timers.armed.clear();
  saveState.ready = true;
  saveState.retryAt = 0;
  saveState.busy = false;
  saveState.failures = 0;
  saveState.noticeShown = false;
  saveState.dirty = false;
  saveState.saved = JSON.stringify(model.snapshot);
  saveState.dataHash = 'hash-0';
  saveState.retry.reset();
  sandbox.applyProject = () => {};
  sandbox.projectSnapshot = () => model.snapshot;
}

// 让后端对每一次 PUT 都回同一个失败码（给足一轮完整退避链 + 余量）
const alwaysFail = (status) => { responses = Array.from({ length: 24 }, () => ({ status })); };

// ---------------------------------------------------------------------------
// 1. 404 是终态：只有一条提示，且不承诺不会发生的自动重试
// ---------------------------------------------------------------------------
reset();
responses = [{ status: 404 }];
assert.equal(await api.saveProject(true), false, '404 必须报告为未保存');
assert.equal(log.toasts.length, 1, `404 只能有一条提示，实际 ${log.toasts.length} 条：${JSON.stringify(log.toasts)}`);
assert.match(log.toasts[0], /已不存在/);
assert.ok(!log.toasts.some((message) => message.includes('自动重试')), '终态提示不能同时声称会自动重试');
assert.equal(saveState.retryAt, Infinity, '404 之后应进入不再重试的终态');
assert.equal(timers.list().length, 0, '404 终态不应留下重试定时器');

// 草稿是这条分支存在的理由：服务端项目没了，本地那份可能是唯一副本
reset();
api.stashPendingProject('{"draft":1}');
responses = [{ status: 404 }];
await api.saveProject(true);
assert.equal(storage.getItem(draftKey()), '{"draft":1}', '404 不得删除草稿');

reset();
saveState.retryAt = Infinity;
responses = [{ status: 200 }];
assert.equal(await api.saveProject(true), false, '终态后仍报告未保存');
assert.equal(log.fetches, 0, '终态后不得再发请求');

// ---------------------------------------------------------------------------
// 2. 退避预算耗尽：降频而不是每次编辑都打后端，降频提示只告知一次
// ---------------------------------------------------------------------------
reset();
alwaysFail(503);
saveState.saved = 'stale-snapshot'; // 保证每一次都真的发请求
await api.saveProject();            // 第 1 次尝试失败，之后全部由排程器自驱
const waits = [];
for (let round = 1; round <= SAVE_RETRY_LIMIT + 2; round += 1) {
  const delay = timers.nextDelay();
  assert.notEqual(delay, null, `第 ${round} 轮失败后必须留一个在途排程（失败的那一次自己续链）`);
  assert.ok(saveState.retryAt > clock.now(), '退避窗口必须向前推进，否则每次编辑都会立刻打后端');
  waits.push(delay);
  await timers.advanceTo(clock.now() + delay); // 到点：排程器发起下一次尝试
}
assert.deepEqual(waits.slice(0, 4), [SAVE_RETRY_BASE_DELAY, SAVE_RETRY_BASE_DELAY * 2, SAVE_RETRY_BASE_DELAY * 4, SAVE_RETRY_BASE_DELAY * 8], '爆发期按指数退避');
assert.ok(waits.slice(0, SAVE_RETRY_LIMIT).every((delay) => delay <= SAVE_RETRY_MAX_DELAY), '爆发期内不得超过退避上限');
assert.ok(waits.slice(SAVE_RETRY_LIMIT).every((delay) => delay === SAVE_RETRY_SLOW_DELAY), `预算用完后应稳定在低频间隔（实际 ${waits.slice(SAVE_RETRY_LIMIT)}）`);
assert.equal(log.fetches, SAVE_RETRY_LIMIT + 3, '排程到点必须真的再试一次');
const slowNotices = log.toasts.filter((message) => message.includes('低频'));
assert.equal(slowNotices.length, 1, `降频提示只能出现一次，实际 ${slowNotices.length} 条`);
assert.ok(saveState.noticeShown, '连续失败到阈值必须提示过');

// 退避窗口内的编辑触发不得再打后端
const fetchesAtWindow = log.fetches;
assert.equal(await api.saveProject(), false);
assert.equal(log.fetches, fetchesAtWindow, '退避窗口内不应发出请求');

// 成功一次后，下一次失败重新从基础退避算起
reset();
responses = [{ status: 200 }];
saveState.saved = 'stale-snapshot';
assert.equal(await api.saveProject(), true);
alwaysFail(503);
saveState.saved = 'stale-snapshot';
await api.saveProject();
assert.equal(timers.nextDelay(), SAVE_RETRY_BASE_DELAY, '成功之后退避重新从第一次算起');

// ---------------------------------------------------------------------------
// 3. 草稿恢复失败计数跨会话累计：写草稿不得顺手清计数
// ---------------------------------------------------------------------------
reset();
storage.setItem(draftKey(), '{"broken":');
saveState.saved = 'server-snapshot';
for (let round = 1; round <= projectDraftStore.RESTORE_ATTEMPT_LIMIT; round += 1) {
  log.toasts.length = 0;
  await api.recoverPendingDraft();
  assert.equal(
    projectDraftStore.readRestoreAttempts(storage, 'p1'),
    round,
    `第 ${round} 轮恢复失败的计数必须留住（写草稿顺手清零的话，隔离永远触发不了）`,
  );
  if (round === projectDraftStore.RESTORE_ATTEMPT_LIMIT) break;
  // 模拟用户在这期间关了一次页面：草稿被重新写回本地，但计数不能跟着复位
  api.stashPendingProject(`{"attempt":${round}}`);
  storage.setItem(draftKey(), '{"broken":'); // 坏草稿仍是那份坏内容
}
assert.equal(projectDraftStore.readDraft(storage, 'p1'), null, '达上限后原草稿应被移出，不再每次启动静默重放');
assert.equal(storage.getItem(projectDraftStore.corruptDraftKey('p1')), '{"broken":', '隔离副本必须保留数据');

// 隔离后再进项目：原键已空，不再重放、也不再播报
log.toasts.length = 0;
await api.recoverPendingDraft();
assert.equal(log.toasts.length, 0, '隔离后不应继续重放');

// 恢复成功写回服务器后：草稿、计数、隔离副本一起回收
reset();
storage.setItem(projectDraftStore.corruptDraftKey('p1'), '{"old":1}');
projectDraftStore.bumpRestoreAttempts(storage, 'p1');
storage.setItem(draftKey(), JSON.stringify(model.snapshot));
responses = [{ status: 200 }];
saveState.saved = 'stale-snapshot';
await api.recoverPendingDraft();
assert.equal(projectDraftStore.readRestoreAttempts(storage, 'p1'), 0, '恢复成功后计数归零');
assert.equal(storage.getItem(projectDraftStore.corruptDraftKey('p1')), null, '本项目已安全写回，隔离副本应回收');
assert.equal(projectDraftStore.readDraft(storage, 'p1'), null, '草稿写回服务器后才可以删');

// 应用失败（内容合法但结构不对）计入同一套计数
reset();
sandbox.applyProject = () => { throw new Error('模拟应用草稿结构不合法'); };
storage.setItem(draftKey(), '{"nodes":"not-an-array"}');
saveState.saved = 'server-snapshot';
await api.recoverPendingDraft();
assert.equal(projectDraftStore.readRestoreAttempts(storage, 'p1'), 1, '应用失败与解析失败共用一套计数');
assert.ok(log.toasts.some((message) => message.includes('恢复失败')), '应用失败必须可见');

// ---------------------------------------------------------------------------
// 4. 序列化失败不能把重试链炸断
// ---------------------------------------------------------------------------
reset();
const circular = { name: 'canvas' };
circular.self = circular;
sandbox.projectSnapshot = () => circular;
assert.equal(await api.saveProject(true), false, '序列化失败必须报告为未保存');
assert.equal(api.serializeProject().ok, false);
assert.ok(log.toasts.some((message) => message.includes('序列化')), '序列化失败必须可见');
assert.equal(timers.list().length, 1, '序列化失败也要续上重试链');
assert.equal(log.fetches, 0, '序列化失败时不该发出请求');

// ---------------------------------------------------------------------------
// 5. 关闭时缓存草稿失败：标记是会话级事实，下一次启动无论开哪个项目都要提示到
// ---------------------------------------------------------------------------
reset();
const quotaFull = { getItem: () => null, setItem: () => { throw new Error('模拟配额超限'); }, removeItem: () => {} };
// 真实模块用 Node 全局 console 记日志，内容含 "Error:" 字样会被聚合器的输出扫描误判，
// 这里把这段日志收进来而不是让它进 stdout/stderr。
const moduleLogs = [];
const realWarn = console.warn;
const realError = console.error;
console.warn = (...args) => { moduleLogs.push(args.map(String).join(' ')); };
console.error = (...args) => { moduleLogs.push(args.map(String).join(' ')); };
sandbox.localStorage = quotaFull;
assert.equal(api.stashPendingProject('{"draft":1}'), false);
sandbox.localStorage = storage;
console.warn = realWarn;
console.error = realError;
assert.ok(moduleLogs.some((line) => line.includes('写入本地缓存失败')), '写不进本地必须留下可查日志');
projectDraftStore.markStashFailure(storage, 1700000000000);
// 下次启动打开的是另一个项目：全局标记仍要提示到（按项目分键时这里会静默）
sandbox.state.projectId = 'another-project';
api.warnPendingSaveFailure();
assert.equal(log.toasts.length, 1, `换项目后必须仍能提示，实际 ${log.toasts.length} 条`);
assert.match(log.toasts[0], /未能缓存/);
assert.equal(projectDraftStore.takeStashFailure(storage), null, '提示过就清除，不能每次启动都弹');
sandbox.state.projectId = 'p1';

// ---------------------------------------------------------------------------
// 6. 成功保存：草稿被清，退避与提示标记一起复位
// ---------------------------------------------------------------------------
reset();
saveState.retryAt = clock.now() + 60000;
saveState.failures = 4;
saveState.noticeShown = true;
api.stashPendingProject('{"draft":1}');
responses = [{ status: 200 }];
saveState.saved = 'stale-snapshot';
assert.equal(await api.saveProject(true), true, 'force 保存不受退避窗口阻挡');
assert.equal(projectDraftStore.readDraft(storage, 'p1'), null, '保存成功后草稿应被清除');
assert.equal(saveState.retryAt, 0, '成功后退避窗口复位');
assert.equal(saveState.failures, 0);
assert.equal(saveState.noticeShown, false, '提示标记随成功复位');
assert.equal(timers.list().length, 0, '成功后不得留下在途重试');

// ---------------------------------------------------------------------------
// 7. [P0-3] 在途保存期间发生的编辑不得被静默丢弃：记 dirty，本次结束后补一次排程
// ---------------------------------------------------------------------------
reset();
log.scheduled = 0;
sandbox.scheduleProjectSave = () => { log.scheduled += 1; };
model.snapshot = { nodes: [], connections: [] };
saveState.saved = 'stale-snapshot';
responses = [{ status: 200 }];
const gate = {};
fetchGate = gate; // fetch 内部会把 fetchGate 置空，这里保留对象本身以便放行
const inFlight = api.saveProject(true); // force 路径：进入飞行中并挂在 fetch 上
await drain();
assert.equal(saveState.busy, true, '请求应处于在途状态');
assert.equal(await api.saveProject(), false, '在途期间的非 force 保存应立即返回 false');
assert.equal(saveState.dirty, true, '被 busy 挡下的改动必须留下 dirty 标记，否则要等下一次编辑才可能落盘');
gate.release();
assert.equal(await inFlight, true, '放行后在途保存应成功');
await drain();
assert.equal(saveState.dirty, false, '补一次排程后 dirty 必须被消费');
assert.ok(log.scheduled >= 1, '在途保存结束后必须补一次保存排程');
sandbox.scheduleProjectSave = () => {};

// ---------------------------------------------------------------------------
// 8. [R-28] 后端挂起：超时 abort 把「永不返回」变成一次可重试的失败
// ---------------------------------------------------------------------------
reset();
responses = [{ hang: true }];
saveState.saved = 'stale-snapshot';
saveState.failures = projectDraftStore.SAVE_NOTICE_AFTER - 1; // 这一次失败即达提示阈值
const hung = api.saveProject(true);
await drain();
assert.equal(saveState.busy, true, '请求在途时 busy 必须为 true');
await timers.advanceTo(clock.now() + saveState.timeout);
assert.equal(await hung, false, '超时必须报告为未保存');
assert.equal(saveState.busy, false, '超时后 projectSaveBusy 必须复位，否则等待在途请求的调用方会一直自旋');
assert.ok(log.toasts.some((message) => message.includes('请求超时')), `超时提示必须可见：${JSON.stringify(log.toasts)}`);
assert.equal(log.toasts.filter((message) => message.includes('未写入')).length, 0, '超时 ≠ 未写入：不得给出绝对表述');
assert.ok(timers.list().length >= 1, '超时后必须自己续上重试链');

// ---------------------------------------------------------------------------
// 9. [R-18] 在途期间的编辑不得被记成「已落盘」：哈希按**发送时**快照记账
// ---------------------------------------------------------------------------
reset();
log.scheduled = 0;
sandbox.scheduleProjectSave = () => { log.scheduled += 1; };
model.snapshot = { nodes: [], connections: [] };
saveState.saved = 'stale-snapshot';
responses = [{ status: 200 }];
const flightGate = {};
fetchGate = flightGate;
const flight = api.saveProject(true);
await drain();
model.snapshot = { nodes: [1, 2], connections: [] }; // 在途期间画布又变了
flightGate.release();
assert.equal(await flight, true, '放行后应成功');
await drain();
assert.equal(saveState.dataHash, 'hash-0', 'lastSavedDataHash 必须是**发送时**快照的指纹，不能取响应时刻的哈希');
assert.ok(log.scheduled >= 1, '在途期间的改动必须触发补存，而不是谎报「已保存」');
sandbox.scheduleProjectSave = () => {};

console.log('check-project-save: OK（404 终态单提示、耗尽转低频不断链、草稿计次跨会话累计、序列化失败可见、在途改动不丢、超时可恢复、发送时哈希）');
