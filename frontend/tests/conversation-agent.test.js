import test from 'node:test';
import assert from 'node:assert/strict';
import { createConversationStore } from '../src/conversation-store.js';
import { ConversationAgent } from '../src/ConversationAgent.js';
import { AgentCore } from '../src/AgentCore.js';

const clone = value => structuredClone(value);
const tick = () => new Promise(resolve => setImmediate(resolve));
const options = { mode: 'agent', prompt: '画图', textPlatformId: 'text', textModel: 't', imagePlatformId: 'image', imageModel: 'i', count: 2 };
const operation = { operationId: 'op', tool: 'generate_images', args: { prompt: 'poster', count: 2 } };
function fixture({ saveFails = () => false, authorizeFails = false, receiptFails = false, operations = [operation], imageReply, beforeSave, waitingQuestion = false } = {}) {
  let document = { id: 'conversation', revision: 0, messages: [], generationLogs: [], attachments: [], jobIds: [], draft: {} };
  const calls = [], errors = [], states = new Map();
  const old = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET', body = init.body && JSON.parse(init.body);
    calls.push({ url, method, body, signal: init.signal, saved: clone(document) });
    let value;
    if (url === '/api/conversations/conversation') {
      if (method === 'PUT') {
        if (saveFails(body)) throw new Error('save offline');
        assert.equal(body.revision, document.revision);
        beforeSave?.(document, body);
        document = { ...document, ...body, revision: document.revision + 1 };
      }
      value = document;
    } else {
      const match = url.match(/\/jobs\/([^/]+)(.*)/);
      assert.ok(match, url);
      const [, jobId, suffix] = match;
      const kind = url.includes('/agent/') ? 'agent' : 'image';
      if (method === 'DELETE') value = { jobId, conversationId: document.id, status: 'cancelled' };
      else if (suffix === '/operations') {
        if (authorizeFails) throw new Error('permit lost');
        value = { ok: true, executionId: `exec${body.operationId === 'op' ? '' : body.operationId}`, operation: (({ tool, args }) => ({ tool, args }))(operations.find(item => item.operationId === body.operationId)) };
      } else if (suffix === '/answer') {
        waitingQuestion = false;
        states.set(jobId, 'success'); value = { ok: true };
      } else if (suffix === '/operations/result') {
        if (receiptFails) throw new Error('receipt lost');
        states.set(jobId, 'success'); value = { ok: true };
      } else if (kind === 'image') {
        value = imageReply ? await imageReply({ jobId, method, body, signal: init.signal }) : { jobId, conversationId: document.id, status: 'success', images: [{ id: jobId, url: `/api/conversations/conversation/assets/output/${jobId}.png` }] };
      } else value = { jobId, conversationId: document.id, protocolVersion: 3, status: waitingQuestion ? 'waiting_user' : states.get(jobId) || 'waiting_client', step: waitingQuestion ? 1 : 2, result: { reply: '计划', operations: waitingQuestion ? [{ operationId: 'question', tool: 'ask_user', args: { question: '什么颜色？' } }] : states.has(jobId) ? [] : operations } };
    }
    return { ok: true, status: 200, json: async () => clone(value) };
  };
  const store = createConversationStore({ onError: error => errors.push(error.message) });
  return { store, calls, errors, get document() { return document; },
    async settle(predicate) { for (let i = 0; i < 100; i++) { if (predicate()) return; await tick(); } assert.fail('runner did not settle'); },
    changeDocument(change) { change(document); },
    allowReceipt() { receiptFails = false; },
    finishParent(id) { states.set(id, 'success'); },
    cleanup() { store.dispose(); globalThis.fetch = old; } };
}

