import test from 'node:test';
import assert from 'node:assert/strict';
import { ClipboardController } from '../src/ClipboardController.js';
import { ConnectionManager } from '../src/ConnectionManager.js';
import { EventRouter } from '../src/EventRouter.js';
import { NodeManager } from '../src/NodeManager.js';
import { NodeSerializer } from '../src/NodeSerializer.js';
import { PlatformResolver } from '../src/PlatformResolver.js';

const MIME = 'application/x-zhenhui-canvas-nodes';
const MARKER = 'zhenhui-canvas:nodes';

// Only browser/rendering/persistence boundaries are replaced. Clipboard parsing,
// snapshot creation, ID allocation, container membership and connections stay real.
function environment(t, preserve = true) {
  const listeners = new Map();
  const dom = {
    selection: '', activeElement: null,
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    async dispatch(type, event) {
      const handlers = listeners.get(type) || [];
      assert.equal(handlers.length, 1, `expected one registered ${type} handler`);
      await handlers[0](event);
    },
  };
  const globals = {
    document: dom,
    window: { getSelection: () => ({ toString: () => dom.selection }) },
    localStorage: {
      getItem: (key) => key === 'zhenhui-copy-preserve-connections' ? (preserve ? '1' : '0') : null,
    },
  };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return dom;
}

function element() {
  return { style: {}, classList: { toggle() {} }, setAttribute() {}, removeAttribute() {} };
}

function node(id, type = 'text', x = 10, y = 20, data = {}, w = 320, h = 220) {
  return { id, type, x, y, w, h, data, container: element() };
}

function manager(nodes = [], selected = [], projectId = 'canvas-A', connections = []) {
  const effects = { history: 0 };
  const nm = Object.assign(Object.create(NodeManager.prototype), {
    nodes: new Map(nodes.map((item) => [item.id, item])),
    nextId: Math.max(0, ...nodes.map((item) => item.id)) + 1,
    selectedIds: new Set(selected), selectedId: selected.at(-1) ?? null,
    clipboard: null, state: { projectId }, apiSettings: { platforms: [] },
    renderer: { createNodeElement: () => element() },
    updateParamPanels() {}, updateFloatingToolbar() {}, requestMinimapRender() {},
    scheduleHistory() { effects.history++; },
  });
  nm.serializer = new NodeSerializer(nm);
  nm.platforms = new PlatformResolver(nm);
  nm.clipboardController = new ClipboardController(nm);
  nm.state.nodeManager = nm;
  nm.state.connectionManager = Object.assign(Object.create(ConnectionManager.prototype), {
    state: nm.state, connections: structuredClone(connections),
    redrawConnection() {}, redraw() {},
  });
  return { nm, effects };
}

function payload() {
  return {
    version: 1, projectId: 'canvas-A',
    nodes: [{ id: 1, type: 'text', x: 10, y: 20, w: 320, h: 220, data: { text: 'transported' } }],
    connections: [],
  };
}

function transfer(entries = {}, { rejectCustom = false, files = [], items = [] } = {}) {
  const values = new Map(Object.entries(entries));
  return {
    files, items,
    getData: (type) => values.get(type) || '',
    setData(type, value) {
      if (rejectCustom && type === MIME) throw new Error('Custom clipboard MIME rejected');
      values.set(type, value);
    },
  };
}

function clipboardEvent(clipboardData, target = { tagName: 'DIV' }) {
  return { clipboardData, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
}

function routerFixture(nm) {
  const imported = [];
  const state = {
    nodeManager: nm, lastPointerWorld: { x: 500, y: 300 }, position: { x: 0, y: 0 }, scale: 1,
    app: { canvas: { getBoundingClientRect: () => ({ width: 1000, height: 600 }) } },
  };
  const router = new EventRouter(state, {
    NODE_CLIPBOARD_TYPE: MIME, NODE_CLIPBOARD_TEXT: MARKER,
    // main.js supplies this policy; this fixture tests EventRouter's use of it.
    isTextEditingTarget: (target) => Boolean(target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName)),
    imageFilesFromTransfer: (data) => [...(data?.files || [])].filter((file) => file.type.startsWith('image/')),
    importImageFiles: async (files, x, y) => { imported.push({ files, x, y }); },
    scheduleMinimapRender() {},
  });
  router.bindUIControls();
  return { state, imported };
}

