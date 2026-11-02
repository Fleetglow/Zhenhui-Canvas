import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationController } from '../src/GenerationController.js';
import { GenerationResultManager } from '../src/GenerationResultManager.js';
import { NodeManager } from '../src/NodeManager.js';
import { PlatformResolver } from '../src/PlatformResolver.js';
import { GenerationLog } from '../src/GenerationLog.js';
import { IMAGE_GENERATION_TYPE } from '../src/constants.js';

const header = '对输入图像进行局部重绘。第一张参考图是原图，第二张参考图是白色与透明组成的遮罩：透明区域需要重绘，不透明白色区域必须保持原图不变。';
function fixture() {
  const node = { id: 1, type: IMAGE_GENERATION_TYPE, data: {
    prompt: `${header}\n用户重绘要求：换成蓝色`, count: 1, customWidth: 512, customHeight: 512,
    results: [], status: 'idle', background: 'transparent',
    localRedraw: { sourceUrl: '/source.png', maskUrl: '/mask.png' },
  } };
  let inputs = ['/source.png', '/mask.png'];
  const logs = [];
  const generationLog = Object.assign(Object.create(GenerationLog.prototype), {
    logs, sequence: 0, root: { classList: { contains: () => false } },
    selectedLogIds: new Set(), icons: {},
  });
  const state = { generationLog, imageLightbox: { open() {} } };
  const nm = {
    state, nodes: new Map([[1, node]]), ensureGenerationData: n => n.data,
    getGenerationInputs: () => inputs.map(value => ({ kind: 'image', value })),
    getGenerationPrompt: n => n.data.prompt, getGenerationSettings: d => ({ background: d.background }),
    platformById: () => null, generationConfigError: () => '',
    resolveAutomaticGenerationRatio: async () => null,
    platforms: { imageCapabilities: () => ({ background: true, mask: true }) },
    prepareGenerationPreviewTargets: () => [], nativeRedrawPrompt: NodeManager.prototype.nativeRedrawPrompt,
    applyGenerationRatio() {}, refreshGenerationNode() {}, syncGenerationResultsToPreviews() {},
    scheduleHistory() {}, updateFloatingToolbar() {},
  };
  const results = new GenerationResultManager(nm);
  nm.getGenerationSnapshot = results.getGenerationSnapshot.bind(results);
  const controller = new GenerationController({ nodeManager: nm, state });
  controller.startGenerationTimer = () => {};
  // Real runGeneration builds request; no network or real timer.
  controller.pollGenerationJob = async () => {};
  return { node, nm, results, controller, logs, setInputs: value => { inputs = value; } };
}

test('disconnect → open preview → reconnect → run retains native mask', async () => {
  const f = fixture();
  const before = structuredClone(f.node.data.localRedraw);
  f.node.data.results = [{ status: 'success', url: '/old.png', id: 'old', logId: 'old-log' }];
  f.setInputs(['/source.png']);
  f.results.openGenerationResult(1, 0);
  assert.deepEqual(f.node.data.localRedraw, before);
  f.setInputs(['/source.png', '/mask.png']);
  await f.controller.runGeneration(1);
  assert.equal(f.node.data.generationRequest.mask, '/mask.png');
});

for (const invalid of [
  { sourceUrl: '/source.png', maskUrl: '/source.png' },
  { sourceUrl: '', maskUrl: '/mask.png' },
  { sourceUrl: '/source.png', maskUrl: '' },
  { sourceUrl: '/missing.png', maskUrl: '/mask.png' },
]) test(`restored invalid redraw falls back to ordinary generation: ${JSON.stringify(invalid)}`, async () => {
  const f = fixture();
  f.node.data.localRedraw = invalid;
  await f.controller.runGeneration(1);
  assert.equal(f.node.data.localRedraw, null);
  assert.equal(f.node.data.status, 'generating');
  assert.equal(f.node.data.generationRequest.mask, undefined);
});

test('delete mask → run ordinary → reconnect does not restore redraw', async () => {
  const f = fixture();
  f.setInputs(['/source.png']);
  await f.controller.runGeneration(1);
  assert.equal(f.node.data.localRedraw, null);
  assert.equal(f.node.data.generationSnapshot.request.localRedraw, undefined);
  assert.equal(f.node.data.generationRequest.mask, undefined);
  f.setInputs(['/source.png', '/mask.png']);
  assert.equal(f.nm.getGenerationSnapshot(f.node, f.node.data, 0).request.localRedraw, undefined);
});

for (const origin of ['localReferences', 'image', 'connections']) test(`valid refs from ${origin} retain redraw`, async () => {
  const f = fixture();
  if (origin === 'localReferences') { f.setInputs([]); f.node.data.localReferences = ['/source.png', '/mask.png']; }
  if (origin === 'image') { f.node.data.image = '/source.png'; f.node.data.localReferences = ['/mask.png']; f.setInputs([]); }
  await f.controller.runGeneration(1);
  assert.equal(f.node.data.generationRequest.mask, '/mask.png');
  assert.deepEqual(f.node.data.generationRequest.referenceImages, ['/source.png']);
});