for (const withReceipt of [false, true]) {
  test(`recovery stays GET-only after ${withReceipt ? 'old receipt then new operation' : 'generating then waiting_client'}`, async () => {
    const f = fixture();
    const controller = new AbortController();
    const entry = { operation, executionId: 'old-exec', success: false, result: { images: [], failed: [{ index: 0, reason: 'confirmed failure' }] }, phase: 'receipt' };
    let task = { options, request: { protocolVersion: 3 }, ...(withReceipt ? { pendingSync: [entry], executingOperation: [{ operationId: 'op', executionId: 'old-exec' }] } : {}) };
    const requests = [];
    let reads = 0;
    const host = {
      metadata: () => task, live: () => !controller.signal.aborted, check() {}, previousImages: () => [],
      serialize: async (scope, patch) => { const value = patch({ draft: { clientTasks: { parent: task } } }); task = value.draft.clientTasks.parent; },
      context: () => ({}), source() {}, adoptJob() {}, refresh() {}, updateJob() {}, dimensions: () => ({ width: 1024, height: 1024 }),
      request: async (url, scope, method, body) => {
        requests.push({ url, method, body });
        if (url.endsWith('/operations/result')) return { ok: true };
        if (method !== 'GET') throw new Error('unexpected paid request');
        reads++;
        return { jobId: 'parent', status: reads === 1 ? 'generating' : 'waiting_client', step: 3,
          result: { reply: 'next', operations: [{ ...operation, operationId: 'new-op' }] } };
      },
    };
    const agent = new ConversationAgent(host, 'parent', { id: 'conversation', signal: controller.signal });
    agent.waitForNextPoll = async () => {};
    try {
      await agent.run({ status: withReceipt ? 'waiting_client' : 'generating' }, true).catch(() => {});
      assert.equal(reads, 2);
      assert.equal(requests.filter(call => call.url.endsWith('/operations')).length, 0);
      assert.equal(requests.filter(call => call.url.includes('/generate/image/') && call.method === 'POST').length, 0);
      const receipts = requests.filter(call => call.url.endsWith('/operations/result'));
      assert.equal(receipts.length, withReceipt ? 1 : 0);
      if (withReceipt) { assert.equal(receipts[0].body.executionId, 'old-exec'); assert.deepEqual(receipts[0].body.result, entry.result); }
    } finally { controller.abort(); f.cleanup(); }
  });
}

for (const batch of [false, true]) {
  test(`confirmed image errors save complete failure before same execution receipt (${batch ? 'batch' : 'single'})`, async () => {
    const f = fixture({ operations: batch ? [operation, { ...operation, operationId: 'op2' }] : [operation],
      imageReply: ({ jobId }) => ({ jobId, conversationId: 'conversation', status: 'error', failureConfirmed: true, retrySafe: false, error: 'quota exhausted' }) });
    try {
      await f.store.open('conversation'); const parent = await f.store.submit(options);
      await f.settle(() => f.errors.length || f.calls.filter(call => call.url.endsWith('/operations/result')).length === (batch ? 2 : 1));
      const receipts = f.calls.filter(call => call.url.endsWith('/operations/result'));
      assert.equal(receipts.length, batch ? 2 : 1);
      for (const receipt of receipts) {
        assert.equal(receipt.body.success, false);
        assert.equal(receipt.body.executionId, receipt.body.operationId === 'op' ? 'exec' : 'execop2');
        assert.deepEqual(receipt.body.result.images, []);
        assert.equal(receipt.body.result.failed.length, 2);
        assert.equal(receipt.body.result.slots.length, 2);
        assert.ok(receipt.body.result.failed.every(item => item.attempts.length === 1));
        const saved = receipt.saved.draft.clientTasks[parent.jobId].pendingSync.find(item => item.executionId === receipt.body.executionId);
        assert.equal(saved.phase, 'receipt');
        assert.deepEqual(saved.result, receipt.body.result);
      }
      assert.equal(f.calls.filter(call => call.url.includes('/generate/image/') && call.method === 'POST').length, batch ? 4 : 2);
    } finally { f.cleanup(); }
  });
}

test('restore ignores draft task metadata without request evidence', async () => {
  const f = fixture();
  f.changeDocument(doc => { doc.draft.clientTasks = { orphan: { kind: 'image', options: { prompt: 'stale' } } }; });
  try {
    await f.store.open('conversation');
    assert.equal(f.store.busy, false);
    assert.equal(f.calls.some(call => call.url.includes('/jobs/orphan')), false);
  } finally { f.cleanup(); }
});

