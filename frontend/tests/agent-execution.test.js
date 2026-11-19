import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentPanel } from '../src/AgentPanel.js';

globalThis.window ||= {};
function fixture({ save = true, reportError = false } = {}) {
  const panel = Object.create(AgentPanel.prototype);
  const message = { id: 'm', content: '', status: 'planned', images: [], results: [], refs: {}, baselines: {}, operations: [], agentJobId: 'job', agentRequest: { protocolVersion: 3, projectId: 'p' } };
  const session = { id: 's', messages: [message] };
  const calls = { executed: [], reports: [], saved: [], cancelled: [] };
  panel.state = { projectId: 'p', activeAgentSessionId: 's', agentSessions: [session], nodeManager: { serializeNodes: () => [] }, saveProject: async (...args) => { calls.saved.push(args); return save; } };
  panel.busySessions = new Set(); panel.resumingMessages = new Set(); panel.controllers = new Map();
  panel.activeGenerationIds = new Map(); panel.backgroundJobs = new Map(); panel.settings = {};
  panel.render = panel.persist = panel.startExecutionClock = panel.stopExecutionClock = () => {};
  panel.setBusy = (id, busy) => busy ? panel.busySessions.add(id) : panel.busySessions.delete(id);
  panel.assertFresh = () => {};
  panel.orderedModels = () => [{ model: 'test', platformId: 'test' }];
  panel.authorizeAgentOperation = async (_, operation) => ({ operation, executionId: `exec-${operation.operationId}` });
  panel.executeOperation = async (operation) => { calls.executed.push(operation.operationId); return { changed: true, images: [{ id: operation.operationId, url: '/image.png' }] }; };
  panel.reportAgentOperation = async (_, operation, executionId, success, result) => {
    calls.reports.push({ operationId: operation.operationId, executionId, success, result });
    if (reportError) throw new Error('offline');
  };
  panel.cancelJobRequest = async (...args) => calls.cancelled.push(args);
  return { panel, message, session, calls };
}
const operation = (id, tool = 'create_node') => ({ operationId: id, tool, args: {} });

function element(tag) {
  return {
    tag, children: [], dataset: {}, className: '',
    get classList() {
      return { add: (...tokens) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...tokens])].join(' '); } };
    },
    get childElementCount() { return this.children.length; },
    append(...items) { this.children.push(...items); },
    appendChild(item) { this.children.push(item); return item; },
    replaceChildren(...items) { this.children = items; },
    querySelectorAll(selector) {
      assert.equal(selector, ':scope > .agent-execution-step');
      return this.children.filter(child => child.className?.split(' ').includes('agent-execution-step'));
    },
  };
}
test('step details use operation IDs, human labels, measured elapsed, and safe text', () => {
  const old = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const { panel, message } = fixture();
    message.operations = [operation('a'), operation('b', 'update_node'), operation('a')];
    message.operations[0].args = { text: '<script>bad</script>' };
    message.results = [{ operationId: 'b', tool: 'update_node', success: false, elapsedMs: 1200, errorMessage: 'failed' }, { operationId: 'a', tool: 'create_node', success: true, elapsedMs: 2400 }];
    const steps = panel.renderExecutionSteps(message);
    assert.equal(steps.children.length, 2);
    assert.equal(steps.children[0].open, false);
    assert.match(steps.children[0].children[0].textContent, /创建节点.*2\.4s/);
    assert.equal(steps.children[1].open, true);
    assert.match(steps.children[0].children[1].textContent, /<script>bad<\/script>/);
    assert.equal(steps.children[0].children[1].innerHTML, undefined);
    message.results = [];
    assert.equal(panel.renderExecutionSteps(message).children[0].open, true);
  } finally { globalThis.document = old; }
});