const edges = [
  { fromNodeId: 1, toNodeId: 2 },
  { fromNodeId: 3, toNodeId: 1 },
  { fromNodeId: 2, toNodeId: 3 },
];

function source() {
  return manager([
    node(1, 'text', 10, 20, { text: '第一段\nsecond line', prompt: 'keep prompt', metadata: { tags: ['blue'] } }),
    node(2, 'text', 110, 80, { text: 'second', image: '/shared/image.png' }, 440, 260),
    node(3, 'text', 900, 900, { text: 'external' }),
  ], [1, 2], 'canvas-A', edges);
}

function connections(nm) {
  return nm.state.connectionManager.serializeConnections();
}

test('A copy → JSON → empty B clipboard preserves content/geometry with fresh IDs and only internal edges', (t) => {
  environment(t);
  const { nm: a } = source();
  assert.equal(a.copySelectedNodes(), true);
  const serialized = a.serializeCopiedNodes();
  const wire = JSON.parse(serialized);
  assert.equal(wire.version, 1);
  assert.equal(wire.projectId, 'canvas-A');
  assert.deepEqual(wire.nodes.map((item) => item.id), [1, 2]);
  assert.deepEqual(wire.connections, [
    { fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 3, toNodeId: 1 }, { fromNodeId: 2, toNodeId: 3 },
  ]);
  const { nm: b, effects } = manager([
    node(1, 'text', -100, -100, { text: 'B collision 1' }),
    node(2, 'text', -200, -200, { text: 'B collision 2' }),
    node(3, 'text', -300, -300, { text: 'B unrelated external ID' }),
  ], [], 'canvas-B');
  assert.equal(b.clipboard, null);
  assert.equal(b.pasteCopiedNodes(500, 300, serialized), true);
  const first = b.nodes.get(4);
  const second = b.nodes.get(5);
  assert.equal(b.nodes.size, 5);
  assert.deepEqual([first.id, first.x, first.y, first.w, first.h], [4, 450, 270, 320, 220]);
  assert.deepEqual([second.id, second.x, second.y, second.w, second.h], [5, 550, 330, 440, 260]);
  assert.equal(first.data.text, '第一段\nsecond line');
  assert.equal(first.data.prompt, 'keep prompt');
  assert.deepEqual(first.data.metadata, { tags: ['blue'] });
  assert.equal(second.data.text, 'second');
  assert.equal(second.data.image, '/shared/image.png');
  assert.deepEqual(connections(b), [{ fromNodeId: 4, toNodeId: 5 }]);
  assert.deepEqual([...b.state.selectedNodeIds], [4, 5]);
  assert.equal(effects.history, 1);
  assert.equal(b.nodes.get(1).data.text, 'B collision 1');
  assert.equal(b.nodes.get(2).data.text, 'B collision 2');
  assert.equal(b.nodes.get(3).data.text, 'B unrelated external ID');
  first.data.metadata.tags.push('edited');
  assert.deepEqual(a.nodes.get(1).data.metadata, { tags: ['blue'] });
  assert.deepEqual(a.clipboard.nodes[0].data.metadata, { tags: ['blue'] });
});

test('copying collapsed collection includes group descendants, remaps members and keeps hidden descendants unselected', (t) => {
  environment(t);
  const { nm: a } = manager([
    node(10, 'collection', 0, 0, { memberIds: [20], collapsed: true }),
    node(20, 'group', 20, 60, { memberIds: ['30', 40], columns: 2 }),
    node(30, 'text', 32, 112, { text: 'nested text' }),
    node(40, 'image-generation', 360, 112, { prompt: 'nested image', status: 'idle' }),
  ], [10]);
  assert.equal(a.copySelectedNodes(), true);
  assert.deepEqual(a.clipboard.nodes.map((item) => item.id), [10, 20, 30, 40]);
  const { nm: b } = manager([], [], 'canvas-B');
  assert.equal(b.pasteCopiedNodes(500, 300, a.serializeCopiedNodes()), true);
  assert.equal(b.nodes.size, 4);
  assert.deepEqual(b.nodes.get(1).data.memberIds, [2]);
  assert.deepEqual(b.nodes.get(2).data.memberIds, [3, 4]);
  assert.equal(b.containerParentId(2), 1);
  assert.equal(b.containerParentId(3), 2);
  assert.equal(b.containerParentId(4), 2);
  assert.equal(b.nodes.get(3).data.text, 'nested text');
  assert.equal(b.nodes.get(4).data.prompt, 'nested image');
  assert.equal(b.nodes.get(2).container.hidden, true);
  assert.equal(b.nodes.get(3).container.hidden, true);
  assert.equal(b.nodes.get(4).container.hidden, true);
  assert.deepEqual([...b.selectedIds], [1]);
  assert.deepEqual(a.nodes.get(20).data.memberIds, ['30', 40]);
});

