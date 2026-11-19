import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasImageManager, canvasImageAttributes } from '../src/CanvasImageManager.js';
import { NodePreview } from '../src/NodePreview.js';
import { readFile } from 'node:fs/promises';

const tick = () => new Promise((resolve) => setImmediate(resolve));
function setup() {
  const previous = [globalThis.location, globalThis.getComputedStyle, globalThis.devicePixelRatio];
  globalThis.location = { origin: 'https://canvas.test' };
  globalThis.getComputedStyle = () => ({ objectFit: 'contain', visibility: 'visible' });
  globalThis.devicePixelRatio = 1;
  const images = [];
  const root = { querySelectorAll: () => images, contains: (image) => images.includes(image) };
  const image = () => ({
    dataset: { canvasOriginal: '/api/assets/images/x.png', canvasKey: 'preview:one', originalWidth: '4000', originalHeight: '2000' },
    isConnected: true,
    rect: { left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 },
    getBoundingClientRect() { return this.rect; },
    closest(selector) { return selector === '[data-node-id]' ? { dataset: { nodeId: '1' } } : null; },
    removeAttribute(name) { delete this[name]; },
  });
  images.push(image());
  const manager = new CanvasImageManager(root, { viewport: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600 }) } });
  const finish = () => { manager.destroy(); [globalThis.location, globalThis.getComputedStyle, globalThis.devicePixelRatio] = previous; };
  const resource = (edge) => ({ src: `shown-${edge}`, edge, width: 4000, height: 2000, bytes: 100, owned: false, version: '' });
  return { images, image, manager, finish, resource };
}

test('attributes retain original URL separately and never emit src', () => {
  const attrs = canvasImageAttributes('/api/assets/images/x.png?a="&b=2', 'stable-id', 4000, 2000);
  assert.ok(attrs.includes('data-canvas-original="/api/assets/images/x.png?a=&quot;&amp;b=2"'));
  assert.ok(!attrs.includes('src='));
});

test('415 falls back visibly under same queue, 503 backs off without original storm', async () => {
  for (const status of [415, 503]) {
    const f = setup();
    try {
      const requested = [];
      f.manager.loadResource = async (task) => {
        requested.push(task.edge);
        if (task.edge) { const error = new Error('unavailable'); error.status = status; throw error; }
        return f.resource(0);
      };
      f.manager.scan(); await tick();
      f.manager.scan(); await tick();
      f.manager.scan(); await tick();
      assert.deepEqual(requested, status === 415 ? [512, 0] : [512]);
      assert.equal(f.images[0].src, status === 415 ? 'shown-0' : undefined);
    } finally { f.finish(); }
  }
});

test('offscreen tile does not load; leaving buffer releases after grace', async () => {
  const f = setup();
  try {
    let loads = 0;
    f.manager.loadResource = async (task) => { loads++; return f.resource(task.edge); };
    f.images[0].rect.left = 2000; f.images[0].rect.right = 2300;
    f.manager.scan(); await tick();
    assert.equal(loads, 0);
    f.images[0].rect.left = 0; f.images[0].rect.right = 300;
    f.manager.scan(); await tick();
    assert.equal(loads, 1);
    f.images[0].rect.left = 2000; f.images[0].rect.right = 2300;
    f.manager.scan();
    assert.equal(f.images[0].src, 'shown-512');
    f.manager.records.get(f.images[0]).outsideSince -= 3100;
    f.manager.scan();
    assert.equal(f.images[0].src, undefined);
  } finally { f.finish(); }
});

test('innerHTML-equivalent replacement reuses existing decoded resource by stable identity', async () => {
  const f = setup();
  try {
    let loads = 0;
    f.manager.loadResource = async (task) => { loads++; return f.resource(task.edge); };
    f.manager.scan(); await tick();
    const old = f.images[0]; old.isConnected = false;
    f.images[0] = f.image();
    f.manager.rebind();
    assert.equal(f.images[0].src, 'shown-512');
    assert.equal(f.manager.records.has(old), false);
    f.manager.scan(); await tick();
    assert.equal(loads, 1);
  } finally { f.finish(); }
});

test('preview never emits original src and saved loadError does not block lightbox', () => {
  let opened;
  const node = { type: 'preview', data: { columns: 2, images: [{ id: 'stable', url: '/api/assets/images/x.png', loadError: true }] } };
  const preview = new NodePreview({ nodes: new Map([[1, node]]), state: { imageLightbox: { open: (value) => { opened = value; } } }, formatGenerationElapsed: () => '0s', inlineIcon: () => '' });
  const html = preview.renderPreviewBody(node);
  assert.ok(html.includes('data-canvas-original="/api/assets/images/x.png"'));
  assert.ok(!html.includes('src='));
  assert.ok(!html.includes('is-error'));
  assert.equal(preview.openPreviewImage(1, 'stable', false, null), true);
  assert.equal(opened.images[0].url, '/api/assets/images/x.png');
});

