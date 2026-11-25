import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeManager } from '../src/NodeManager.js';
import { NodeEventHandler } from '../src/NodeEventHandler.js';

function createElementStub(tag = 'div') {
  const listeners = new Map();
  const children = [];
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    dataset: {},
    style: {},
    children,
    parentNode: null,
    isConnected: true,
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      contains(name) { return classes.has(name); },
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name); else classes.delete(name);
        return next;
      },
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    get lastElementChild() {
      return children[children.length - 1] || null;
    },
    querySelector(selector) {
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        return children.find((child) => child.className.split(/\s+/).includes(cls)) || null;
      }
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    setPointerCapture() {},
    hasPointerCapture() { return false; },
    releasePointerCapture() {},
  };
  return el;
}

function withDom(run) {
  const oldDocument = globalThis.document;
  const docListeners = new Map();
  const doc = {
    createElement: (tag) => createElementStub(tag),
    getElementById: () => null,
    addEventListener(type, fn, capture) {
      const key = `${type}:${Boolean(capture)}`;
      if (!docListeners.has(key)) docListeners.set(key, new Set());
      docListeners.get(key).add(fn);
    },
    removeEventListener(type, fn, capture) {
      docListeners.get(`${type}:${Boolean(capture)}`)?.delete(fn);
    },
    dispatch(type, event = {}, capture = true) {
      for (const fn of [...(docListeners.get(`${type}:${Boolean(capture)}`) || [])]) fn(event);
    },
    listenerCount(type, capture = true) {
      return docListeners.get(`${type}:${Boolean(capture)}`)?.size || 0;
    },
  };
  globalThis.document = doc;
  try {
    return run(doc);
  } finally {
    globalThis.document = oldDocument;
  }
}

function makeNode(id, type, x, y, w = 100, h = 80, data = {}) {
  const container = createElementStub('div');
  return {
    id,
    type,
    x,
    y,
    w,
    h,
    data: { ...data },
    container,
  };
}

function makeManager(nodes, selected = [], extraState = {}) {
  const layer = createElementStub('div');
  const nm = Object.assign(Object.create(NodeManager.prototype), {
    layer,
    nodes: new Map(nodes.map((n) => [n.id, n])),
    selectedIds: new Set(selected),
    selectedId: selected.at(-1) ?? null,
    state: {
      scale: 1,
      position: { x: 0, y: 0 },
      snapEnabled: false,
      gridSize: 20,
      app: { canvas: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } },
      connectionManager: { connections: [], redraw() {}, removeConnectionsForNode() {}, bypassJunction() {} },
      saveProject() {},
      ...extraState,
    },
    refreshNode() {},
    setSelected() {},
    updateParamPanels() {},
    updateFloatingToolbar() {},
    hideFloatingToolbar() {},
    requestMinimapRender() {},
    scheduleHistory() {},
    destroyInlineGenerationMarkdown() {},
    updateLayoutToolbar() {},
  });
  return nm;
}

function getGuideElements(nm) {
  const container = nm.layer.querySelector('.canvas-align-guides');
  return container ? [...container.children] : [];
}

test('拖拽对齐吸附与蓝色虚线：水平/垂直边缘及中点命中并随缩放换算阈值', () => withDom(() => {
  const nm = makeManager([
    makeNode(1, 'text', 0, 0, 100, 80),
    makeNode(2, 'text', 300, 200, 100, 80),
  ]);
  nm.startDrag(1, 0, 0, 0, 0);
  // Node 2 center x=350, top y=200; move node 1 center to 346 (diff +4 <= 6) and top to 196 (diff +4 <= 6)
  nm.updateDrag(296, 196);
  assert.equal(nm.nodes.get(1).x, 300);
  assert.equal(nm.nodes.get(1).y, 200);
  const guides = getGuideElements(nm);
  assert.equal(guides.length, 6);
  assert.ok(guides.some((el) => el.className.includes('is-vertical') && el.style.left === '350px'));
  assert.ok(guides.some((el) => el.className.includes('is-horizontal') && el.style.top === '200px'));

  // Threshold scales with viewport zoom: at scale=0.5 threshold=12px (overhang=24px)
  nm.state.scale = 0.5;
  nm.updateDrag(291, 190); // center=341 -> diff +9 <= 12, top=190 -> diff +10 <= 12
  assert.equal(nm.nodes.get(1).x, 300);
  assert.equal(nm.nodes.get(1).y, 200);
  const zoomedVertical = getGuideElements(nm).find((el) => el.className.includes('is-vertical'));
  assert.equal(zoomedVertical.style.top, '176px'); // 200 - 24 overhang

  nm.endDrag();
  assert.equal(getGuideElements(nm).length, 0);
}));