test('copy and incoming system payload clear live generation state without changing source', (t) => {
  environment(t);
  const busy = {
    prompt: 'keep me', status: 'generating', results: [{ url: '/stale.png' }], elapsed: 42, error: 'old error',
    generationJobId: 'job', generationStartedAt: 123, generationBatchId: 'batch', generationPreviewIds: [9],
    generationRequest: { prompt: 'running' }, generationSnapshot: { model: 'old' },
  };
  const { nm: a } = manager([node(1, 'image-generation', 10, 20, structuredClone(busy))], [1]);
  assert.equal(a.copySelectedNodes(), true);
  assert.deepEqual(a.clipboard.nodes[0].data, {
    prompt: 'keep me', status: 'idle', results: [], elapsed: 0, error: '', generationJobId: '',
    generationStartedAt: 0, generationBatchId: '', generationPreviewIds: [], generationRequest: null, generationSnapshot: null,
  });
  assert.deepEqual(a.nodes.get(1).data, busy);
  // A different browser may supply an unnormalized generating snapshot.
  const incoming = payload();
  incoming.nodes[0].type = 'image-generation';
  incoming.nodes[0].data = busy;
  const { nm: b } = manager([], [], 'canvas-B');
  assert.equal(b.pasteCopiedNodes(500, 300, JSON.stringify(incoming)), true);
  const copied = b.nodes.get(1).data;
  assert.equal(copied.prompt, 'keep me');
  assert.deepEqual([
    copied.status, copied.results, copied.elapsed, copied.error, copied.generationJobId, copied.generationStartedAt,
    copied.generationBatchId, copied.generationPreviewIds, copied.generationRequest, copied.generationSnapshot,
  ], ['idle', [], 0, '', '', 0, '', [], null, null]);
  assert.deepEqual(incoming.nodes[0].data, busy);
});

for (const [name, projectId, want] of [
  ['same project keeps existing external endpoints in both directions', 'canvas-A', [
    { fromNodeId: 4, toNodeId: 5 }, { fromNodeId: 3, toNodeId: 4 }, { fromNodeId: 5, toNodeId: 3 },
  ]],
  ['missing source project keeps only internal edges', null, [{ fromNodeId: 4, toNodeId: 5 }]],
]) test(name, (t) => {
  environment(t);
  const { nm: a } = source();
  a.copySelectedNodes();
  const incoming = JSON.parse(a.serializeCopiedNodes());
  if (projectId === null) delete incoming.projectId;
  const { nm: b } = manager([node(3)], [], 'canvas-A');
  assert.equal(b.pasteCopiedNodes(500, 300, JSON.stringify(incoming)), true);
  assert.deepEqual(connections(b), want);
});

test('missing external endpoint is checked before allocation, even when its old ID becomes a new copy', (t) => {
  environment(t);
  const incoming = payload();
  incoming.nodes.push({ id: 2, type: 'text', x: 110, y: 80, w: 320, h: 220, data: { text: 'second' } });
  incoming.connections = [
    { fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 1, toNodeId: 4 }, { fromNodeId: 4, toNodeId: 2 },
  ];
  const { nm } = manager([node(3)], [], 'canvas-A');
  assert.equal(nm.nodes.has(4), false);
  assert.equal(nm.pasteCopiedNodes(500, 300, JSON.stringify(incoming)), true);
  assert.deepEqual(connections(nm), [{ fromNodeId: 4, toNodeId: 5 }]);
});

