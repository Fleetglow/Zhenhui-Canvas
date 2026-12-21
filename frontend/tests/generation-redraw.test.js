import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ConnectionManager } from '../src/ConnectionManager.js';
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
  f.nm.saveRecentNodeSettings = (kind, settings) => {
    assert.equal(kind, 'image');
    f.nm.lastGenerationSettings = { ...f.nm.lastGenerationSettings, ...settings };
  };
  f.nm.state.saveProject = async () => { f.saved.push(structuredClone(f.node.data)); };
  return f;
}

test('automatic canvas recovery returns to the list if the requested canvas disappears', async () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const indexStart = source.indexOf('async function loadProjectIndex(');
  const initStart = source.indexOf('async function init()');
  const indexCode = source.slice(indexStart, source.indexOf('\nasync function savePromptTemplates(', indexStart));
  const initCode = source.slice(initStart, source.indexOf('\n  applyStoredTheme();', initStart));
  for (const [automatic, indexed, available, redirect] of [
    [true, false, false, '/#/projects'],
    [true, true, false, '/#/projects'],
    [true, true, true, undefined],
    [false, false, false, undefined],
  ]) {
    const search = `?projectId=recent${automatic ? '&restoreRecent=1' : ''}`;
    const location = { search, href: `http://canvas.test/canvas.html${search}`, replace(path) { this.redirect = path; } };
    const requests = [];
    const history = { replaceState(_state, _unused, url) { location.href = url.href; } };
    const context = {
      URL, URLSearchParams, location, history, state: {}, console,
      errorHandler: { init() {} }, document: { querySelector: () => null },
      scopedImageAsset() {}, loadGeneralSettings: async () => {},
      fetch: async () => ({ ok: true, json: async () => ({ activeProjectId: 'other', projects: [{ id: 'other' }, ...(indexed ? [{ id: 'recent' }] : [])] }) }),
      fetchProject: async (id) => {
        requests.push(id);
        if (id === 'recent' && !available) throw new Error('HTTP 404');
        return { nodes: [] };
      },
    };
    vm.runInNewContext(`${indexCode}\n${initCode}\nawait startupProject;\n}`, context);
    await context.init();
    assert.equal(location.redirect, redirect);
    assert.deepEqual(requests, automatic ? ['recent'] : ['recent', 'other']);
    if (automatic && available) assert.equal(new URL(location.href).searchParams.has('restoreRecent'), false);
  }
});

test('startup waits for model settings before loading a new empty canvas', async () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const start = source.indexOf('  let modelSettingsRequestId =');
  const startup = source.slice(start, source.indexOf('\n  resetCanvasHistory();', start));
  const requests = [];
  const settings = { modelPreferences: { image: { count: 2, background: 'transparent' } } };
  let release;
  const run = vm.runInNewContext(`(async () => { ${startup} })()`, {
    console, apiSettingsSnapshot: value => value,
    window: { addEventListener() {} },
    startupParams: new URLSearchParams('new=1'), startupProject: Promise.resolve({ nodes: [] }),
    fetchApiSettings: () => new Promise(resolve => { release = resolve; }),
    onApiSettingsChange: value => requests.push(value.modelPreferences.image),
    loadProject: async () => { requests.push('load canvas'); },
  });
  await Promise.resolve();
  assert.deepEqual(requests, []);
  release(settings);
  await run;
  assert.deepEqual(requests, [settings.modelPreferences.image, 'load canvas']);
});

test('fixed 3:4 locks the ratio and a missing configured model names the fallback on a new node', () => {
  const f = transparencyFixture();
  Object.assign(f.nm, {
    modelPreferences: { image: { rememberSelection: false, platformId: 'removed', modelId: 'old', ratio: '3:4' } },
    fallbackPlatform: kind => f.nm.platforms.fallbackPlatform(kind),
    calculateGenerationSize() {},
  });
  const data = NodeManager.prototype.getNewNodeSettings.call(f.nm, 'image');
  assert.equal(data.ratio, '3:4');
  assert.equal(data.ratioManuallySet, true);
  assert.equal(data.model, 'native');
  assert.match(data.modelSelectionNotice, /失效.*First.*native/);
  f.nm.modelPreferences.image.ratio = '自动';
  assert.equal(NodeManager.prototype.getNewNodeSettings.call(f.nm, 'image').ratioManuallySet, false);
});

test('an unavailable stored model keeps its original identity and cannot generate', async () => {
  const f = transparencyFixture();
  Object.assign(f.node.data, { platformId: 'removed', platform: 'Old provider', model: 'old' });
  f.nm.platforms.reconcileNodePlatform(f.node);
  assert.deepEqual([f.node.data.platformId, f.node.data.platform, f.node.data.model], ['removed', 'Old provider', 'old']);
  assert.match(f.nm.generationConfigError(f.node.data), /失效.*重新选择/);
  let requested = false;
  f.controller.pollGenerationJob = async () => { requested = true; };
  await f.controller.runGeneration(1);
  assert.equal(requested, false);
  assert.deepEqual([f.node.data.platformId, f.node.data.model], ['removed', 'old']);
});