test('save false keeps actual result and image, pauses without success receipt or cancellation', async () => {
  const { panel, message, calls } = fixture({ save: false });
  await panel.execute(message, [operation('one')]);
  assert.equal(message.status, 'sync_pending');
  assert.equal(message.results.length, 1); assert.equal(message.images.length, 1);
  assert.equal(calls.reports.length, 0); assert.equal(calls.cancelled.length, 0);
  assert.equal(message.pendingSync[0].executionId, 'exec-one');
  assert.equal(message.pendingSync[0].phase, 'save');
  assert.deepEqual(calls.saved[0], [true, { preserveOnConflict: true }]);
});

test('lost receipt retries same execution and exact result, never repeats tool or authorization', async () => {
  const { panel, message, calls } = fixture({ reportError: true });
  await panel.execute(message, [operation('one')]);
  assert.equal(message.status, 'sync_pending');
  assert.equal(message.images.length, 1); assert.equal(calls.cancelled.length, 0);
  const first = calls.reports[0];
  panel.reportAgentOperation = async (_, op, executionId, success, result) => calls.reports.push({ operationId: op.operationId, executionId, success, result });
  await panel.syncOperationResults(message);
  assert.deepEqual(calls.executed, ['one']); assert.deepEqual(calls.reports[1], first);
  assert.equal(message.pendingSync.length, 0); assert.equal(message.executingOperation, undefined);
});

test('parallel partial failure collects all results and successful images before first receipt fails', async () => {
  const { panel, message, calls } = fixture({ reportError: true });
  panel.executeOperation = async (op) => {
    calls.executed.push(op.operationId);
    if (op.operationId === 'two') throw new Error('generation failed');
    return { images: [{ id: op.operationId, url: '/image.png' }] };
  };
  await panel.execute(message, ['one', 'two', 'three'].map(id => operation(id, 'generate_images')));
  assert.equal(message.results.length, 3); assert.equal(message.images.length, 2);
  assert.equal(message.results.filter(item => !item.success).length, 1);
  assert.equal(message.pendingSync.length, 3); assert.equal(calls.cancelled.length, 0);
});

test('refresh complete ledger only syncs; old execution marker without result stays blocked', async () => {
  const { panel, message, session } = fixture();
  message.status = 'sync_pending'; message.executingOperation = { operationId: 'one', executionId: 'exec-one' };
  message.pendingSync = [{ operation: operation('one'), executionId: 'exec-one', success: true, result: {}, phase: 'save' }];
  const legacy = { id: 'legacy', status: 'executing', content: '', agentRequest: { protocolVersion: 3 }, executingOperation: { executionId: 'unknown' } };
  session.messages.push(legacy);
  const resumed = [];
  panel.retryOperationSync = async (s, m) => resumed.push(m.id);
  panel.resumeTasks();
  assert.deepEqual(resumed, ['m']); assert.equal(legacy.status, 'error');
});

test('pending synchronization blocks execute entry and further model polling', async () => {
  const { panel, message, session, calls } = fixture({ save: false });
  message.pendingSync = [{ executionId: 'original' }]; message.status = 'sync_pending';
  await panel.execute(message, [operation('new')]);
  assert.equal(calls.executed.length, 0);
  let polls = 0;
  panel.pollAgentJob = async () => { polls++; return { step: 1, operations: [] }; };
  await panel.runAgentLoop(session, message, message.agentRequest, new AbortController(), false);
  assert.equal(polls, 0);
});

test('save snapshots include unexecuted remainder; sync retry leaves it for explicit approval', async () => {
  const { panel, message, calls, session } = fixture({ save: false });
  let snapshot;
  panel.state.saveProject = async () => { snapshot ||= JSON.parse(JSON.stringify(message)); return false; };
  await panel.execute(message, [operation('one'), operation('two')]);
  assert.deepEqual(calls.executed, ['one']);
  assert.equal(snapshot.pendingOperations[0]?.operationId, 'two');
  panel.state.saveProject = async () => true;
  await panel.retryOperationSync(session, message);
  assert.equal(message.status, 'pending'); assert.deepEqual(calls.executed, ['one']);
});