for (const preserve of [true, false]) test(`preserveConnections=${preserve} applies to copy and Alt duplication entry point`, (t) => {
  environment(t, preserve);
  const { nm, effects } = source();
  assert.equal(nm.copySelectedNodes(), true);
  assert.deepEqual(nm.clipboard.connections, preserve ? [
    { fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 3, toNodeId: 1 }, { fromNodeId: 2, toNodeId: 3 },
  ] : []);
  // NodeEventHandler's Alt+pointerdown calls this real entry point; no paste cache required.
  nm.clipboard = null;
  const idMap = nm.duplicateSelectedNodes();
  assert.deepEqual([...idMap], [[1, 4], [2, 5]]);
  assert.deepEqual([nm.nodes.get(4).x, nm.nodes.get(4).y, nm.nodes.get(5).x, nm.nodes.get(5).y], [10, 20, 110, 80]);
  assert.equal(nm.nodes.get(4).data.text, '第一段\nsecond line');
  assert.deepEqual(connections(nm), preserve ? [
    { fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 3, toNodeId: 1 }, { fromNodeId: 2, toNodeId: 3 },
    { fromNodeId: 4, toNodeId: 5 }, { fromNodeId: 3, toNodeId: 4 }, { fromNodeId: 5, toNodeId: 3 },
  ] : [
    { fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 3, toNodeId: 1 }, { fromNodeId: 2, toNodeId: 3 },
  ]);
  assert.equal(effects.history, 0, 'Alt drag owns its history transaction');
  const { nm: b } = manager([], [], 'canvas-B');
  assert.equal(nm.copySelectedNodes(), true);
  assert.equal(b.pasteCopiedNodes(500, 300, nm.serializeCopiedNodes()), true);
  assert.deepEqual(connections(b), preserve ? [{ fromNodeId: 1, toNodeId: 2 }] : []);
});

const invalidPayloads = [
  ['invalid JSON', () => '{'],
  ['unknown version', (p) => { p.version = 2; }],
  ['non-string project', (p) => { p.projectId = 7; }],
  ['empty nodes', (p) => { p.nodes = []; }],
  ['empty ID', (p) => { p.nodes[1].id = ''; }],
  ['duplicate ID', (p) => { p.nodes[1].id = 1; }],
  ['unknown type', (p) => { p.nodes[1].type = 'unknown'; }],
  ['inherited type name', (p) => { p.nodes[1].type = 'toString'; }],
  ['NaN JSON coordinate', (p) => JSON.stringify(p).replace('"x":110', '"x":NaN')],
  // JSON.stringify(Infinity/NaN) would silently turn them into null. Use raw JSON overflow.
  ['non-finite coordinate', (p) => JSON.stringify(p).replace('"x":110', '"x":1e400')],
  ['null numeric field', (p) => { p.nodes[1].y = null; }],
  ['negative size', (p) => { p.nodes[1].w = -1; }],
  ['zero size', (p) => { p.nodes[1].h = 0; }],
  ['null data', (p) => { p.nodes[1].data = null; }],
  ['array data', (p) => { p.nodes[1].data = []; }],
  ['non-string prompt', (p) => { p.nodes[1].data.prompt = 42; }],
  ['non-string image URL', (p) => { p.nodes[1].data.image = {}; }],
  ['non-array local references', (p) => { p.nodes[1].data.localReferences = {}; }],
  ['invalid local reference', (p) => { p.nodes[1].data.localReferences = [null]; }],
  ['invalid input order', (p) => { p.nodes[1].data.inputOrder = [42]; }],
  ['invalid preview image', (p) => { p.nodes[1].type = 'preview'; p.nodes[1].data.images = [null]; }],
  ['invalid generation result', (p) => { p.nodes[1].type = 'image-generation'; p.nodes[1].data.results = [null]; }],
  ['non-array connections', (p) => { p.connections = {}; }],
  ['null connection', (p) => { p.connections = [null]; }],
  ['invalid connection endpoint', (p) => { p.connections = [{ fromNodeId: 1, toNodeId: 0 }]; }],
  ['self connection', (p) => { p.connections = [{ fromNodeId: 1, toNodeId: 1 }]; }],
  ['unrelated connection', (p) => { p.connections = [{ fromNodeId: 8, toNodeId: 9 }]; }],
];

