import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeManager } from '../src/NodeManager.js';
import { NodeEventHandler } from '../src/NodeEventHandler.js';

function makeNode(id, type, x, y, w = 80, h = 60, data = {}) {
  return {
    id, type, x, y, w, h,
    data: { ...data },
    container: {
      style: {},
      setAttribute() {},
      removeAttribute() {},
      classList: {
        classes: new Set(),
        add(c) { this.classes.add(c); },
        remove(c) { this.classes.delete(c); },
        toggle(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); },
      },
      querySelector(sel) {
        if (sel === '.canvas-collection-content') return { offsetWidth: 100, offsetHeight: 32 };
        return null;
      },
    },
  };
}

function makeManager(nodes, scale = 1) {
  return Object.assign(Object.create(NodeManager.prototype), {
    nodes: new Map(nodes.map((item) => [item.id, item])),
    selectedIds: new Set(),
    selectedId: null,
    state: {
      scale,
      position: { x: 0, y: 0 },
      connectionManager: { connections: [], redraw() {} },
    },
    setSelection(ids, { active = null } = {}) {
      this.selectedIds = new Set(ids);
      this.selectedId = active;
    },
    deselectAll() {
      this.selectedIds.clear();
      this.selectedId = null;
    },
    updateParamPanels() {},
    updateFloatingToolbar() {},
    requestMinimapRender() {},
    refreshNode() {},
  });
}

test('框选收纳部分区域时只选中内部成员，不选中收纳本身（ltr 与 rtl 均一致）', () => {
  const col = makeNode(10, 'collection', 0, 0, 500, 400, { memberIds: [1, 2], collapsed: false });
  const m1 = makeNode(1, 'text', 40, 60, 80, 60);
  const m2 = makeNode(2, 'text', 260, 60, 80, 60);
  const ext = makeNode(3, 'text', 560, 60, 80, 60);
  const nm = makeManager([col, m1, m2, ext]);

  nm.selectNodesInRect({ x: 20, y: 40, w: 120, h: 100 }, false, 'ltr');
  assert.deepEqual([...nm.selectedIds], [1]);

  nm.selectNodesInRect({ x: 20, y: 40, w: 120, h: 100 }, false, 'rtl');
  assert.deepEqual([...nm.selectedIds], [1]);

  // 跨收纳与外部节点部分框选
  nm.selectNodesInRect({ x: 240, y: 40, w: 360, h: 100 }, false, 'ltr');
  assert.deepEqual([...nm.selectedIds].sort((a, b) => a - b), [2, 3]);
});

test('框选完全包裹收纳时（ltr 与 rtl 均可）只选中收纳本身，不重复选中成员', () => {
  const col = makeNode(10, 'collection', 100, 100, 300, 200, { memberIds: [1], collapsed: false });
  const m1 = makeNode(1, 'text', 140, 140, 80, 60);
  const nm = makeManager([col, m1]);

  nm.selectNodesInRect({ x: 90, y: 90, w: 320, h: 220 }, false, 'ltr');
  assert.deepEqual([...nm.selectedIds], [10]);

  nm.selectNodesInRect({ x: 90, y: 90, w: 320, h: 220 }, false, 'rtl');
  assert.deepEqual([...nm.selectedIds], [10]);
});

test('折叠态收纳仅在框选完全包裹外置标题栏区域时被选中', () => {
  const col = makeNode(10, 'collection', 200, 200, 148, 40, { memberIds: [1], collapsed: true });
  const m1 = makeNode(1, 'text', 220, 220, 80, 60);
  const nm = makeManager([col, m1], 1);

  // 只框到下方原框体区域，不选
  nm.selectNodesInRect({ x: 190, y: 200, w: 160, h: 60 }, false, 'ltr');
  assert.deepEqual([...nm.selectedIds], []);

  // 完全包裹标题栏（y: 200 - (32 + 8) = 160, h: 32, w: 100）
  nm.selectNodesInRect({ x: 195, y: 155, w: 110, h: 40 }, false, 'ltr');
  assert.deepEqual([...nm.selectedIds], [10]);
});