test('backend actualPrompt recorded while input and replay prompt remain unchanged', async () => {
  const f = fixture();
  const input = f.node.data.prompt;
  await f.controller.runGeneration(1);
  const request = structuredClone(f.node.data.generationRequest);
  const actualPrompt = `${f.nm.nativeRedrawPrompt(input)}\n透明背景`;
  const savedFetch = globalThis.fetch;
  const savedWindow = globalThis.window;
  globalThis.window = {};
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({
    status: 'success', actualPrompt, images: [{ index: 0, url: '/output.png', width: 512, height: 512 }],
  }) });
  try {
    await GenerationController.prototype.pollGenerationJob.call(f.controller, 1,
      f.controller.timers.get(1).controller, request, 'batch', [], f.node.data.generationSnapshot);
  } finally { globalThis.fetch = savedFetch; globalThis.window = savedWindow; }
  assert.equal(f.node.data.prompt, input);
  assert.equal(f.logs[0].prompt, input);
  assert.equal(f.logs[0].run.prompt, input);
  assert.equal(f.logs[0].actualPrompt, actualPrompt);
  assert.equal(f.node.data.results[0].meta.actualPrompt, actualPrompt);
  // Real preview sync must use run metadata, not current node input.
  const preview = { id: 2, type: 'preview', data: { columns: 1 } };
  f.nm.nodes.set(2, preview);
  f.nm.getPreviewWidth = () => 512;
  f.nm.updatePreviewSize = () => {};
  f.nm.refreshNode = () => {};
  f.results.syncGenerationResultsToPreviews(f.node, 'batch', [2]);
  assert.equal(preview.data.images[0].meta.actualPrompt, actualPrompt);
  assert.equal(preview.data.images[0].meta.run.prompt, input);
  assert.ok(f.nm.state.generationLog.renderCard(f.logs[0]).includes('透明背景'));
  // Replay uses preserved input, never actualPrompt.
  f.node.data.prompt = f.logs[0].run.prompt;
  await f.controller.runGeneration(1);
  assert.equal(f.node.data.generationRequest.prompt, request.prompt);
  assert.ok(!f.node.data.generationRequest.prompt.includes('透明背景'));
});

for (const [name, history] of [
  ['prompt only', { prompt: 'old-only' }],
  ['missing fields', { prompt: 'old-input', actualPrompt: 'old-actual', model: 'old-model' }],
  ['null fields', { prompt: 'old-input', actualPrompt: 'old-actual', refs: null, request: null, run: null }],
  ['partial run', { prompt: 'old-input', actualPrompt: 'old-actual', refs: [{ url: '/old-ref.png', name: 'old-ref' }], request: { background: 'opaque' }, run: { taskLabel: 'old-task' } }],
  ['null run fields', { prompt: 'old-input', refs: [{ url: '/old-ref.png' }], run: { node: null, refs: null } }],
  ['complete metadata', { prompt: 'old-input', actualPrompt: 'old-actual', model: 'old-model',
    refs: [{ url: '/old-ref.png', name: 'old-ref' }], request: { background: 'opaque' },
    run: { prompt: 'old-replay', node: { model: 'old-run-model' }, refs: [{ url: '/old-run-ref.png' }], taskLabel: 'old-task' } }],
  ['empty historical refs', { prompt: '', refs: [], run: { prompt: '', refs: [] } }],
  ['no metadata', null],
]) test(`preview sync safely merges ${name} without replacing history or sharing copies`, () => {
  const f = fixture();
  const original = structuredClone(history);
  const snapshot = f.results.getGenerationSnapshot(f.node, f.node.data, 0);
  const preview = { id: 2, type: 'preview', data: { columns: 1 } };
  const otherPreview = { id: 3, type: 'preview', data: { columns: 1 } };
  f.nm.nodes.set(2, preview);
  f.nm.nodes.set(3, otherPreview);
  f.nm.getPreviewWidth = () => 512;
  f.nm.updatePreviewSize = () => {};
  f.nm.refreshNode = () => {};
  // Return a stable snapshot so alias checks also cover fallback objects.
  f.results.getGenerationSnapshot = () => snapshot;
  f.node.data.results = [{ index: 0, status: 'success', url: '/old-output.png', meta: history }];
  f.results.syncGenerationResultsToPreviews(f.node, 'old-batch', [2, 3]);
  const image = preview.data.images[0];
  const meta = image.meta;
  const expectedRefs = history?.refs ?? snapshot.refs;
  const expectedRunRefs = history?.run?.refs ?? expectedRefs;
  assert.equal(meta.prompt, history?.prompt ?? snapshot.prompt);
  assert.equal(meta.actualPrompt, history?.actualPrompt);
  assert.equal(meta.model, history?.model ?? snapshot.model);
  assert.deepEqual(meta.request, history?.request ?? snapshot.request);
  assert.deepEqual(meta.refs, expectedRefs);
  assert.equal(image.compareUrl, expectedRefs[0]?.url || '');
  assert.equal(meta.run.prompt, history?.run?.prompt ?? meta.prompt);
  assert.deepEqual(meta.run.refs, expectedRunRefs);
  assert.equal(meta.run.taskLabel, history?.run?.taskLabel ?? snapshot.run.taskLabel);
  assert.equal(meta.run.node.model, history?.run?.node?.model ?? snapshot.run.node.model);
  assert.deepEqual(meta.run.node, history?.run?.node ?? snapshot.run.node);
  const other = structuredClone(otherPreview.data.images[0].meta);
  meta.request.background = 'changed';
  meta.run.node.background = 'changed';
  if (meta.refs.length) meta.refs[0].url = '/changed.png';
  if (meta.run.refs.length) meta.run.refs[0].url = '/run-changed.png';
  assert.deepEqual(history, original);
  assert.deepEqual(otherPreview.data.images[0].meta, other);
  assert.equal(snapshot.request.background, 'transparent');
  assert.equal(snapshot.refs[0].url, '/source.png');
  assert.equal(snapshot.run.refs[0].url, '/source.png');
});