for (const [name, invalidate] of invalidPayloads) test(`reject ${name} atomically without using old clipboard`, (t) => {
  environment(t);
  const { nm, effects } = manager([node(10, 'text', 0, 0, { text: 'cached old content' })], [10]);
  nm.copySelectedNodes();
  const cached = structuredClone(nm.clipboard);
  const incoming = payload();
  incoming.nodes.push({ id: 2, type: 'text', x: 110, y: 80, w: 320, h: 220, data: { text: 'invalid second' } });
  const replacement = invalidate(incoming);
  const serialized = typeof replacement === 'string' ? replacement : JSON.stringify(incoming);
  const before = nm.serializeNodes();
  assert.equal(nm.clipboardController.parseCopiedNodes(serialized), null);
  assert.equal(nm.pasteCopiedNodes(500, 300, serialized), false);
  assert.deepEqual(nm.serializeNodes(), before);
  assert.deepEqual(connections(nm), []);
  assert.deepEqual(nm.clipboard, cached);
  assert.equal(nm.nextId, 11);
  assert.deepEqual([...nm.selectedIds], [10]);
  assert.equal(effects.history, 0);
});

for (const [x, y] of [[NaN, 0], [0, Infinity]]) test(`reject non-finite paste position ${x},${y} before creation`, (t) => {
  environment(t);
  const { nm, effects } = manager();
  assert.equal(nm.pasteCopiedNodes(x, y, JSON.stringify(payload())), false);
  assert.equal(nm.nodes.size, 0);
  assert.equal(effects.history, 0);
});

for (const rejectCustom of [false, true]) test(`registered copy/paste transports text/plain alone when custom MIME rejected=${rejectCustom}`, async (t) => {
  const dom = environment(t);
  const { nm: a } = source();
  const { state } = routerFixture(a);
  const written = transfer({}, { rejectCustom });
  const copy = clipboardEvent(written);
  await dom.dispatch('copy', copy);
  assert.equal(copy.defaultPrevented, true);
  const plain = written.getData('text/plain');
  assert.ok(plain.startsWith('zhenhui-canvas:nodes\n{'));
  assert.equal(JSON.parse(plain.slice(MARKER.length + 1)).nodes[0].data.text, '第一段\nsecond line');
  if (!rejectCustom) assert.equal(written.getData(MIME), plain.slice(MARKER.length + 1));
  const { nm: b } = manager([node(3)], [], 'canvas-B');
  state.nodeManager = b;
  assert.equal(b.clipboard, null);
  // Represents an OS/browser that stripped custom MIME, including CRLF conversion.
  const paste = clipboardEvent(transfer({ 'text/plain': plain.replace(/\n/g, '\r\n') }));
  await dom.dispatch('paste', paste);
  assert.equal(paste.defaultPrevented, true);
  assert.equal(b.nodes.get(4).data.text, '第一段\nsecond line');
  assert.deepEqual([b.nodes.get(4).x, b.nodes.get(4).y, b.nodes.get(5).x, b.nodes.get(5).y], [450, 270, 550, 330]);
  assert.deepEqual(connections(b), [{ fromNodeId: 4, toNodeId: 5 }]);
});