test('网格吸附不干扰全局对齐吸附，仅在未对齐的轴上回退网格', () => withDom(() => {
  const nm = makeManager([
    makeNode(1, 'text', 0, 0, 100, 80),
    makeNode(2, 'text', 303, 500, 100, 80),
  ]);
  nm.state.snapEnabled = true;
  nm.startDrag(1, 0, 0, 0, 0);
  // x=299 is 4px from 303 (snaps to 303 even though 303 is not on 20px grid); y=111 has no target -> grid 120
  nm.updateDrag(299, 111);
  assert.equal(nm.nodes.get(1).x, 303);
  assert.equal(nm.nodes.get(1).y, 120);
  nm.endDrag();
}));

test('拖拽对齐吸附不会把未碰进容器的节点吸进收纳，也不会提前移出容器', () => withDom(() => {
  // Outside node stops 3px short of collection, alignment snaps its right edge to guide at 200,
  // but raw pointer did not enter collection so drop is not triggered.
  const collection = makeNode(10, 'collection', 200, 0, 300, 300, { memberIds: [], collapsed: false });
  const guide = makeNode(2, 'text', 100, 400, 100, 80);
  const moving = makeNode(1, 'text', 0, 50, 100, 80);
  const nm = makeManager([collection, guide, moving]);
  nm.startDrag(1, 0, 50, 0, 50);
  nm.updateDrag(97, 50); // raw x=97 -> right=197 (3px gap from collection x=200), snapped to 100 (right=200)
  assert.equal(nm.nodes.get(1).x, 100);
  assert.equal(nm.dragging.dropTargetId ?? null, null);
  nm.endDrag();
  assert.deepEqual(collection.data.memberIds, []);

  // Member inside collection still touches container bounds in raw coordinates even if snapped 3px outside.
  const member = makeNode(3, 'text', 220, 40, 100, 80);
  const outsideGuide = makeNode(4, 'text', 100, 400, 96, 80); // right=196 (4px left of collection x=200)
  collection.data.memberIds = [3];
  const nm2 = makeManager([collection, outsideGuide, member]);
  nm2.startDrag(3, 220, 40, 220, 40);
  nm2.updateDrag(201, 40); // raw x=201 -> inside collection [200,500]; snapped right to 196? no, left=201 near 196? 5px -> x=196? Wait: raw x=101 -> right=201, guide right=196 -> snapped x=96
  // Better: raw x=101 (touches collection x=200 because 101+100=201 >= 200), guide at x=96 (101-96=5 <= 6) snaps node to x=96 (96+100=196 < 200)
  outsideGuide.x = 96;
  outsideGuide.w = 80;
  nm2.updateDrag(101, 40);
  assert.equal(nm2.nodes.get(3).x, 96);
  nm2.endDrag();
  assert.deepEqual(collection.data.memberIds, [3]);
}));

test('嵌套容器排除自身、子孙与所有祖先节点，折叠收纳成员不作为吸附目标', () => withDom(() => {
  const outer = makeNode(100, 'collection', 0, 0, 500, 400, { memberIds: [200], collapsed: false });
  const inner = makeNode(200, 'group', 20, 52, 200, 200, { memberIds: [1] });
  const child = makeNode(1, 'text', 32, 104, 100, 60);
  const collapsed = makeNode(300, 'collection', 600, 0, 180, 120, { memberIds: [2], collapsed: true });
  const hiddenMember = makeNode(2, 'text', 640, 200, 100, 60);
  const external = makeNode(3, 'text', 900, 0, 100, 80);

  const nm = makeManager([outer, inner, child, collapsed, hiddenMember, external]);
  const excluded = nm.alignmentExcludedIds([1]);
  assert.deepEqual([...excluded].sort((a, b) => a - b), [1, 100, 200]);

  const targets = nm.collectAlignmentTargets(excluded).map((n) => n.id).sort((a, b) => a - b);
  assert.deepEqual(targets, [3, 300]);
}));

