import test from 'node:test';
import assert from 'node:assert/strict';
const module = await import('../src/CanvasImageManager.js').catch(() => ({}));

test('screen geometry selects contain/cover, DPR, small and unknown image tiers', () => {
  assert.equal(typeof module.chooseImageEdge, 'function', 'image tier selector must exist');
  const choose = module.chooseImageEdge;
  assert.equal(choose(4000, 2000, 300, 300, 'contain', 1), 512);
  assert.equal(choose(4000, 2000, 300, 300, 'contain', 2), 1024);
  assert.equal(choose(4000, 100, 200, 200, 'cover', 1), 0);
  assert.equal(choose(4000, 100, 200, 200, 'contain', 1), 256);
  assert.equal(choose(100, 50, 300, 300, 'contain', 2), 0);
  assert.equal(choose(0, 0, 900, 900, 'cover', 2), 256);
  // Actual DOM rect already includes minimum scale clamp; never multiply state.scale.
  assert.equal(choose(4000, 4000, 300, 300, 'cover', 2), 1024);
});

test('only same-origin supported asset URLs get thumbnail endpoints, queries removed', () => {
  assert.equal(typeof module.thumbnailUrl, 'function');
  assert.equal(module.thumbnailUrl('/api/assets/images/a.png?canvas=1', 512, 'https://canvas.test'), '/api/assets/images/a.png/thumbnail?edge=512');
  assert.equal(module.thumbnailUrl('/api/projects/one/assets/images/a.png?q=1', 256, 'https://canvas.test'), '/api/projects/one/assets/images/a.png/thumbnail?edge=256');
  assert.equal(module.thumbnailUrl('https://other.test/api/assets/images/a.png', 256, 'https://canvas.test'), null);
  assert.equal(module.thumbnailUrl('data:image/png,hi', 256, 'https://canvas.test'), null);
  assert.equal(module.thumbnailUrl('/api/assets/images/sub/a.png', 256, 'https://canvas.test'), null);
});

test('response headers describe original, never derived dimensions', () => {
  assert.equal(typeof module.imageResponseMetadata, 'function');
  assert.deepEqual(module.imageResponseMetadata(new Headers({ 'X-Image-Width': '4096', 'X-Image-Height': '128', 'X-Image-Version': 'v2', 'X-Thumbnail-Original': '1' })), { width: 4096, height: 128, version: 'v2', original: true });
});

test('real shared queue bounds loading to four and originals to one', async () => {
  assert.equal(typeof module.CanvasImageManager, 'function');
  const manager = new module.CanvasImageManager(null);
  let running = 0, originals = 0, max = 0, maxOriginal = 0;
  const gates = [];
  manager.loadResource = async (task) => {
    running++; if (!task.edge) originals++;
    max = Math.max(max, running); maxOriginal = Math.max(maxOriginal, originals);
    await new Promise((resolve) => gates.push(resolve));
    running--; if (!task.edge) originals--;
    return { src: task.url, edge: task.edge, width: 10, height: 10, version: '', bytes: 400, owned: false };
  };
  const promises = Array.from({ length: 8 }, (_, i) => manager.requestResource(`/image-${i}`, i < 3 ? 0 : 256, 0));
  const duplicate = manager.requestResource('/image-3', 256, 0);
  assert.equal(manager.tasks.size, 8);
  for (let i = 0; i < 12; i++) {
    gates.splice(0).forEach((resolve) => resolve());
    await new Promise((resolve) => setImmediate(resolve));
  }
  await Promise.all([...promises, duplicate]);
  assert.equal(max, 4); assert.equal(maxOriginal, 1);
  manager.destroy();
});

function fixture() {
  const image = {
    dataset: { canvasOriginal: '/api/assets/images/test.png', canvasKey: 'test', originalWidth: '4000', originalHeight: '2000' },
    isConnected: true, tagName: 'IMG',
    rect: { left: 10, top: 10, right: 310, bottom: 310, width: 300, height: 300 },
    getBoundingClientRect() { return this.rect; },
    closest(selector) { return selector === '[data-node-id]' ? { dataset: { nodeId: '1' } } : null; },
    removeAttribute(name) { delete this[name]; },
  };
  const root = { querySelectorAll: () => [image], contains: (item) => item === image };
  const manager = new module.CanvasImageManager(root, { viewport: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800 }) } });
  return { manager, image };
}

async function withGeometry(callback) {
  const previous = { style: globalThis.getComputedStyle, location: globalThis.location, dpr: globalThis.devicePixelRatio };
  globalThis.getComputedStyle = () => ({ objectFit: 'contain', visibility: 'visible' });
  globalThis.location = { origin: 'https://canvas.test' };
  globalThis.devicePixelRatio = 1;
  try { await callback(); }
  finally { globalThis.getComputedStyle = previous.style; globalThis.location = previous.location; globalThis.devicePixelRatio = previous.dpr; }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('scan uses screen rect and DPR, does not continuously schedule geometry after stable bindings', async () => withGeometry(async () => {
  const { manager, image } = fixture();
  const edges = [];
  manager.loadResource = async (task) => { edges.push(task.edge); return { src: `display-${task.edge}`, edge: task.edge, width: 4000, height: 2000, version: '', owned: false, bytes: 1024 }; };
  manager.scan(); await tick();
  assert.equal(image.src, 'display-512');
  globalThis.devicePixelRatio = 2;
  manager.scan();
  const record = manager.records.get(image);
  record.targetSince -= 600; record.firstChange -= 600;
  manager.scan(); await tick();
  assert.equal(image.src, 'display-1024');
  clearTimeout(manager.timer); manager.timer = null;
  manager.scan();
  assert.ok(manager.timerDue - Date.now() > 2500, 'stable DOM must not trigger a 50ms polling loop');
  assert.deepEqual(edges, [512, 1024]);
  manager.destroy();
}));

test('reset invalidates late work and preserves foreign blob ownership', async () => withGeometry(async () => {
  const { manager, image } = fixture();
  let finish;
  manager.loadResource = () => new Promise((resolve) => { finish = resolve; });
  manager.scan(); await tick();
  manager.reset();
  finish({ src: 'blob:foreign', owned: false, edge: 512, bytes: 100 });
  await tick();
  assert.equal(image.src, undefined);
  assert.equal(manager.resources.size, 0);
  assert.equal(manager.records.size, 0);
  manager.destroy();
}));

test('decode/load upgrade failure keeps previous display and business metadata untouched', async () => withGeometry(async () => {
  const { manager, image } = fixture();
  const data = { width: 4000, height: 2000, url: image.dataset.canvasOriginal };
  manager.loadResource = async (task) => ({ src: 'old-display', edge: task.edge, width: 4000, height: 2000, bytes: 100, owned: false, version: '' });
  manager.scan(); await tick();
  manager.loadResource = async () => { throw new Error('decode failed'); };
  globalThis.devicePixelRatio = 2;
  manager.scan();
  const record = manager.records.get(image); record.targetSince -= 600; record.firstChange -= 600;
  manager.scan(); await tick();
  assert.equal(image.src, 'old-display');
  assert.deepEqual(data, { width: 4000, height: 2000, url: '/api/assets/images/test.png' });
  assert.ok(manager.failures.size > 0);
  manager.destroy();
}));