test('legacy log renders input when actualPrompt absent', () => {
  const f = fixture();
  const log = f.nm.state.generationLog.add({ prompt: '旧记录输入', outputs: [] });
  assert.ok(f.nm.state.generationLog.renderCard(log).includes('旧记录输入'));
  const signature = f.nm.state.generationLog.cardSignature(log);
  log.actualPrompt = '实际请求';
  assert.notEqual(f.nm.state.generationLog.cardSignature(log), signature);
});

test('poll error retains server actualPrompt in failure log', async () => {
  const f = fixture();
  const input = f.node.data.prompt;
  const savedFetch = globalThis.fetch;
  f.controller.pollGenerationJob = GenerationController.prototype.pollGenerationJob;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({
    status: 'error', error: 'offline failure', actualPrompt: '实际请求\n透明背景',
  }) });
  try { await f.controller.runGeneration(1); }
  finally { globalThis.fetch = savedFetch; }
  assert.equal(f.logs[0].actualPrompt, '实际请求\n透明背景');
  assert.equal(f.logs[0].run.prompt, input);
  assert.equal(f.logs[0].status, 'failed');
});


// In-memory platform/settings dependencies; methods under test remain real.
function transparencyFixture() {
  const f = fixture();
  f.node.data.localRedraw = null;
  f.node.data.prompt = 'offline image';
  Object.assign(f.nm, {
    apiSettings: { platforms: [
      { id: 'first', name: 'First', imageModels: ['native', 'unsupported', 'unadvertised'],
        imageCapabilities: { native: { background: true, mask: true }, unsupported: { background: false, mask: false } } },
      { id: 'second', name: 'Second', imageModels: ['other'] },
    ] },
    selectedIds: new Set([1]),
    ensureGenerationData: NodeManager.prototype.ensureGenerationData,
    getGenerationSettings: NodeManager.prototype.getGenerationSettings,
    setGenerationOption: NodeManager.prototype.setGenerationOption,
    renderGenerationMenu: NodeManager.prototype.renderGenerationMenu,
  });
  f.nm.platforms = new PlatformResolver(f.nm);
  for (const method of ['platformById', 'platformModels', 'generationConfigError']) {
    f.nm[method] = f.nm.platforms[method].bind(f.nm.platforms);
  }
  Object.assign(f.node.data, { platformId: 'first', model: 'native' });
  f.nm.ensureGenerationData(f.node);
  f.saved = [];
  f.nm.state.saveProject = async () => { f.saved.push(structuredClone(f.node.data)); };
  return f;
}

test('count/background selections stay open, retain each other and save settings', () => {
  const f = transparencyFixture();
  for (const background of ['opaque', 'transparent']) {
    f.nm.setGenerationOption(1, 'background', background);
    for (const count of ['1', '2', '4']) {
      f.nm.setGenerationOption(1, 'count', count);
      assert.equal(f.node.data.count, Number(count));
      assert.equal(f.node.data.background, background);
      assert.equal(f.nm.openGenerationMenu, '1:count');
      assert.equal(f.nm.lastGenerationSettings.background, background);
      assert.equal(f.saved.at(-1).background, background);
      const menu = f.nm.renderGenerationMenu(f.node, 'count');
      assert.match(menu, new RegExp(`is-selected[^>]*data-key="count" data-value="${count}"`));
      assert.match(menu, new RegExp(`is-selected[^>]*data-key="background" data-value="${background}"`));
    }
    f.nm.setGenerationOption(1, 'background', background === 'opaque' ? 'transparent' : 'opaque');
    assert.equal(f.node.data.count, 4);
    assert.equal(f.nm.openGenerationMenu, '1:count');
  }
});