test('only literal true confirms saving, normal success reports after actual result is retained', async () => {
  const { panel, message, calls } = fixture({ save: undefined });
  panel.state.saveProject = async () => undefined;
  await panel.execute(message, [operation('one')]);
  assert.equal(calls.reports.length, 0);
  panel.state.saveProject = async () => {
    assert.equal(message.results.length, 1); assert.equal(message.images.length, 1);
    return true;
  };
  await panel.syncOperationResults(message);
  assert.equal(calls.reports.length, 1);
});

test('partial ledger after refresh cannot claim all execution markers confirmed', () => {
  const { panel, message } = fixture();
  message.status = 'sync_pending';
  message.executingOperation = [{ executionId: 'exec-one' }, { executionId: 'exec-two' }];
  message.pendingSync = [{ operation: operation('one'), executionId: 'exec-one', success: true, result: {}, phase: 'save' }];
  let retries = 0; panel.retryOperationSync = () => { retries++; };
  panel.resumeTasks();
  assert.equal(retries, 0); assert.equal(message.status, 'error');
});

test('stop during saving retains result but sends no receipt and refresh never resumes it', async () => {
  const { panel, message, calls } = fixture();
  let finishSave;
  panel.state.saveProject = () => finishSave ? Promise.resolve(true) : new Promise(resolve => { finishSave = resolve; });
  panel.session = () => panel.state.agentSessions[0];
  const running = panel.execute(message, [operation('one')]);
  while (!finishSave) await new Promise(resolve => setImmediate(resolve));
  panel.stop();
  finishSave(true);
  await running;
  assert.equal(message.syncStopped, true);
  assert.equal(message.status, 'stopped');
  assert.equal(calls.reports.length, 0);
  let resumed = 0; panel.retryOperationSync = () => { resumed++; };
  panel.resumeTasks(); assert.equal(resumed, 0);
});

test('recoverable single-image partial failure keeps image, reports detail and does not fail the whole round', async () => {
  const { panel, message, calls } = fixture();
  panel.executeOperation = async () => ({ images: [{ id: 'retained', url: '/image.png' }], failed: [{ reason: 'one output failed' }] });
  await panel.execute(message, [operation('one', 'generate_images')]);
  assert.equal(message.images.length, 1);
  // 契约变更：整体成功以「是否产出图片」为主，failed 明细只作附加，不再把部分成功判成整体失败。
  assert.equal(message.results[0].success, true);
  assert.equal(message.results[0].errorMessage, 'one output failed');
  assert.equal(calls.reports[0].success, true);
  assert.equal(calls.cancelled.length, 0);
  assert.match(message.content, /部分图片生成失败/);
});

test('pending recovery retains destructive tail and baseline without executing or approving it', async () => {
  const { panel, message, calls, session } = fixture({ save: false });
  const risky = { operationId: 'delete', tool: 'delete_nodes', args: { nodeIds: [7] } };
  panel.state.nodeManager.serializeNodes = () => [{ id: 7, text: 'original' }];
  panel.revealMessage = async () => {};
  let snapshot;
  panel.state.saveProject = async () => { snapshot ||= JSON.parse(JSON.stringify(message)); return false; };
  await panel.applyAgentPayload(session, message, { operations: [operation('one'), risky] }, new AbortController().signal);
  assert.deepEqual(calls.executed, ['one']);
  assert.equal(message.pendingOperations[0].operationId, 'delete');
  assert.equal(snapshot.pendingOperations[0].operationId, 'delete');
  assert.equal(JSON.parse(message.baselines[7]).text, 'original');
});

test('already confirmed applied step waits for next server round without replay', async () => {
  const { panel, message, session, calls } = fixture();
  message.appliedStep = 1;
  message.results = [{ operationId: 'one', success: true }];
  let polls = 0, waits = 0;
  panel.pollAgentJob = async () => (++polls === 1
    ? { step: 1, operations: [operation('one')], jobStatus: 'running' }
    : { step: 1, operations: [operation('one')], jobStatus: 'success' });
  panel.waitForNextPoll = async () => { waits++; };
  await panel.runAgentLoop(session, message, message.agentRequest, new AbortController(), false);
  assert.equal(polls, 2); assert.equal(waits, 1);
  assert.equal(message.status, 'complete'); assert.equal(calls.executed.length, 0);
});