test('composer draft persistence never copies client task ledger', async () => {
  const f = fixture();
  f.changeDocument(doc => { doc.draft.clientTasks = { live: { kind: 'image', request: { prompt: 'real' } } }; });
  try {
    await f.store.open('conversation');
    await f.store.save({ draft: { prompt: 'edited' } });
    assert.deepEqual(f.document.draft.clientTasks, { live: { kind: 'image', request: { prompt: 'real' } } });
  } finally { f.cleanup(); }
});

test('question answer persists deduplication and resumes original job without another chat POST', async () => {
  const f = fixture({ waitingQuestion: true });
  try {
    await f.store.open('conversation'); const parent = await f.store.submit(options);
    await f.settle(() => f.document.draft.clientTasks?.[parent.jobId]?.execution?.status === 'waiting_user');
    await f.store.answer('红色');
    await f.settle(() => f.calls.some(call => call.url.endsWith('/answer')));
    const answer = f.calls.find(call => call.url.endsWith('/answer'));
    assert.equal(answer.saved.draft.clientTasks[parent.jobId].questionRecord.answerStatus, 'submitted');
    assert.equal(answer.url, `/api/agent/chat/jobs/${parent.jobId}/answer`);
    assert.equal(f.calls.filter(call => call.url === `/api/agent/chat/jobs/${parent.jobId}` && call.method === 'POST').length, 1);
    await assert.rejects(f.store.answer('红色'));
  } finally { f.cleanup(); }
});

test('authorization intent, execution permit, child request and complete receipt survive in CAS ledger before paid boundaries', async () => {
  const f = fixture();
  try {
    await f.store.open('conversation');
    const parent = await f.store.submit(options);
    await f.settle(() => f.calls.some(call => call.url.endsWith('/operations/result')) || f.errors.length);
    const permit = f.calls.find(call => call.url.endsWith('/operations'));
    assert.equal(permit.saved.draft.clientTasks[parent.jobId].authorizationIntent.operationId, 'op');
    const posts = f.calls.filter(call => call.url.includes('/generate/image/jobs/') && call.method === 'POST');
    assert.equal(posts.length, 2);
    for (const post of posts) {
      assert.equal(post.saved.draft.clientTasks[parent.jobId].executingOperation[0].executionId, 'exec');
      const id = post.url.split('/').at(-1), child = post.saved.draft.clientTasks[id];
      assert.equal(child.parentJobId, parent.jobId);
      assert.deepEqual(child.request, post.body);
    }
    const receipt = f.calls.find(call => call.url.endsWith('/operations/result'));
    const entry = receipt.saved.draft.clientTasks[parent.jobId].pendingSync[0];
    assert.equal(entry.executionId, 'exec'); assert.equal(entry.phase, 'receipt');
    assert.deepEqual(entry.result, receipt.body.result);
  } finally { f.cleanup(); }
});

test('unknown image outcome freezes complete operation without receipt or paid replay', async () => {
  let posts = 0;
  const f = fixture({ imageReply: ({ jobId, method }) => {
    if (method === 'POST' && ++posts === 2) throw new Error('image reply lost');
    return { jobId, conversationId: 'conversation', status: 'success', images: [{ url: `/api/conversations/conversation/assets/output/${jobId}.png` }] };
  } });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.errors.length);
    await f.store.reconcile(); await tick();
    assert.equal(posts, 2);
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations/result')).length, 0);
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations')).length, 1);
  } finally { f.cleanup(); }
});