test('Figma Section 背景点击规则：空收纳、已选中、边框线、缩小看全局可选，放大有成员且 Shift 均不拦截', () => {
  const col = makeNode(10, 'collection', 100, 100, 400, 300, { memberIds: [1], collapsed: false });
  const emptyCol = makeNode(11, 'collection', 100, 100, 400, 300, { memberIds: [], collapsed: false });
  let selected = false;
  const state = {
    scale: 1,
    position: { x: 0, y: 0 },
    app: { canvas: { getBoundingClientRect: () => ({ width: 1200, height: 800 }) } },
  };
  const nm = {
    isSelected: () => selected,
    clientToWorld: (cx, cy) => ({ x: cx / state.scale, y: cy / state.scale }),
  };
  const handler = new NodeEventHandler(nm, state);

  // 100% 缩放、未选中、有成员、点内部空白 -> 不可选（穿透框选成员）
  assert.equal(handler.canSelectExpandedCollectionBackground(col, { clientX: 250, clientY: 250, shiftKey: false }), false);
  // 点击外边框 6px 内 -> 可选
  assert.equal(handler.canSelectExpandedCollectionBackground(col, { clientX: 103, clientY: 250, shiftKey: false }), true);
  // 空收纳点内部空白 -> 可选
  assert.equal(handler.canSelectExpandedCollectionBackground(emptyCol, { clientX: 250, clientY: 250, shiftKey: false }), true);
  // Shift 按住 -> 始终不拦截框选
  assert.equal(handler.canSelectExpandedCollectionBackground(emptyCol, { clientX: 250, clientY: 250, shiftKey: true }), false);
  // 已选中后点内部空白 -> 可直接拖动
  selected = true;
  assert.equal(handler.canSelectExpandedCollectionBackground(col, { clientX: 250, clientY: 250, shiftKey: false }), true);
  selected = false;
  // 缩小看全局（scale=0.5，收纳 200x150 完全落在 1200x800 内且 <=50%）-> 可直接点背景选中
  state.scale = 0.5;
  assert.equal(handler.canSelectExpandedCollectionBackground(col, { clientX: 125, clientY: 125, shiftKey: false }), true);
});

test('派生新节点继承展开收纳并撑大边界；折叠收纳、跨收纳、群组内不误塞', () => {
  const col1 = makeNode(10, 'collection', 0, 0, 200, 150, { memberIds: [1, 20], collapsed: false });
  const col2 = makeNode(11, 'collection', 500, 0, 200, 150, { memberIds: [2], collapsed: false });
  const colCollapsed = makeNode(12, 'collection', 0, 400, 200, 150, { memberIds: [3], collapsed: true });
  const grp = makeNode(20, 'group', 20, 20, 120, 100, { memberIds: [4] });
  const n1 = makeNode(1, 'text', 20, 20, 80, 60);
  const n2 = makeNode(2, 'text', 520, 20, 80, 60);
  const n3 = makeNode(3, 'text', 20, 420, 80, 60);
  const n4 = makeNode(4, 'text', 30, 50, 80, 60);
  const derived1 = makeNode(101, 'text', 260, 20, 80, 60);
  const derived2 = makeNode(102, 'text', 260, 120, 80, 60);
  const derivedCross = makeNode(103, 'text', 300, 20, 80, 60);
  const derivedCollapsed = makeNode(104, 'text', 260, 420, 80, 60);
  const nm = makeManager([col1, col2, colCollapsed, grp, n1, n2, n3, n4, derived1, derived2, derivedCross, derivedCollapsed]);

  // 同收纳派生 -> 自动加入并撑大边界
  assert.equal(nm.inheritCollectionMembership(1, [101]), true);
  assert.equal(nm.containerParentId(101), 10);
  assert.ok(col1.x + col1.w >= derived1.x + derived1.w + 12);

  // 收纳内群组的成员派生 -> 加入外层收纳，不塞进群组
  assert.equal(nm.inheritCollectionMembership(4, [102]), true);
  assert.equal(nm.containerParentId(102), 10);
  assert.equal(grp.data.memberIds.includes(102), false);

  // 跨不同收纳 -> 不继承
  assert.equal(nm.inheritCollectionMembership([1, 2], [103]), false);
  assert.equal(nm.containerParentId(103), null);

  // 折叠收纳 -> 不静默塞入
  assert.equal(nm.inheritCollectionMembership(3, [104]), false);
  assert.equal(nm.containerParentId(104), null);
});

test('粘贴节点中心落在展开收纳内时自动纳入，落在外部时不拉扯收纳', () => {
  const col = makeNode(10, 'collection', 0, 0, 300, 200, { memberIds: [], collapsed: false });
  const inside = makeNode(1, 'text', 100, 80, 80, 60);
  const outside = makeNode(2, 'text', 600, 80, 80, 60);
  const nm = makeManager([col, inside, outside]);

  assert.equal(nm.adoptNodesAtExpandedCollection([1, 2]), true);
  assert.equal(nm.containerParentId(1), 10);
  assert.equal(nm.containerParentId(2), null);
});