test('legacy ambiguous results stay unconfirmed instead of matching operation index', () => {
  const old = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const { panel, message } = fixture();
    message.operations = [{ tool: 'create_node' }, { tool: 'create_node' }];
    message.results = [{ tool: 'create_node', success: true }];
    const steps = panel.renderExecutionSteps(message);
    assert.equal(steps.children.length, 2);
    for (const step of steps.children) {
      assert.match(step.children[0].textContent, /结果未确认/);
      assert.equal(step.open, true);
    }
  } finally { globalThis.document = old; }
});

test('project change and explicit stop cannot submit saved pending receipts', async () => {
  const { panel, message, calls } = fixture({ save: false });
  await panel.execute(message, [operation('one')]);
  panel.state.projectId = 'other';
  assert.equal(await panel.syncOperationResults(message), false);
  assert.equal(calls.reports.length, 0);
  panel.state.projectId = 'p'; panel.session = () => panel.state.agentSessions[0];
  panel.stop();
  assert.equal(message.status, 'stopped'); assert.equal(message.pendingSync.length, 1);
});

function modelTimingSummary(panel, session) {
  panel.session = () => session;
  panel.messagesEl = element('div');
  panel.platformName = () => '测试平台';
  panel.renderMessages();
  return panel.messagesEl.children[0].children.find(child => child.className === 'agent-thinking-complete')?.textContent;
}

test('model request total excludes user waiting and tools across repeated payloads and reload', async () => {
  const old = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const { panel, message, session } = fixture();
    message.createdAt = Date.now() - 600000;
    message.activity = [
      { type: 'model_attempt', jobId: 'job', at: 1 },
      { type: 'model_failed', jobId: 'job', at: 2, elapsedMs: 1000 },
      { type: 'model_switch', jobId: 'job', at: 2 },
      { type: 'model_selected', jobId: 'job', at: 4.5, elapsedMs: 2500 },
      { type: 'operation', at: 5, elapsedMs: 120000 },
    ];
    panel.revealMessage = async () => {};
    const payload = { operations: [], reply: '公开回答', model: { platformId: 'test', model: 'test' } };
    await panel.applyAgentPayload(session, message, payload, new AbortController().signal);
    assert.equal(modelTimingSummary(panel, session), '模型请求累计耗时 · 3.5s');
    message.activity.push(
      { type: 'user_answer', at: 400 },
      { type: 'model_attempt', jobId: 'job', at: 400 },
      { type: 'model_selected', jobId: 'job', at: 403, elapsedMs: 3000 },
    );
    await panel.applyAgentPayload(session, message, payload, new AbortController().signal);
    assert.equal(modelTimingSummary(panel, session), '模型请求累计耗时 · 6.5s');
    await panel.applyAgentPayload(session, message, payload, new AbortController().signal);
    assert.equal(modelTimingSummary(panel, JSON.parse(JSON.stringify(session))), '模型请求累计耗时 · 6.5s');
  } finally { globalThis.document = old; }
});

test('legacy message age is not displayed as model request time without measured events', () => {
  const old = globalThis.document;
  globalThis.document = { createElement: element };
  try {
    const { panel, message, session } = fixture();
    message.status = 'complete';
    message.thinkingMs = 600000;
    assert.equal(modelTimingSummary(panel, session), undefined);
    message.activity = [
      { type: 'model_selected', elapsedMs: -1 },
      { type: 'model_failed', elapsedMs: null },
      { type: 'model_selected', elapsedMs: Infinity },
    ];
    assert.equal(modelTimingSummary(panel, session), undefined);
    message.activity.push({ type: 'model_selected', elapsedMs: 0 });
    assert.equal(modelTimingSummary(panel, session), '模型请求累计耗时 · 0.0s');
  } finally { globalThis.document = old; }
});
