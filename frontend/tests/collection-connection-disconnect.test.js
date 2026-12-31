import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { NodeManager } from '../src/NodeManager.js';
import { ConnectionManager, getCurvePoint } from '../src/ConnectionManager.js';
import { EventRouter } from '../src/EventRouter.js';
import { NodeEventHandler } from '../src/NodeEventHandler.js';

function makeContainerEl(classes = []) {
  const classSet = new Set(['canvas-node', ...classes]);
  const listeners = new Map();
  const captured = new Set();
  const el = {
    classList: {
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
      contains: (c) => classSet.has(c),
    },
    style: {},
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: (target) => target === el,
    closest: (selector) => {
      const parts = selector.split(',').map((s) => s.trim().replace(/^\./, ''));
      return parts.some((cls) => classSet.has(cls)) ? el : null;
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent: (event) => {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    setPointerCapture: (id) => captured.add(id),
    hasPointerCapture: (id) => captured.has(id),
    releasePointerCapture: (id) => captured.delete(id),
  };
  return el;
}

function makeTarget(chainClasses = []) {
  const nodes = chainClasses.map((classes) => {
    const classSet = new Set(classes);
    return {
      classSet,
      classList: { contains: (c) => classSet.has(c) },
      closest(selector) {
        const selectors = selector.split(',').map((s) => s.trim());
        for (let i = nodes.indexOf(this); i < nodes.length; i += 1) {
          const cur = nodes[i];
          const matched = selectors.some((sel) => {
            if (sel === '#canvas-container canvas') return cur.classSet.has('__canvas__');
            return sel.startsWith('.') && cur.classSet.has(sel.slice(1));
          });
          if (matched) return cur;
        }
        return null;
      },
    };
  });
  return nodes[0];
}

function makeNode(id, type, x, y, w, h, data = {}) {
  return {
    id,
    type,
    x,
    y,
    w,
    h,
    data: { ...data },
    container: makeContainerEl(type === 'collection' ? ['canvas-node-collection'] : type === 'group' ? ['canvas-node-group'] : []),
  };
}

function makeNodeManager(nodes) {
  return Object.assign(Object.create(NodeManager.prototype), {
    nodes: new Map(nodes.map((n) => [n.id, n])),
    selectedIds: new Set(),
    state: { snapEnabled: false, gridSize: 20, connectionManager: { connections: [], redraw() {} }, saveProject() {} },
    refreshNode() {},
    updateFloatingToolbar() {},
    updateMultiSelectionBounds() {},
    requestMinimapRender() {},
    scheduleHistory() {},
    updateParamPanels() {},
  });
}

test('getNodeAt 开启 ignoreExpandedCollections 时同时跳过展开收纳与群组背景', () => {
  const nm = makeNodeManager([
    makeNode(1, 'collection', 0, 0, 500, 400, { memberIds: [2], collapsed: false }),
    makeNode(2, 'group', 40, 60, 260, 220, { memberIds: [3] }),
    makeNode(3, 'text', 60, 120, 120, 80),
    makeNode(4, 'collection', 600, 0, 200, 40, { memberIds: [], collapsed: true }),
  ]);

  assert.equal(nm.getNodeAt(220, 150, { ignoreExpandedCollections: true }), null);
  assert.equal(nm.getNodeAt(100, 150, { ignoreExpandedCollections: true })?.id, 3);
  assert.equal(nm.getNodeAt(650, 20, { ignoreExpandedCollections: true })?.id, 4);
  assert.equal(nm.getNodeAt(220, 150)?.id, 1);
});

test('ConnectionManager.isHoverSurfaceTarget 与 EventRouter.isExpandedCollectionBackground 放行展开收纳和群组背景但屏蔽头部与控件', () => {
  const cm = Object.create(ConnectionManager.prototype);
  const router = new EventRouter({}, {});

  const canvasTarget = makeTarget([['__canvas__']]);
  const colBg = makeTarget([['canvas-node-card'], ['canvas-node', 'canvas-node-collection']]);
  const colToggle = makeTarget([['canvas-collection-toggle'], ['canvas-collection-content'], ['canvas-node', 'canvas-node-collection']]);
  const groupBg = makeTarget([['canvas-group-content'], ['canvas-node', 'canvas-node-group']]);
  const groupHeader = makeTarget([['preview-node-header'], ['canvas-node', 'canvas-node-group']]);
  const memberNode = makeTarget([['canvas-node-card'], ['canvas-node', 'canvas-node-text'], ['canvas-node', 'canvas-node-group']]);

  assert.equal(cm.isHoverSurfaceTarget(canvasTarget), true);
  assert.equal(cm.isHoverSurfaceTarget(colBg), true);
  assert.equal(cm.isHoverSurfaceTarget(colToggle), false);
  assert.equal(cm.isHoverSurfaceTarget(groupBg), true);
  assert.equal(cm.isHoverSurfaceTarget(groupHeader), false);
  assert.equal(cm.isHoverSurfaceTarget(memberNode), false);

  assert.equal(router.isExpandedCollectionBackground(colBg), true);
  assert.equal(router.isExpandedCollectionBackground(colToggle), false);
  assert.equal(router.isExpandedCollectionBackground(groupBg), true);
  assert.equal(router.isExpandedCollectionBackground(groupHeader), false);
  assert.equal(router.isExpandedCollectionBackground(groupHeader, { allowHeader: true }), true);
});

test('悬停断开按钮在中点被节点遮挡时会自动挪到曲线无遮挡位置', () => {
  const nm = makeNodeManager([
    makeNode(1, 'text', 0, 100, 100, 80),
    makeNode(2, 'text', 180, 100, 120, 80),
    makeNode(3, 'text', 380, 100, 100, 80),
  ]);
  const cm = Object.assign(Object.create(ConnectionManager.prototype), {
    state: { nodeManager: nm },
    lastHoverPoint: { x: 140, y: 140 },
  });
  const from = { x: 100, y: 140 };
  const to = { x: 380, y: 140 };
  const point = cm.findDisconnectButtonPoint(from, to);

  assert.notEqual(point.x, 240);
  assert.equal(point.x < 170 || point.x > 310, true);
});

test('isConnectionNear 与 getCurvePoint 对反向连线命中一致', () => {
  const from = { x: 400, y: 120 };
  const to = { x: 120, y: 260 };
  const nm = {
    connectionVisualPoints: () => ({ from, to }),
    collapsedCollectionAncestor: () => null,
  };
  const cm = Object.assign(Object.create(ConnectionManager.prototype), {
    state: { nodeManager: nm },
    connections: [{ fromNodeId: 1, toNodeId: 2 }],
  });
  const bulge = getCurvePoint(from, to, 0.25);
  assert.equal(cm.isConnectionNear(cm.connections[0], bulge.x, bulge.y, 4), true);
});

test('splitConnection 在展开收纳内清扫出的新汇合点归属于该收纳', () => {
  const nm = makeNodeManager([
    makeNode(10, 'collection', 0, 0, 420, 260, { memberIds: [1, 2], collapsed: false }),
    makeNode(1, 'text', 40, 80, 80, 60),
    makeNode(2, 'text', 280, 80, 80, 60),
  ]);
  nm.createNode = (type, x, y) => {
    const junction = makeNode(99, type, x, y, 24, 24);
    nm.nodes.set(99, junction);
    return 99;
  };
  const cm = Object.assign(Object.create(ConnectionManager.prototype), {
    state: { nodeManager: nm },
    connections: [{ fromNodeId: 1, toNodeId: 2 }],
    redraw() {},
  });

  const junctionId = cm.splitConnection(cm.connections[0], 200, 110);
  assert.equal(junctionId, 99);
  assert.equal(nm.nodes.get(10).data.memberIds.includes(99), true);
  assert.equal(nm.collectionAncestor(99), 10);
});

test('未发生拖拽的 Shift+右键 和 Ctrl+右键 不会抑制右键菜单', () => {
  const state = {
    isPanning: false,
    isKnifeCutting: false,
    knifeMoved: false,
    nodeManager: { getNodeAt: () => null },
    beginHistoryBatch() {},
    endHistoryBatch() {},
  };
  const router = new EventRouter(state, {
    getCanvasPointFromEvent: (e) => ({ wx: e.clientX, wy: e.clientY }),
    clearJunctionTrail() {},
    startKnifeCut: () => {
      state.isKnifeCutting = true;
      state.knifeMoved = false;
      return true;
    },
  });
  const canvasTarget = makeTarget([['__canvas__']]);

  assert.equal(router.tryStartRightDragGesture({ button: 2, shiftKey: true, clientX: 50, clientY: 50, target: canvasTarget, pointerId: 1 }), true);
  router.continueJunctionSweep({ pointerId: 1, shiftKey: true, buttons: 2, clientX: 51, clientY: 51 });
  router.finishJunctionSweep({ pointerId: 1 });
  assert.equal(router.suppressGestureContextMenu, false);

  assert.equal(router.tryStartRightDragGesture({ button: 2, ctrlKey: true, shiftKey: false, clientX: 50, clientY: 50, target: canvasTarget, pointerId: 2 }), true);
  assert.equal(router.suppressGestureContextMenu, false);
});

test('框选取消时保留原选区和连线，并释放捕获、隐藏选框', () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const boxSelect = source.slice(source.indexOf('function beginBoxSelect('), source.indexOf('function isCanvasWheelTarget('));
  const canvas = makeContainerEl();
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0 });
  const connection = { fromNodeId: 1, toNodeId: 2 };
  let selectedConnection = connection;
  let selected = [3];
  const state = {
    interactionMode: 'select', app: { canvas }, boxSelectEl: { style: {} },
    connectionManager: { clearSelection() { selectedConnection = null; } },
    nodeManager: {
      finishTextEditing() {},
      deselectAll() { selected = []; },
      selectNodesInRect() { selected = [4]; },
    },
  };
  const callbacks = vm.runInNewContext(`${boxSelect}
({ beginBoxSelect, updateBoxSelect, finishBoxSelect });`, {
    state, ensureBoxSelectElement: () => state.boxSelectEl, applyBoxSelectTheme() {},
    getCanvasPointFromEvent: ({ clientX, clientY }) => ({ sx: clientX, sy: clientY, wx: clientX, wy: clientY }),
  });
  const router = new EventRouter(state, callbacks);
  const start = { clientX: 100, clientY: 100, pointerId: 1, preventDefault() {} };
  for (const [type, move] of [['pointercancel', null], ['pointercancel', { clientX: 108, clientY: 108 }], ['pointerup', { clientX: 108, clientY: 108 }]]) {
    router.beginBackgroundDrag(start, move);
    assert.equal(callbacks.finishBoxSelect({ type, pointerId: 1 }), true);
    assert.equal(canvas.hasPointerCapture(1), false);
    assert.equal(state.boxSelectEl.style.display, 'none');
    assert.equal(state.isBoxSelecting, false);
    assert.deepEqual(selected, type === 'pointerup' ? [4] : [3]);
    assert.equal(selectedConnection, type === 'pointerup' ? null : connection);
  }
});