test('all generated template paths use display-only attributes and isolate natural dimensions', async () => {
  const source = await readFile(new URL('../src/NodeManager.js', import.meta.url), 'utf8');
  assert.ok(source.includes('canvasImageAttributes(input.value,'));
  assert.ok(source.includes('canvasImageAttributes(result.url,'));
  assert.ok(source.includes('canvasImageAttributes(data.image,'));
  assert.ok(!source.includes('canvasImageSrc'));
  const handler = await readFile(new URL('../src/NodeEventHandler.js', import.meta.url), 'utf8');
  assert.ok(handler.includes('.generation-tile-success img:not([data-canvas-original])'));
  assert.ok(handler.includes('.preview-image-media img:not([data-canvas-original])'));
});

test('real response loader reads headers and decodes derived blob rather than probing original', async () => {
  const f = setup();
  const before = { fetch: globalThis.fetch, Image: globalThis.Image, document: Object.getOwnPropertyDescriptor(globalThis, 'document'), create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const requests = [], decoded = [], revoked = [];
  try {
    globalThis.fetch = async (url, options) => {
      requests.push([url, options.cache]);
      return { ok: true, headers: new Headers({ 'X-Image-Width': '8000', 'X-Image-Height': '100', 'X-Image-Version': 'v2', 'X-Thumbnail-Original': '0' }), blob: async () => new Blob(['fixture']) };
    };
    URL.createObjectURL = () => 'blob:owned'; URL.revokeObjectURL = (url) => revoked.push(url);
    globalThis.Image = class { constructor() { throw new Error('window.Image may be replaced by an extension'); } };
    Object.defineProperty(globalThis, 'document', { configurable: true, value: {
      createElement(tagName) {
        assert.equal(tagName, 'img');
        return {
          naturalWidth: 512, naturalHeight: 6,
          set src(value) { this.value = value; queueMicrotask(() => this.onload?.()); },
          async decode() { decoded.push(this.value); },
          removeAttribute(name) { if (name === 'src') delete this.value; },
        };
      },
    } });
    const resource = await f.manager.loadResource({ url: '/api/assets/images/x.png', edge: 512, epoch: f.manager.epoch, controller: new AbortController() });
    assert.deepEqual(requests, [['/api/assets/images/x.png/thumbnail?edge=512', 'no-store']]);
    assert.deepEqual(decoded, ['blob:owned']);
    assert.equal(resource.width, 8000); assert.equal(resource.height, 100); assert.equal(resource.version, 'v2');
    assert.equal(resource.bytes, 512 * 6 * 4);
    assert.equal(resource.original, false);
    URL.revokeObjectURL(resource.src);
    assert.deepEqual(revoked, ['blob:owned']);
  } finally {
    f.finish();
    globalThis.fetch = before.fetch; globalThis.Image = before.Image;
    if (before.document) Object.defineProperty(globalThis, 'document', before.document);
    else delete globalThis.document;
    URL.createObjectURL = before.create; URL.revokeObjectURL = before.revoke;
  }
});

test('priority queue starts visible missing tasks before buffer prefetch', async () => {
  const manager = new CanvasImageManager(null);
  const order = [];
  manager.loadResource = async (task) => { order.push(task.url); return { src: task.url, edge: task.edge, bytes: 1, version: '', owned: false }; };
  await Promise.all([manager.requestResource('buffer', 256, 2), manager.requestResource('visible', 256, 0), manager.requestResource('upgrade', 512, 1)]);
  assert.deepEqual(order, ['visible', 'upgrade', 'buffer']);
  manager.destroy();
});

test('continuous tier changes eventually upgrade; downgrade requires 500ms stable demand', async () => {
  const f = setup(); const realNow = Date.now; let now = realNow(); Date.now = () => now;
  try {
    const edges = [];
    f.manager.loadResource = async (task) => { edges.push(task.edge); return f.resource(task.edge); };
    f.manager.scan(); await tick();
    for (let step = 1; step <= 5; step++) {
      now += 100;
      globalThis.devicePixelRatio = step % 2 ? 2 : 4;
      f.manager.scan(); await tick();
    }
    assert.deepEqual(edges, [512, 1024], '400ms max coalescing wait prevents starvation during continuous zoom');
    globalThis.devicePixelRatio = 1;
    Object.assign(f.images[0].rect, { width: 100, height: 100, right: 100, bottom: 100 });
    f.manager.scan(); await tick();
    now += 499; f.manager.scan(); await tick();
    assert.deepEqual(edges, [512, 1024]);
    now += 1; f.manager.scan(); await tick();
    assert.deepEqual(edges, [512, 1024, 256]);
  } finally { Date.now = realNow; f.finish(); }
});

test('shared decode gate never allows more than two candidate decodes', async () => {
  const manager = new CanvasImageManager(null);
  const gates = []; let active = 0, peak = 0;
  const work = Array.from({ length: 6 }, () => manager.withDecode(async () => {
    active++; peak = Math.max(peak, active);
    await new Promise((resolve) => gates.push(resolve));
    active--;
  }));
  for (let i = 0; i < 6; i++) { gates.splice(0).forEach((resolve) => resolve()); await tick(); }
  await Promise.all(work);
  assert.equal(peak, 2);
  manager.destroy();
});