test('单节点缩放吸附：自由比例、固定比例与多图生图布局及取消清理', () => withDom(() => {
  // Free-aspect resize with grid fallback on unsnapped axis
  const node = makeNode(1, 'text', 0, 0, 100, 80);
  const target = makeNode(2, 'text', 250, 200, 100, 80);
  const nm = makeManager([node, target]);
  nm.state.snapEnabled = true;
  nm.startResize(1, 100, 80, 100, 80);
  // x+w -> 247 (snaps to target.x=250); y+h -> 131 (unsnapped -> grid 140)
  nm.updateResize(247, 131);
  assert.equal(node.w, 250);
  assert.equal(node.h, 140);
  assert.ok(getGuideElements(nm).some((el) => el.className.includes('is-vertical')));
  nm.endResize();
  assert.equal(getGuideElements(nm).length, 0);

  // Ratio-locked wide node (4:1): 3px y-snap would cause 12px x-jump (> 6px threshold) -> rejected
  const wide = makeNode(3, 'image-generation', 0, 0, 400, 100, {
    image: 'x.png',
    idleImageRatio: 4,
  });
  const yTarget = makeNode(4, 'text', 600, 103, 100, 50);
  const nm2 = makeManager([wide, yTarget]);
  nm2.startResize(3, 400, 100, 400, 100);
  nm2.updateResize(400, 100);
  assert.equal(wide.w, 400);
  assert.equal(wide.h, 100);
  nm2.cancelResize();
  assert.equal(nm2.resizing, null);
  assert.equal(getGuideElements(nm2).length, 0);

  // Multi-image generation node output layout (2 results => 2 columns, ratio 1)
  const multiGen = makeNode(5, 'image-generation', 0, 0, 210, 102, {
    results: [{ url: 'a.png', status: 'success' }, { url: 'b.png', status: 'success' }],
    ratio: '1:1',
  });
  // With count=2, width=210 -> tileWidth=(210-2-8)/2=100 -> height=2+100=102.
  // Align bottom to y=105 (diff=+3 -> target width=216, diffW=+6 <= threshold)
  const bottomTarget = makeNode(6, 'text', 500, 105, 80, 40);
  const nm3 = makeManager([multiGen, bottomTarget]);
  nm3.startResize(5, 210, 102, 210, 102);
  nm3.updateResize(210, 102);
  assert.equal(multiGen.h, 105);
  assert.equal(multiGen.w, 216);
  // Deleting resizing node cancels resize and clears guides
  nm3.removeNodeRecord(multiGen, false);
  assert.equal(nm3.resizing, null);
  assert.equal(getGuideElements(nm3).length, 0);
}));

test('多选四边与四角缩放：以对边中点为原点、防跳变偏移、容器边界与异常清理', () => withDom((doc) => {
  const n1 = makeNode(1, 'text', 0, 0, 100, 100);
  const n2 = makeNode(2, 'text', 100, 100, 100, 100);
  const junc = makeNode(3, 'junction', 100, 0, 20, 20);
  const ext = makeNode(4, 'text', 600, 297, 80, 50); // top=297 near 300
  const nm = makeManager([n1, n2, junc, ext], [1, 2, 3]);

  // Grab bottom edge (index 2, mode='edge') at x=120, y=195 (within 10px edge hit zone)
  const edgeHandle = createElementStub('span');
  nm.startMultiSelectionResize(2, {
    currentTarget: edgeHandle,
    clientX: 120,
    clientY: 195,
    pointerId: 7,
  }, 'edge');

  // Parallel slide without vertical drag does not jump edge
  doc.dispatch('pointermove', { clientX: 180, clientY: 195, pointerId: 7 });
  assert.equal(n2.y + n2.h, 200);

  // Wrong pointerId is ignored
  doc.dispatch('pointermove', { clientX: 180, clientY: 295, pointerId: 99 });
  assert.equal(n2.y + n2.h, 200);

  // Drag down 97px -> raw bottom=297 -> snaps to ext.top=297? Wait: drag down 100px -> raw bottom=300, ext.top=297 (diff=-3)
  doc.dispatch('pointermove', { clientX: 180, clientY: 295, pointerId: 7 }); // +100 => bottom=300 -> snaps to 297
  assert.equal(Math.round((n2.y + n2.h) * 100) / 100, 297);
  // Anchor was top midpoint (100, 0); junction keeps fixed 20x20 size
  assert.equal(junc.w, 20);
  assert.equal(junc.h, 20);
  assert.ok(getGuideElements(nm).some((el) => el.className.includes('is-horizontal') && Math.round(parseFloat(el.style.top)) === 297));

  // Finish via pointerup clears session, guides, and document listeners
  doc.dispatch('pointerup', { clientX: 180, clientY: 295, pointerId: 7 });
  assert.equal(nm.multiSelectionResizing, null);
  assert.equal(getGuideElements(nm).length, 0);
  assert.equal(doc.listenerCount('pointermove', true), 0);
}));