test('registered paste consumes custom MIME without text/plain or in-memory cache', async (t) => {
  const dom = environment(t);
  const { nm } = manager([], [], 'canvas-B');
  routerFixture(nm);
  const event = clipboardEvent(transfer({ [MIME]: JSON.stringify(payload()) }));
  await dom.dispatch('paste', event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(nm.nodes.get(1).data.text, 'transported');
  assert.deepEqual([nm.nodes.get(1).x, nm.nodes.get(1).y], [500, 300]);
});

for (const [name, values] of [
  ['plain marker', { 'text/plain': MARKER }],
  ['custom marker', { [MIME]: '1' }],
  ['both markers', { [MIME]: '1', 'text/plain': MARKER }],
]) test(`exact legacy ${name} still pastes same-page cache`, async (t) => {
  const dom = environment(t);
  const { nm } = manager([node(1, 'text', 10, 20, { text: 'same-page cached' })], [1]);
  nm.copySelectedNodes();
  routerFixture(nm);
  const event = clipboardEvent(transfer(values));
  await dom.dispatch('paste', event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(nm.nodes.get(2).data.text, 'same-page cached');
  assert.deepEqual([nm.nodes.get(2).x, nm.nodes.get(2).y], [500, 300]);
});

for (const [name, values] of [
  ['broken new plain payload', { 'text/plain': `${MARKER}\n{` }],
  ['empty new payload', { 'text/plain': `${MARKER}\n` }],
  ['broken custom payload with legacy text', { [MIME]: '{', 'text/plain': MARKER }],
  ['legacy custom with unrelated text', { [MIME]: '1', 'text/plain': 'ordinary copied text' }],
  ['marker substring', { 'text/plain': `${MARKER} suffix` }],
]) test(`registered paste does not fall back to cache for ${name}`, async (t) => {
  const dom = environment(t);
  const { nm, effects } = manager([node(1, 'text', 10, 20, { text: 'must not paste' })], [1]);
  nm.copySelectedNodes();
  routerFixture(nm);
  const event = clipboardEvent(transfer(values));
  await dom.dispatch('paste', event);
  assert.equal(nm.nodes.size, 1);
  assert.equal(nm.nextId, 2);
  assert.equal(effects.history, 0);
  assert.equal(event.defaultPrevented, false);
});

test('image paste takes priority over valid node payload and cached nodes', async (t) => {
  const dom = environment(t);
  const { nm, effects } = manager([node(1)], [1]);
  nm.copySelectedNodes();
  const { imported } = routerFixture(nm);
  const image = { name: 'clipboard.png', type: 'image/png' };
  const event = clipboardEvent(transfer({ [MIME]: JSON.stringify(payload()), 'text/plain': MARKER }, { files: [image] }));
  await dom.dispatch('paste', event);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(imported, [{ files: [image], x: 500, y: 300 }]);
  assert.equal(nm.nodes.size, 1);
  assert.equal(effects.history, 0);
});

test('file clipboard items never trigger node paste when image extraction returns none', async (t) => {
  const dom = environment(t);
  const { nm } = manager();
  const { imported } = routerFixture(nm);
  const event = clipboardEvent(transfer({ [MIME]: JSON.stringify(payload()) }, { items: [{ kind: 'file', type: 'application/pdf' }] }));
  await dom.dispatch('paste', event);
  assert.equal(nm.nodes.size, 0);
  assert.deepEqual(imported, []);
  assert.equal(event.defaultPrevented, false);
});

for (const [name, target, active, selection] of [
  ['input target', { tagName: 'INPUT' }, null, ''],
  ['textarea target', { tagName: 'TEXTAREA' }, null, ''],
  ['select target', { tagName: 'SELECT' }, null, ''],
  ['contenteditable target', { tagName: 'DIV', isContentEditable: true }, null, ''],
  ['focused input', { tagName: 'DIV' }, { tagName: 'INPUT' }, ''],
  ['focused contenteditable', { tagName: 'DIV' }, { tagName: 'DIV', isContentEditable: true }, ''],
  ['ordinary text selection', { tagName: 'DIV' }, null, 'selected page text'],
]) test(`copy and paste leave ${name} to browser`, async (t) => {
  const dom = environment(t);
  dom.activeElement = active;
  dom.selection = selection;
  const { nm, effects } = manager([node(1)], [1]);
  routerFixture(nm);
  const data = transfer({ [MIME]: JSON.stringify(payload()), 'text/plain': 'original text' });
  const copy = clipboardEvent(data, target);
  await dom.dispatch('copy', copy);
  assert.equal(copy.defaultPrevented, false);
  assert.equal(data.getData('text/plain'), 'original text');
  assert.equal(nm.clipboard, null);
  const paste = clipboardEvent(data, target);
  await dom.dispatch('paste', paste);
  assert.equal(paste.defaultPrevented, false);
  assert.equal(nm.nodes.size, 1);
  assert.equal(effects.history, 0);
});

test('reject numeric data.text in second node before any nodes or DOM are created', (t) => {
  environment(t);
  const { nm, effects } = manager([
    node(10, 'text', 0, 0, { text: 'existing selected node' }),
    node(11, 'text', 100, 0, { text: 'existing source' }),
  ], [10], 'canvas-B', [{ fromNodeId: 11, toNodeId: 10 }]);
  nm.copySelectedNodes();
  const cached = structuredClone(nm.clipboard);
  // Keep real parseCopiedNodes/createNodeFromSnapshot/createNodeElement dispatch.
  // The existing renderer boundary deliberately adds no validation: production
  // must reject the whole payload before creation, even if rendering accepts it.
  // Track actual appendChild effects rather than making the boundary throw.
  nm.layer = {
    children: [nm.nodes.get(10).container, nm.nodes.get(11).container],
    appendChild(child) { this.children.push(child); },
  };
  const beforeNodes = nm.serializeNodes();
  const beforeDom = [...nm.layer.children];
  const incoming = payload();
  incoming.nodes.push({ id: 2, type: 'text', x: 110, y: 80, w: 320, h: 220, data: { text: 42 } });
  incoming.connections = [{ fromNodeId: 1, toNodeId: 2 }];
  const accepted = nm.pasteCopiedNodes(500, 300, JSON.stringify(incoming));
  assert.deepEqual({
    accepted, nodes: nm.serializeNodes(), dom: nm.layer.children,
    connections: connections(nm), selectedIds: [...nm.selectedIds], selectedId: nm.selectedId,
    clipboard: nm.clipboard, history: effects.history,
  }, {
    accepted: false, nodes: beforeNodes, dom: beforeDom,
    connections: [{ fromNodeId: 11, toNodeId: 10 }], selectedIds: [10], selectedId: 10,
    clipboard: cached, history: 0,
  });
});

for (const failure of ['render', 'append']) test(`failed ${failure} of second copy rolls back nodes, DOM and ID allocation`, (t) => {
  environment(t);
  const { nm, effects } = manager([node(10, 'text', 0, 0, { text: 'existing' })], [10], 'canvas-B');
  const original = nm.nodes.get(10);
  const children = [original.container];
  let rendered = 0;
  nm.renderer.createNodeElement = () => {
    if (++rendered === 2 && failure === 'render') throw new Error('render failed');
    return { ...element(), remove() { const index = children.indexOf(this); if (index >= 0) children.splice(index, 1); } };
  };
  nm.layer = {
    appendChild(child) {
      children.push(child);
      if (children.length === 3 && failure === 'append') throw new Error('append failed');
    },
  };
  const incoming = payload();
  incoming.nodes.push({ id: 2, type: 'text', x: 110, y: 80, w: 320, h: 220, data: { text: 'second' } });
  incoming.connections = [{ fromNodeId: 1, toNodeId: 2 }];
  assert.equal(nm.pasteCopiedNodes(500, 300, JSON.stringify(incoming)), false);
  assert.deepEqual([...nm.nodes], [[10, original]]);
  assert.deepEqual(children, [original.container]);
  assert.equal(nm.nextId, 11);
  assert.deepEqual([...nm.selectedIds], [10]);
  assert.equal(nm.selectedId, 10);
  assert.deepEqual(connections(nm), []);
  assert.equal(effects.history, 0);
});

test('cross-project paste remaps inputOrder node prefixes and preserves text order, image suffix and local keys', (t) => {
  environment(t);
  // getGenerationInputs uses nodeId:text, nodeId:image:resultId and local:index.
  // A colon inside resultId makes preservation of the entire suffix observable.
  const { nm: a } = manager([
    node(10, 'text', 0, 0, { text: 'first source' }),
    node(20, 'text', 100, 0, { text: 'second source' }),
    node(30, 'text', 200, 0, {
      text: 'consumer', localReferences: ['/local.png'],
      inputOrder: ['20:text', '10:text', '40:image:uuid:tail', 'local:0'],
    }),
    node(40, 'image-generation', 300, 0, {
      status: 'success', results: [{ id: 'uuid:tail', status: 'success', url: '/result.png' }],
    }),
  ], [10, 20, 30, 40], 'canvas-A', [
    { fromNodeId: 10, toNodeId: 30 }, { fromNodeId: 20, toNodeId: 30 }, { fromNodeId: 40, toNodeId: 30 },
  ]);
  assert.equal(a.copySelectedNodes(), true);
  const { nm: b } = manager([node(100)], [], 'canvas-B');
  assert.equal(b.pasteCopiedNodes(500, 300, a.serializeCopiedNodes()), true);
  const copiedConsumer = b.nodes.get(103);
  assert.deepEqual(b.getGenerationInputs(copiedConsumer).map(({ key, value }) => ({ key, value })), [
    { key: '102:text', value: 'second source' },
    { key: '101:text', value: 'first source' },
    { key: '104:image:uuid:tail', value: '/result.png' },
    { key: 'local:0', value: '/local.png' },
  ]);
  assert.deepEqual(copiedConsumer.data.inputOrder, ['102:text', '101:text', '104:image:uuid:tail', 'local:0']);
  assert.deepEqual(a.nodes.get(30).data.inputOrder, ['20:text', '10:text', '40:image:uuid:tail', 'local:0']);
});

for (const targetProject of ['canvas-B', 'canvas-A']) test(`external inputOrder keys removed before allocation cannot override copied keys in ${targetProject}`, (t) => {
  environment(t);
  const { nm: a } = manager([
    node(10, 'text', 0, 0, { text: 'first source' }),
    node(20, 'text', 100, 0, { text: 'second source' }),
    node(30, 'text', 200, 0, { text: 'consumer', inputOrder: ['10:text', '20:text', '100:text'] }),
    node(100, 'text', 300, 0, { text: 'external source' }),
  ], [10, 20, 30], 'canvas-A', [
    { fromNodeId: 10, toNodeId: 30 }, { fromNodeId: 20, toNodeId: 30 }, { fromNodeId: 100, toNodeId: 30 },
  ]);
  assert.equal(a.copySelectedNodes(), true);
  // External 100 is absent in B (or was deleted in A) and becomes a copied ID.
  const { nm: b } = manager([node(99)], [], targetProject);
  assert.equal(b.pasteCopiedNodes(500, 300, a.serializeCopiedNodes()), true);
  assert.deepEqual(b.getGenerationInputs(b.nodes.get(102)).map(({ key, value }) => ({ key, value })), [
    { key: '100:text', value: 'first source' },
    { key: '101:text', value: 'second source' },
  ]);
  assert.deepEqual(b.nodes.get(102).data.inputOrder, ['100:text', '101:text']);
  assert.deepEqual(connections(b), [{ fromNodeId: 100, toNodeId: 102 }, { fromNodeId: 101, toNodeId: 102 }]);
  assert.deepEqual(a.nodes.get(30).data.inputOrder, ['10:text', '20:text', '100:text']);
});

test('same-project paste remaps copied inputOrder keys while retaining existing external source and local keys', (t) => {
  environment(t);
  const { nm: a } = manager([
    node(10, 'text', 0, 0, { text: 'first source' }),
    node(20, 'text', 100, 0, { text: 'second source' }),
    node(30, 'text', 200, 0, {
      text: 'consumer', localReferences: ['/local.png'],
      inputOrder: ['50:text', '20:text', '10:text', 'local:0'],
    }),
    node(50, 'text', 300, 0, { text: 'external source' }),
  ], [10, 20, 30], 'canvas-A', [
    { fromNodeId: 10, toNodeId: 30 }, { fromNodeId: 20, toNodeId: 30 }, { fromNodeId: 50, toNodeId: 30 },
  ]);
  assert.equal(a.copySelectedNodes(), true);
  const { nm: b } = manager([node(50, 'text', 300, 0, { text: 'external source' })], [], 'canvas-A');
  assert.equal(b.pasteCopiedNodes(500, 300, a.serializeCopiedNodes()), true);
  const copiedConsumer = b.nodes.get(53);
  assert.deepEqual(b.getGenerationInputs(copiedConsumer).map(({ key, value }) => ({ key, value })), [
    { key: '50:text', value: 'external source' },
    { key: '52:text', value: 'second source' },
    { key: '51:text', value: 'first source' },
    { key: 'local:0', value: '/local.png' },
  ]);
  assert.deepEqual(copiedConsumer.data.inputOrder, ['50:text', '52:text', '51:text', 'local:0']);
  assert.deepEqual(a.nodes.get(30).data.inputOrder, ['50:text', '20:text', '10:text', 'local:0']);
});
