import test from 'node:test';
import assert from 'node:assert/strict';
import { createConversationStore } from '../src/conversation-store.js';

async function fixture(t, document, jobResponse) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ url, method });
    if (url.includes('/jobs/')) return jobResponse?.(url, method) || { ok: false, status: 404, json: async () => ({ detail: 'missing' }) };
    if (method === 'PUT') document = { ...document, ...JSON.parse(init.body), revision: document.revision + 1 };
    return { ok: true, status: 200, json: async () => structuredClone(document) };
  };
  const store = createConversationStore();
  t.after(() => { store.dispose(); globalThis.fetch = original; });
  await store.open('chat');
  return { store, calls, changeDocument(change) { change(document); }, get document() { return document; } };
}
const document = () => ({ id: 'chat', revision: 0, messages: [], generationLogs: [], attachments: [], jobIds: [], draft: {} });

for (const state of ['pending', 'attempted']) {
  test(`reopening a conversation with naming ${state} refreshes the title without another POST`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const f = await fixture(t, { ...document(), title: '原标题', autoTitleState: state });
    assert.equal(f.store.current.title, '原标题');
    f.changeDocument(doc => Object.assign(doc, { revision: 2, title: '模型标题', autoTitleState: 'named' }));
    // Advance the observer without waiting for real time.
    for (let i = 0; i < 5 && f.store.current.title === '原标题'; i += 1) {
      t.mock.timers.tick(1000);
      await new Promise(setImmediate);
    }
    assert.equal(f.store.current.title, '模型标题');
    assert.equal(f.store.current.autoTitleState, 'named');
    assert.ok(f.calls.every(call => call.method === 'GET'));
  });
}

test('two options-only image ledger orphans never poll or keep conversation busy', async t => {
  const doc = document();
  doc.draft.clientTasks = { orphan1: { kind: 'image', options: { count: 2 } }, orphan2: { kind: 'image', options: {} } };
  const f = await fixture(t, doc);
  await f.store.reconcile();
  assert.equal(f.store.busy, false); assert.deepEqual(f.store.jobs, []);
  assert.equal(f.calls.filter(call => call.url.includes('/jobs/')).length, 0);
  await f.store.save({ draft: { prompt: 'edited' } });
  assert.deepEqual(f.document.draft.clientTasks, doc.draft.clientTasks);
});

test('editing and dispose save preserve newer runtime ledger from server', async t => {
  const f = await fixture(t, document());
  f.changeDocument(doc => { doc.draft.clientTasks = { newer: { kind: 'image', request: { prompt: 'real' } } }; });
  await f.store.save({ draft: { prompt: 'edit' } });
  assert.deepEqual(Object.keys(f.document.draft.clientTasks), ['newer']);
  f.changeDocument(doc => { doc.draft.clientTasks.newer.status = 'success'; doc.draft.clientTasks.other = { kind: 'agent' }; });
  await f.store.dispose({ draft: { prompt: 'final edit' } });
  assert.equal(f.document.draft.clientTasks.newer.status, 'success');
  assert.deepEqual(f.document.draft.clientTasks.other, { kind: 'agent' });
});

const imageRequest = { mode: 'image', prompt: '参考图', platformId: 'image-platform', model: 'image-model', ratio: '1:1' };

for (const confirmed of [true, false]) {
  test(`ambiguous image POST preserves the original job when GET ${confirmed ? 'confirms it' : 'cannot confirm it'}`, async t => {
    const f = await fixture(t, document(), (url, method) => {
      if (method === 'POST') return { ok: false, status: 502, json: async () => ({ detail: '代理断开' }) };
      if (confirmed) return { ok: true, status: 200, json: async () => ({ jobId: url.split('/').pop(), conversationId: 'chat', status: 'error' }) };
    });
    const submission = f.store.submit(imageRequest);
    if (confirmed) assert.equal((await submission).jobId, f.document.jobIds[0]);
    else await assert.rejects(submission, (error) => error.unconfirmedJobId === f.document.jobIds[0]);
    assert.equal(f.calls.filter((call) => call.method === 'POST').length, 1);
    assert.ok(f.calls.some((call) => call.method === 'GET' && call.url.endsWith(`/jobs/${f.document.jobIds[0]}`)));
  });
}

for (const evidence of ['request', 'jobIds', 'message', 'log']) {
  test(`submitted image with ${evidence} evidence remains unconfirmed on 404 without paid recreation`, async t => {
    const doc = document();
    doc.draft.clientTasks = { real: { kind: 'image', options: {} } };
    if (evidence === 'request') doc.draft.clientTasks.real.request = { prompt: 'submitted' };
    if (evidence === 'jobIds') doc.jobIds = ['real'];
    if (evidence === 'message') doc.messages = [{ id: 'user', jobId: 'real', role: 'user' }];
    if (evidence === 'log') doc.generationLogs = [{ id: 'job-real' }];
    const f = await fixture(t, doc);
    await f.store.reconcile();
    assert.equal(f.store.busy, true);
    assert.equal(f.store.jobs[0].clientStatus, 'unconfirmed');
    assert.ok(f.calls.some(call => call.url.endsWith('/jobs/real')));
    assert.equal(f.calls.some(call => call.method === 'POST'), false);
  });
}