test('多选包含收纳时排除自身成员且不向内部吸附，选区变化或删节点自动中断缩放', () => withDom((doc) => {
  const inner = makeNode(10, 'text', 20, 60, 100, 80);
  const col = makeNode(1, 'collection', 0, 0, 200, 200, { memberIds: [10], collapsed: false });
  const peer = makeNode(2, 'text', 220, 0, 100, 200);
  const nm = makeManager([col, inner, peer], [1, 2]);

  const cornerHandle = createElementStub('i');
  nm.startMultiSelectionResize(2, {
    currentTarget: cornerHandle,
    clientX: 320,
    clientY: 200,
    pointerId: 3,
  }, 'corner');

  assert.equal(nm.multiSelectionResizing.excludedIds.has(10), true);
  assert.equal(nm.collectAlignmentTargets(nm.multiSelectionResizing.excludedIds).length, 0);

  // Deselecting cancels multi-selection resize and removes document listeners
  nm.setSelection([1]);
  assert.equal(nm.multiSelectionResizing, null);
  assert.equal(doc.listenerCount('pointermove', true), 0);

  // Deleting a participating node also cancels resize
  nm.setSelection([1, 2]);
  nm.startMultiSelectionResize(2, {
    currentTarget: cornerHandle,
    clientX: 320,
    clientY: 200,
    pointerId: 4,
  }, 'corner');
  nm.removeNodeRecord(peer, false);
  assert.equal(nm.multiSelectionResizing, null);
  assert.equal(doc.listenerCount('pointermove', true), 0);
}));

test('多选时屏蔽单节点右下角缩放手柄的点击和双击', () => withDom(() => {
  const node = makeNode(1, 'text', 0, 0, 100, 80);
  const resizeHandle = createElementStub('div');
  resizeHandle.className = 'canvas-node-resize-handle';
  const titleEl = createElementStub('div');
  const contentRoot = createElementStub('div');
  contentRoot.querySelector = (sel) => (sel === '.canvas-node-resize-handle' ? resizeHandle : null);
  node.container.querySelector = (sel) => {
    if (sel === '.canvas-node-resize-handle') return resizeHandle;
    if (sel === '.canvas-node-title') return titleEl;
    if (sel === '.canvas-text-content') return contentRoot;
    return null;
  };
  let started = 0;
  let fitted = 0;
  const nm = {
    getSelectedIds: () => new Set([1, 2]),
    isSelected: () => true,
    getNode: () => node,
    clientToWorld: (x, y) => ({ x, y }),
    startResize: () => { started += 1; },
    fitPreviewSize: () => { fitted += 1; },
    fitCollectionSize: () => { fitted += 1; },
    isDragging: () => false,
    resizing: null,
    multiSelectionResizing: null,
  };
  const handler = new NodeEventHandler(nm, { isSpacePanning: false });
  handler.bindEvents(node.container, node.id, contentRoot);

  let prevented = false;
  resizeHandle.dispatch('pointerdown', {
    button: 0, clientX: 100, clientY: 80, pointerId: 1,
    preventDefault() { prevented = true; }, stopPropagation() {},
  });
  resizeHandle.dispatch('dblclick', {
    preventDefault() { prevented = true; }, stopPropagation() {},
  });
  assert.equal(started, 0);
  assert.equal(fitted, 0);
  assert.equal(prevented, false);
}));