test('confirmed failure CAS rejection keeps receipt blocked and never replays images', async () => {
  const f = fixture({
    saveFails: body => Object.values(body.draft?.clientTasks || {}).some(task => task.pendingSync?.length),
    imageReply: ({ jobId }) => ({ jobId, conversationId: 'conversation', status: 'error', failureConfirmed: true, retrySafe: false, error: 'quota exhausted' }),
  });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.errors.length);
    await f.store.reconcile(); await tick();
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations/result')).length, 0);
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations')).length, 1);
    assert.equal(f.calls.filter(call => call.url.includes('/generate/image/') && call.method === 'POST').length, 2);
  } finally { f.cleanup(); }
});

test('default core still throws for all-failed image results', () => {
  const core = new AgentCore();
  core.platformName = value => value;
  assert.throws(() => core.coreImageFailureResult({ images: [], failed: [{ reason: 'failed', attempts: [] }] }), /图片生成失败/);
});

test('interrupted image jobs stay frozen without treating interruption as confirmed error', async () => {
  const f = fixture({ imageReply: ({ jobId }) => ({ jobId, conversationId: 'conversation', status: 'interrupted', error: 'worker stopped' }) });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.errors.length);
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations/result')).length, 0);
  } finally { f.cleanup(); }
});

test('same-source success with unusable assets remains unconfirmed without receipt', async () => {
  const f = fixture({ imageReply: ({ jobId }) => ({ jobId, conversationId: 'conversation', status: 'success', images: [{ url: '/unsafe.png' }] }) });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.errors.length);
    await f.store.reconcile(); await tick();
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations/result')).length, 0);
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations')).length, 1);
  } finally { f.cleanup(); }
});

test('foreign source images never enter receipt ledger', async () => {
  const f = fixture({ imageReply: ({ jobId }) => ({ jobId, conversationId: 'foreign', status: 'success', images: [{ url: '/api/conversations/foreign/assets/output/x.png' }] }) });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.errors.length);
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations/result')).length, 0);
  } finally { f.cleanup(); }
});

test('execution permit CAS failure prevents image POST', async () => {
  const f = fixture({ saveFails: body => Object.values(body.draft?.clientTasks || {}).some(task => task.executingOperation?.length) });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.errors.length);
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations')).length, 1);
    assert.equal(f.calls.filter(call => call.url.includes('/generate/image/jobs/') && call.method === 'POST').length, 0);
  } finally { f.cleanup(); }
});

test('authorization intent save failure blocks authorization and images', async () => {
  const f = fixture({ saveFails: body => Object.values(body.draft?.clientTasks || {}).some(task => task.authorizationIntent) });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.errors.length || f.calls.some(call => call.url.endsWith('/operations/result')));
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations')).length, 0);
    assert.equal(f.calls.filter(call => call.url.includes('/generate/image/jobs/') && call.method === 'POST').length, 0);
  } finally { f.cleanup(); }
});

test('lost authorization never retries authorization or creates images on reconcile', async () => {
  const f = fixture({ authorizeFails: true });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.errors.length); await f.store.reconcile(); await tick();
    assert.equal(f.calls.filter(call => call.url.endsWith('/operations')).length, 1);
    assert.equal(f.calls.filter(call => call.url.includes('/generate/image/jobs/') && call.method === 'POST').length, 0);
  } finally { f.cleanup(); }
});

test('multiple operations authorize in order then image slots run concurrently and preserve other CAS records', async () => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const operations = [operation, { ...operation, operationId: 'op2' }];
  const f = fixture({ operations, imageReply: async ({ jobId }) => {
    await pending;
    return { jobId, conversationId: 'conversation', status: 'success', images: [{ url: `/api/conversations/conversation/assets/output/${jobId}.png` }] };
  } });
  try {
    await f.store.open('conversation'); const parent = await f.store.submit(options);
    await f.settle(() => f.calls.filter(c => c.url.includes('/generate/image/') && c.method === 'POST').length === 4 || f.errors.length);
    assert.deepEqual(f.calls.filter(c => c.url.endsWith('/operations')).map(c => c.body.operationId), ['op', 'op2']);
    assert.equal(f.calls.filter(c => c.url.includes('/generate/image/') && c.method === 'POST').length, 4);
    f.changeDocument(doc => { doc.messages.push({ id: 'remote', role: 'assistant', content: 'remote' }); doc.draft.clientTasks.other = { kind: 'image' }; });
    release(); await f.settle(() => f.calls.filter(c => c.url.endsWith('/operations/result')).length === 2 || f.errors.length);
    assert.equal(f.calls.filter(c => c.url.endsWith('/operations/result')).length, 2);
    assert.ok(f.document.messages.some(m => m.id === 'remote'));
    assert.deepEqual(f.document.draft.clientTasks.other, { kind: 'image' });
    assert.ok(f.document.draft.clientTasks[parent.jobId]);
  } finally { release(); f.cleanup(); }
});