test('editing count on an old node remembers only the choice made there', () => {
  const f = transparencyFixture();
  f.nm.lastGenerationSettings = { platformId: 'second', model: 'other', ratio: '1:1', background: 'opaque' };
  Object.assign(f.node.data, { ratio: '4:3', background: 'transparent' });
  f.nm.setGenerationOption(1, 'count', 2);
  assert.deepEqual(f.nm.lastGenerationSettings, { platformId: 'second', model: 'other', ratio: '1:1', background: 'opaque', count: 2 });
  Object.assign(f.nm, {
    modelPreferences: { image: { rememberSelection: true, platformId: 'first', modelId: 'native', background: 'transparent' } },
    readRecentNodeSettings: () => ({ image: { count: 2 } }),
    calculateGenerationSize() {},
  });
  const { platformId, model, count, background } = NodeManager.prototype.getNewNodeSettings.call(f.nm, 'image');
  assert.deepEqual({ platformId, model, count, background }, { platformId: 'first', model: 'native', count: 2, background: 'transparent' });
});

test('historical img2img keeps the recorded model but uses the reference image ratio, count and background', async () => {
  for (const transparent of [true, false]) {
    const nodes = new Map();
    const f = Object.assign(Object.create(NodeManager.prototype), {
      nodes,
      state: { connectionManager: { createConnection(_from, to) { assert.equal(nodes.get(to).data.ratioManuallySet, true); } } },
      measureImageSize: async (_url, _width, _height, checkTransparency) => {
        assert.equal(checkTransparency, true);
        return { width: 400, height: 300, transparent };
      },
      getIdleGenerationSize: (width, height) => ({ width, height }),
      findFreeNodePosition: () => ({ x: 0, y: 0 }),
      createNode(_type, _x, _y, options) {
        assert.equal(options?.usePreferences, false);
        const id = nodes.size + 1;
        nodes.set(id, { id, data: {} });
        return id;
      },
      reconcilePlatformData() {}, refreshGenerationNode() {}, selectNode() {},
      hasConnectedTextInput: () => false,
    });
    const request = { ratio: '3:4', count: 4, background: transparent ? 'opaque' : 'transparent', model: 'recorded' };
    await f.createPreviewDerivedNode({ url: '/history.png', meta: { request } }, 'img2img');
    assert.equal(nodes.get(1).data.ratio, '3:4');
    const data = nodes.get(2).data;
    assert.equal(data.model, 'recorded');
    assert.equal(data.ratio, '自定义');
    assert.equal(data.fitImage, true);
    assert.deepEqual([data.customRatioWidth, data.customRatioHeight], [4, 3]);
    assert.equal(data.count, 1);
    assert.equal(data.background, transparent ? 'transparent' : 'opaque');
  }
});

function canvasResultFixture() {
  const source = { id: 1, type: IMAGE_GENERATION_TYPE, x: 100, y: 120, w: 360, h: 300, data: {
    status: 'success', selectedResultIndex: -1,
    results: [{ status: 'error' },
      { id: 'first', status: 'success', url: '/first.png', width: 400, height: 300 },
      { id: 'second', status: 'success', url: '/second.png', width: 300, height: 500 }],
  } };
  const nodes = new Map([[source.id, source]]);
  let nextId = 2;
  const nm = Object.assign(Object.create(NodeManager.prototype), {
    nodes, state: {}, selectedId: source.id,
    measureImageSize: async (_url, width, height) => ({ width, height }),
    createNode(type, x, y) {
      const id = nextId++;
      nodes.set(id, { id, type, x, y, w: 300, h: 200, data: {} });
      return id;
    },
    applyImageGenerationSettings() {}, refreshGenerationNode() {}, calculateGenerationSize() {},
    selectNode(id) { this.selectedId = id; },
    findFreeNodePosition: () => ({ x: 0, y: 0 }),
  });
  nm.results = new GenerationResultManager(nm);
  return { nm, source, nodes };
}

for (const [action, measurement, replace] of [
  ['splitGenerationResult', 1, true],
  ['splitAllGenerationResults', 1, false],
  ['splitAllGenerationResults', 3, true],
]) test(`${action} stops if the source disappears during image measurement ${measurement}`, async () => {
  const { nm, source, nodes } = canvasResultFixture();
  let finishMeasure;
  let calls = 0;
  nm.measureImageSize = async (_url, width, height) => {
    if (++calls === measurement) await new Promise(resolve => { finishMeasure = resolve; });
    return { width, height };
  };
  const splitting = nm[action](source.id, 1);
  while (!finishMeasure) await new Promise(resolve => setImmediate(resolve));
  nodes.delete(source.id);
  if (replace) nodes.set(source.id, { ...source });
  finishMeasure();
  assert.equal(await splitting, false);
  assert.deepEqual([...nodes.keys()], replace ? [source.id] : []);
});