test('model/platform switches retain transparency through reconciliation and saved data', () => {
  const f = transparencyFixture();
  for (const [key, value] of [['model', 'unsupported'], ['model', 'unadvertised'], ['platformId', 'second']]) {
    f.node.data.backgroundNotice = 'stale notice';
    f.nm.setGenerationOption(1, key, value);
    assert.equal(f.node.data.background, 'transparent');
    assert.equal(f.node.data.backgroundNotice, '');
    assert.equal(f.nm.lastGenerationSettings.background, 'transparent');
    const saved = f.saved.at(-1);
    assert.equal(saved.background, 'transparent');
    // Saved-value roundtrip only: no real project reload or serializer integration.
    const restored = { id: 1, type: IMAGE_GENERATION_TYPE, data: JSON.parse(JSON.stringify(saved)) };
    f.nm.platforms.reconcileNodePlatform(restored);
    f.nm.ensureGenerationData(restored);
    assert.equal(restored.data.background, 'transparent');
    assert.equal(restored.data.model, value === 'second' ? 'other' : value);
  }
});


for (const model of ['unsupported', 'unadvertised']) {
  for (const background of ['opaque', 'transparent']) {
    test(`${model} serializes ${background} POST without capability blocking`, async () => {
      const f = transparencyFixture();
      f.nm.setGenerationOption(1, 'model', model);
      f.nm.setGenerationOption(1, 'background', background);
      assert.notEqual(f.nm.platforms.imageCapabilities(f.node.data).background, true);
      const menu = f.nm.renderGenerationMenu(f.node, 'count');
      assert.equal((menu.match(/data-key="count"/g) || []).length, 3);
      assert.equal((menu.match(/data-key="background"/g) || []).length, 2);
      assert.doesNotMatch(menu, /\bdisabled\b/);
      assert.equal(f.nm.renderGenerationMenu(f.node, 'background'), '');
      const calls = [];
      const savedFetch = globalThis.fetch;
      const savedWindow = globalThis.window;
      globalThis.window = {};
      globalThis.fetch = async (url, init) => {
        calls.push({ url, method: init.method, body: JSON.parse(init.body) });
        return { ok: true, status: 200, json: async () => ({ status: 'success',
          images: [{ index: 0, url: '/opaque-output.png', width: 512, height: 512 }] }) };
      };
      f.controller.pollGenerationJob = GenerationController.prototype.pollGenerationJob;
      try { await f.controller.runGeneration(1); }
      finally { globalThis.fetch = savedFetch; globalThis.window = savedWindow; }
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'POST');
      assert.match(calls[0].url, /^\/api\/generate\/image\/jobs\//);
      assert.equal(calls[0].body.model, model);
      assert.equal(calls[0].body.background, background === 'transparent' ? 'transparent' : undefined);
      assert.equal(Object.hasOwn(calls[0].body, 'background'), background === 'transparent');
      assert.equal(f.node.data.status, 'success');
      assert.equal(f.node.data.results[0].url, '/opaque-output.png');
      assert.equal(f.node.data.background, background);
      assert.equal(f.saved.at(-1).generationRequest.background, background === 'transparent' ? 'transparent' : undefined);
    });
  }
}

test('upstream text hides fullscreen action; disconnect restores action and editing', () => {
  const f = transparencyFixture();
  f.nm.setGenerationOption(1, 'count', 4);
  let inputs = [];
  f.nm.getGenerationInputs = () => inputs;
  Object.assign(f.nm, {
    hasConnectedTextInput: NodeManager.prototype.hasConnectedTextInput,
    renderGenerationBody: NodeManager.prototype.renderGenerationBody,
    renderGenerationParamGroup: NodeManager.prototype.renderGenerationParamGroup,
    renderGenerationInputs: () => '', inlineIcon: () => '', renderOptimizationButton: () => '',
    platformLabel: () => 'First', modelLabel: () => 'native', hasGenerationContent: () => true,
  });
  for (const connected of [false, true, false]) {
    inputs = connected ? [{ kind: 'text', value: 'upstream text' }] : [];
    const html = f.nm.renderGenerationBody(f.node);
    const expand = html.match(/<button class="generation-panel-expand"[^>]*>/)[0];
    assert.equal(expand.includes('style="display:none"'), connected);
    assert.ok(html.includes(`contenteditable="${!connected}"`));
    assert.match(html, /4张·透明/);
    assert.doesNotMatch(html, /data-menu="background"/);
  }
});