test('Agent stop aborts only its child signals and DELETEs no independent images', async () => {
  const signals = new Map();
  const f = fixture({ imageReply: ({ jobId, signal, body }) => {
    signals.set(jobId, signal);
    if (body?.count === 2) return { jobId, conversationId: 'conversation', status: 'generating' };
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), { once: true }));
  } });
  try {
    await f.store.open('conversation');
    const image = await f.store.submit({ ...options, mode: 'image', platformId: 'image', model: 'i' });
    const parent = await f.store.submit(options);
    await f.settle(() => signals.size === 3);
    assert.equal(f.store.agentBusy, true);
    await f.store.cancel();
    const removed = f.calls.filter(c => c.method === 'DELETE').map(c => c.url.split('/').at(-1));
    assert.ok(removed.includes(parent.jobId));
    assert.equal(removed.includes(image.jobId), false);
    assert.equal(signals.get(image.jobId).aborted, false);
    for (const [id, signal] of signals) if (id !== image.jobId) assert.equal(signal.aborted, true);
  } finally { f.cleanup(); }
});

test('dispose aborts observers without DELETE', async () => {
  const f = fixture({ imageReply: ({ signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), { once: true })) });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.calls.filter(c => c.url.includes('/generate/image/') && c.method === 'POST').length === 2);
    f.store.dispose(); await tick();
    assert.equal(f.calls.filter(c => c.method === 'DELETE').length, 0);
  } finally { f.cleanup(); }
});

test('reconcile never starts second observer for Agent child while core owns polling', async () => {
  let reads = 0;
  const f = fixture({ imageReply: ({ jobId, method, signal }) => method === 'POST'
    ? new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), { once: true }))
    : (reads++, { jobId, conversationId: 'conversation', status: 'generating' }) });
  try {
    await f.store.open('conversation'); await f.store.submit(options);
    await f.settle(() => f.calls.filter(call => call.url.includes('/generate/image/') && call.method === 'POST').length === 2);
    await f.store.reconcile();
    assert.equal(reads, 0);
  } finally { f.cleanup(); }
});

test('receipt uncertainty retains complete durable result and same execution for recovery', async () => {
  const f = fixture({ receiptFails: true });
  try {
    await f.store.open('conversation'); const parent = await f.store.submit(options);
    await f.settle(() => f.errors.length);
    const task = f.document.draft.clientTasks?.[parent.jobId];
    assert.equal(task?.pendingSync?.[0]?.executionId, 'exec');
    assert.equal(task.pendingSync[0].result.images.length, 2);
    const count = f.calls.filter(call => call.url.includes('/generate/image/jobs/') && call.method === 'POST').length;
    const first = f.calls.find(call => call.url.endsWith('/operations/result')).body;
    f.allowReceipt();
    f.finishParent(Object.entries(f.document.draft.clientTasks).find(([, task]) => task.kind === 'agent')[0]);
    await f.store.reconcile();
    await f.settle(() => f.calls.filter(call => call.url.endsWith('/operations/result')).length >= 2);
    const last = f.calls.filter(call => call.url.endsWith('/operations/result')).at(-1).body;
    assert.deepEqual(last, first);
    assert.equal(f.calls.filter(call => call.url.includes('/generate/image/jobs/') && call.method === 'POST').length, count);
  } finally { f.cleanup(); }
});
