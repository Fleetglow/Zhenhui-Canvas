import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentCore } from '../src/AgentCore.js';
import { ConversationAgent } from '../src/ConversationAgent.js';

function fixture(payload, { persistImage, isCurrent = () => true } = {}) {
  const core = new AgentCore();
  const controller = new AbortController();
  const message = { agentRequest: { projectId: 'p' }, backgroundJobs: [], generatingImages: [] };
  const session = { id: 's', messages: [message] };
  const calls = [], activities = [];
  Object.assign(core, {
    backgroundJobs: new Map(), jobControllers: new Map(),
    resolveImageTimeouts: () => ({ enabled: false, totalMs: 10000 }),
    coreImageSource: () => ({ projectId: 'p' }), generationSnapshot: () => ({}),
    coreIsCurrent: isCurrent, corePersistImage: persistImage || (async url => url),
    persist() {}, render() {}, pushImageActivity: (_, type) => activities.push(type),
    httpFetch: async (url, init) => { calls.push({ url, method: init.method }); return { ok: true, json: async () => payload }; },
  });
  const slot = { index: 0, id: 'slot', placeholder: {}, attempts: [] };
  const context = { session, message, params: {}, prompt: 'test', refs: [],
    candidates: [{ platformId: 'one', model: 'm' }, { platformId: 'two', model: 'm' }], sessionController: controller };
  return { core, controller, message, calls, activities, slot, context };
}

for (const [name, payload, confirmed] of [
  ['legacy error', { status: 'error', retrySafe: false, error: 'failed' }, false],
  ['explicit unknown', { status: 'error', failureConfirmed: false, retrySafe: false, error: 'failed' }, false],
  ['remote failure', { status: 'error', failureConfirmed: true, retrySafe: false, error: 'failed' }, true],
  ['empty success', { status: 'success', images: [] }, false],
  ['bad retry flag', { status: 'error', retrySafe: 'true', error: 'failed' }, false],
]) test(`${name}: evidence controls receipt and original ID retention without fallback`, async () => {
  const f = fixture(payload);
  await assert.rejects(f.core.runImageSlot(f.slot, f.context));
  assert.equal(f.calls.length, 1);
  assert.equal(f.slot.confirmedFailure, confirmed);
  assert.equal(f.message.backgroundJobs.length, confirmed ? 0 : 1);
  assert.equal(f.core.backgroundJobs.get('s').size, confirmed ? 0 : 1);
  const validate = () => ConversationAgent.prototype.coreValidateImageOutcomes.call({}, [{ status: 'rejected' }], [f.slot]);
  if (confirmed) assert.doesNotThrow(validate); else assert.throws(validate, /未确认/);
});

test('strict preflight retrySafe permits next candidate', async () => {
  const f = fixture({ status: 'error', retrySafe: true, error: 'preflight' });
  await assert.rejects(f.core.runImageSlot(f.slot, f.context));
  assert.equal(f.calls.length, 2);
  assert.equal(f.slot.confirmedFailure, true);
});

for (const stage of ['parse-stop', 'persist-stop', 'persist-scope', 'slot-scope']) {
  test(`${stage}: no late image or selected activity`, async () => {
    let current = true, persistCalls = 0;
    const f = fixture({ status: 'success', images: [{ url: '/image.png' }] }, {
      isCurrent: () => current,
      persistImage: async url => { persistCalls++; if (stage === 'persist-stop') f.controller.abort(); if (stage === 'persist-scope') current = false; return url; },
    });
    if (stage === 'parse-stop') f.core.httpFetch = async () => ({ ok: true, json: async () => { f.controller.abort(); return { status: 'success', images: [{ url: '/image.png' }] }; } });
    if (stage === 'slot-scope') f.core.pollBackgroundGeneration = async () => { current = false; return [{ id: 'late', url: '/image.png' }]; };
    await assert.rejects(f.core.runImageSlot(f.slot, f.context), { name: 'AbortError' });
    assert.equal(f.message.images?.length || 0, 0);
    assert.equal(f.activities.includes('image_model_selected'), false);
    assert.notEqual(f.slot.status, 'success');
    assert.equal(f.message.backgroundJobs.length, 1);
    if (stage === 'parse-stop') assert.equal(persistCalls, 0);
  });
}

test('created original ID 404 stays GET-only', async () => {
  const f = fixture({});
  f.core.httpFetch = async (url, init) => { f.calls.push({ url, method: init.method }); return { ok: false, status: 404, json: async () => ({ detail: 'missing' }) }; };
  await assert.rejects(f.core.pollBackgroundGeneration({ jobId: 'original', created: true, request: {} }, f.controller));
  assert.deepEqual(f.calls, [{ url: '/api/generate/image/jobs/original', method: 'GET' }]);
});