for (const [selectedIndex, expectedUrl, ratio, background] of [
  [-1, '/first.png', [4, 3], 'transparent'],
  [0, '/first.png', [4, 3], 'transparent'],
  [2, '/second.png', [3, 5], 'opaque'],
]) test(`toolbar reference uses exactly one result and its settings (selection ${selectedIndex})`, async (t) => {
  const { nm, source, nodes } = canvasResultFixture();
  source.data.selectedResultIndex = selectedIndex;
  nm.measureImageSize = async (url, width, height) => ({ width, height, transparent: url === '/first.png' });
  const connectionManager = Object.assign(Object.create(ConnectionManager.prototype), {
    state: { nodeManager: nm }, connections: [],
    createConnection(fromNodeId, toNodeId) { this.connections.push({ fromNodeId, toNodeId }); },
  });
  nm.state.connectionManager = connectionManager;
  nm.inlineIcon = () => '';
  let click;
  const createElement = () => ({
    dataset: {}, style: { setProperty() {} }, setAttribute() {}, getAttribute: () => '', appendChild() {}, append() {},
    addEventListener(type, handler) { if (type === 'click') click = handler; },
    classList: { remove() {} }, querySelectorAll: () => [],
  });
  const previousDocument = globalThis.document;
  globalThis.document = { createElement, body: createElement() };
  t.after(() => { globalThis.document = previousDocument; });
  nm.floatingToolbar = nm.createFloatingToolbar();
  await click({
    target: { closest: (selector) => selector === '.floating-toolbar-btn' ? { dataset: { action: 'map' } } : null },
    preventDefault() {}, stopPropagation() {},
  });
  const target = nodes.get(nm.selectedId);
  assert.deepEqual(nm.getGenerationInputs(target).map(({ value }) => value), [expectedUrl]);
  assert.deepEqual([target.data.customRatioWidth, target.data.customRatioHeight], ratio);
  assert.equal(target.data.count, 1);
  assert.equal(target.data.background, background);
});

test('canvas preview actions place derived nodes directly to the right even when occupied', async () => {
  const source = { id: 1, type: 'preview', x: 100, y: 120, w: 360, h: 300 };
  const blocker = { id: 2, x: 500, y: 100, w: 420, h: 260 };
  const nodes = new Map([[1, source], [2, blocker]]);
  const nm = Object.assign(Object.create(NodeManager.prototype), {
    nodes, state: {},
    measureImageSize: async () => ({ width: 400, height: 300 }),
    createNode(type, x, y) {
      const id = nodes.size + 1;
      nodes.set(id, { id, type, x, y, w: 300, h: 200, data: {} });
      return id;
    },
    applyImageGenerationSettings() {}, refreshGenerationNode() {}, selectNode() {},
  });
  const image = { url: '/preview.png', sourceNodeId: blocker.id };
  const id = await nm.handlePreviewImageAction('send', { nodeId: source.id, image });
  assert.deepEqual([nodes.get(id).x, nodes.get(id).y], [540, 120]);
  const explicit = await nm.createPreviewDerivedNode(image, 'split', {
    sourceNodeId: source.id, position: { x: 20, y: 40 },
  });
  assert.deepEqual([nodes.get(explicit).x, nodes.get(explicit).y], [20, 40]);
});

test('reference image transparency checks actual alpha values across the original image', async () => {
  const oldImage = globalThis.Image;
  const oldDocument = globalThis.document;
  try {
    globalThis.Image = class {
      naturalWidth = 2;
      naturalHeight = 257;
      set src(_url) { this.onload(); }
    };
    for (const alpha of [255, 0, 128]) {
      let currentY = 0;
      globalThis.document = { createElement: () => ({
        getContext: () => ({
          clearRect() {},
          drawImage(_image, _x, y) { currentY = y; },
          getImageData() { return { data: [0, 0, 0, currentY === 256 ? alpha : 255, 0, 0, 0, 255] }; },
        }),
      }) };
      const measured = await NodeManager.prototype.measureImageSize('/reference.png', 0, 0, true);
      assert.deepEqual(measured, { width: 2, height: 257, transparent: alpha < 255 });
    }
  } finally {
    globalThis.Image = oldImage;
    globalThis.document = oldDocument;
  }
});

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
  f.nm.setGenerationOption(1, 'background', 'transparent');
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