test('展开收纳背景单击选线，拖动框选或平移，顶部标题才拖动收纳', () => {
  const docTarget = new EventTarget();
  docTarget.querySelectorAll = () => [];
  const prevDoc = globalThis.document;
  globalThis.document = docTarget;
  try {
    const colNode = makeNode(10, 'collection', 0, 0, 400, 300, { memberIds: [1, 2], collapsed: false });
    const selected = [];
    const startedDrags = [];
    let selectedConn = 0;
    let deselected = 0;
    let dragging = null;
    const nm = {
      isCanvasHidden: () => false,
      getNode: (id) => (id === 10 ? colNode : null),
      clientToWorld: (cx, cy) => ({ x: cx, y: cy }),
      finishTextEditing() {},
      deselectAll: () => { deselected += 1; },
      isSelected: () => false,
      selectNode: (id) => selected.push([id, false]),
      toggleNodeSelection: (id) => selected.push([id, true]),
      startDrag: (id, ...rest) => {
        dragging = { id, container: colNode.container };
        startedDrags.push([id, ...rest]);
      },
      isDragging: () => dragging !== null,
      getDragging: () => dragging,
      updateDrag() {},
      endDrag: () => { dragging = null; },
    };
    const cm = {
      findConnectionAt: () => ({ fromNodeId: 1, toNodeId: 2 }),
      selectConnectionAt: () => { selectedConn += 1; return true; },
      clearSelection() {},
      setSnapConnection() {},
    };
    const backgroundGestures = [];
    const state = { isSpacePanning: false, connectionManager: cm, interactionMode: 'select' };
    state.router = new EventRouter(state, {
      beginBoxSelect: (e) => backgroundGestures.push(['box', e.clientX]),
      updateBoxSelect: (e) => backgroundGestures.push(['update', e.clientX]),
      beginPan: (e) => backgroundGestures.push(['pan', e.clientX]),
    });
    const handler = new NodeEventHandler(nm, state);
    handler.attachNodeEvents(colNode.container, 10, new AbortController().signal, colNode.container);

    // 1. 普通左键点击（无移动）：松手后才选线并清空节点选择
    colNode.container.dispatchEvent({
      type: 'pointerdown', button: 0, pointerId: 1, clientX: 100, clientY: 100,
      target: colNode.container, preventDefault() {}, stopPropagation() {},
    });
    assert.equal(selectedConn, 0);
    docTarget.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 1 }));
    assert.equal(selectedConn, 1);
    assert.equal(deselected, 1);

    // 2. 近线拖动达到阈值后，从原始按下位置开始框选。
    colNode.container.dispatchEvent({
      type: 'pointerdown', button: 0, pointerId: 2, clientX: 100, clientY: 100,
      target: colNode.container, preventDefault() {}, stopPropagation() {},
    });
    docTarget.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 2, clientX: 108, clientY: 100 }));
    assert.equal(startedDrags.length, 0);
    assert.equal(selectedConn, 1);
    assert.deepEqual(backgroundGestures, [['box', 100], ['update', 108]]);
    docTarget.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 2 }));

    // 3. Shift+左键直接框选，抓手模式下普通左键开始平移。
    state.interactionMode = 'pan';
    colNode.container.dispatchEvent({
      type: 'pointerdown', button: 0, shiftKey: true, pointerId: 3, clientX: 100, clientY: 100,
      target: colNode.container, preventDefault() {}, stopPropagation() {},
    });
    assert.deepEqual(backgroundGestures.at(-1), ['box', 100]);
    assert.equal(startedDrags.length, 0);
    assert.equal(selectedConn, 1);
    cm.findConnectionAt = () => null;
    colNode.container.dispatchEvent({
      type: 'pointerdown', button: 0, pointerId: 4, clientX: 100, clientY: 100,
      target: colNode.container, preventDefault() {}, stopPropagation() {},
    });
    assert.deepEqual(backgroundGestures.at(-1), ['pan', 100]);
    assert.equal(startedDrags.length, 0);

    // 4. 标题仍可选择和拖动整个收纳。
    colNode.container.dispatchEvent({
      type: 'pointerdown', button: 0, pointerId: 5, clientX: 100, clientY: 20,
      target: makeTarget([['canvas-collection-content'], ['canvas-node', 'canvas-node-collection']]),
      preventDefault() {}, stopPropagation() {},
    });
    assert.deepEqual(selected.at(-1), [10, false]);
    assert.equal(startedDrags.length, 1);
    docTarget.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 5 }));
  } finally {
    globalThis.document = prevDoc;
  }
});
