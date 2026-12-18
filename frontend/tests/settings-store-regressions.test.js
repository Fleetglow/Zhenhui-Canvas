import assert from 'node:assert/strict';
import test from 'node:test';
import { STORAGE_KEYS } from '../src/storageKeys.js';

function ownStorage(t, values = {}) {
  const cache = new Map(Object.entries(values));
  t.mock.method(globalThis, 'fetch');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value),
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });
  return cache;
}

function settingsResponse(settings, revision = '1', initialized = true) {
  return Response.json({ settings, initialized, revision });
}

test('failed migration keeps local preferences and retries the same values', async (t) => {
  const cache = ownStorage(t, { [STORAGE_KEYS.xDelete]: '1' });
  let rejectWrite = true;
  const writes = [];
  globalThis.fetch.mock.mockImplementation(async (_, request) => {
    if (request.method !== 'PUT') return settingsResponse({ xDelete: false }, '1', false);
    writes.push(JSON.parse(request.body));
    if (rejectWrite) return new Response(null, { status: 503 });
    return Response.json({ xDelete: true }, { headers: { 'X-Settings-Revision': '2' } });
  });
  const store = await import('../src/settingsStore.js?failed-migration');
  await store.loadGeneralSettings();
  assert.equal(store.readSetting('xDelete'), true);
  assert.equal(cache.get(STORAGE_KEYS.xDelete), '1');
  rejectWrite = false;
  await store.loadGeneralSettings();
  assert.deepEqual(writes, [{ xDelete: true }, { xDelete: true }]);
});

test('uninitialized stream event cannot erase preferences before startup migration', async (t) => {
  ownStorage(t, { [STORAGE_KEYS.xDelete]: '1' });
  let source;
  const previous = globalThis.EventSource;
  globalThis.EventSource = class { constructor() { source = this; } close() {} };
  t.after(() => { if (previous) globalThis.EventSource = previous; else delete globalThis.EventSource; });
  const pendingWrites = [];
  globalThis.fetch.mock.mockImplementation(async (_, request) => {
    if (request.method !== 'PUT') return settingsResponse({ xDelete: false }, '1', false);
    pendingWrites.push(JSON.parse(request.body));
    return Response.json({ xDelete: true }, { headers: { 'X-Settings-Revision': '2' } });
  });
  const store = await import('../src/settingsStore.js?stream-before-migration');
  store.connectGeneralSettingsSync();
  source.onmessage({ data: JSON.stringify({ settings: { xDelete: false }, revision: '1', initialized: false }) });
  await store.loadGeneralSettings();
  assert.deepEqual(pendingWrites, [{ xDelete: true }]);
  assert.equal(store.readSetting('xDelete'), true);
});

test('late save response cannot replace newer synchronized settings', async (t) => {
  const cache = ownStorage(t);
  let source;
  const oldEventSource = globalThis.EventSource;
  globalThis.EventSource = class { constructor() { source = this; } close() {} };
  t.after(() => { if (oldEventSource) globalThis.EventSource = oldEventSource; else delete globalThis.EventSource; });
  let finishSave;
  globalThis.fetch.mock.mockImplementation((_, request) => request.method === 'PUT'
    ? new Promise(resolve => { finishSave = resolve; })
    : Promise.resolve(settingsResponse({ reduceMotion: false, muteFeedback: false })));
  const store = await import('../src/settingsStore.js?response-order');
  await store.loadGeneralSettings();
  store.connectGeneralSettingsSync();
  store.writeSetting('reduceMotion', true);
  source.onmessage({ data: JSON.stringify({ settings: { reduceMotion: false, muteFeedback: true }, revision: '3', initialized: true }) });
  finishSave(Response.json({ reduceMotion: true, muteFeedback: false }, { headers: { 'X-Settings-Revision': '2' } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.readSetting('muteFeedback'), true);
  assert.equal(cache.get(STORAGE_KEYS.muteFeedback), '1');
  assert.equal(store.readSetting('reduceMotion'), false);
});
