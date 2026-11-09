import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeManager } from '../src/NodeManager.js';

function node(id, type, x, y, memberIds = []) {
  return {
    id, type, x, y, w: type === 'collection' ? 500 : 80, h: type === 'collection' ? 400 : 60,
    data: { memberIds, collapsed: false },
    container: { style: {}, classList: { add() {}, remove() {} } },
  };
}

function fixture(nodes, selected = [1, 2]) {
  const nm = Object.assign(Object.create(NodeManager.prototype), {
    nodes: new Map(nodes.map((item) => [item.id, item])),
    selectedIds: new Set(selected),
    state: { snapEnabled: false, gridSize: 20, connectionManager: { connections: [], redraw() {} }, saveProject() {} },
    refreshNode() {}, updateFloatingToolbar() {}, updateMultiSelectionBounds() {},
    requestMinimapRender() {}, scheduleHistory() {},
  });
  return nm;
}

function drag(nm, id, dx, dy, downstream = false) {
  const item = nm.nodes.get(id);
  nm.startDrag(id, item.x, item.y, item.x, item.y, downstream);
  nm.updateDrag(item.x + dx, item.y + dy);
}

function insideFixture(selected) {
  return fixture([
    node(10, 'collection', 0, 0, [1, 2, 3]),
    node(1, 'text', 40, 80), node(2, 'text', 180, 80), node(3, 'text', 320, 80),
    node(4, 'text', 800, 80),
  ], selected);
}

test('收纳内多选成员保持相对位置一起移动，未选成员不动', () => {
  const nm = insideFixture();
  drag(nm, 1, 20, 30);
  nm.endDrag();
  assert.deepEqual([nm.nodes.get(1).x, nm.nodes.get(1).y], [60, 110]);
  assert.deepEqual([nm.nodes.get(2).x, nm.nodes.get(2).y], [200, 110]);
  assert.deepEqual([nm.nodes.get(3).x, nm.nodes.get(3).y], [320, 80]);
  assert.deepEqual(nm.nodes.get(10).data.memberIds, [1, 2, 3]);
  assert.equal(nm.dragging, null);
});

test('收纳内拖动不会带动同时选中的外部节点或收纳本身', () => {
  const nm = insideFixture([1, 2, 4, 10]);
  drag(nm, 1, 20, 30);
  assert.deepEqual(nm.dragging.items.map((item) => item.id), [1, 2]);
  assert.equal(nm.nodes.get(4).x, 800);
  assert.equal(nm.nodes.get(10).x, 0);
  nm.endDrag();
});

test('网格吸附对多选成员使用同一位移', () => {
  const nm = insideFixture();
  nm.state.snapEnabled = true;
  drag(nm, 1, 13, 27);
  assert.deepEqual([nm.nodes.get(1).x, nm.nodes.get(1).y], [60, 100]);
  assert.deepEqual([nm.nodes.get(2).x, nm.nodes.get(2).y], [200, 100]);
  nm.endDrag();
});

test('收纳内选中的群组及其子节点同步移动且不重复位移', () => {
  const nm = insideFixture([1, 2, 5]);
  const group = nm.nodes.get(2);
  group.type = 'group';
  group.data.memberIds = [5];
  nm.nodes.set(5, node(5, 'text', 190, 140));
  drag(nm, 1, 20, 30);
  assert.deepEqual([nm.nodes.get(5).x, nm.nodes.get(5).y], [210, 170]);
  assert.equal(nm.dragging.items.filter((item) => item.id === 5).length, 1);
  nm.endDrag();
  assert.equal(nm.containerParentId(5), 2);
});

test('多选成员完全拖出收纳后全部解除归属', () => {
  const nm = insideFixture();
  drag(nm, 1, 900, 0);
  nm.endDrag();
  assert.equal(nm.containerParentId(1), null);
  assert.equal(nm.containerParentId(2), null);
  assert.deepEqual(nm.nodes.get(10).data.memberIds, [3]);
});

test('只有部分成员移出时逐个判断，即使鼠标下的成员仍在收纳内', () => {
  const nm = insideFixture();
  drag(nm, 1, 350, 0);
  nm.endDrag();
  assert.equal(nm.containerParentId(1), 10);
  assert.equal(nm.containerParentId(2), null);
  assert.deepEqual(nm.nodes.get(10).data.memberIds, [1, 3]);
});

test('外部多选节点批量加入收纳并随折叠全部隐藏', () => {
  const collection = node(10, 'collection', 500, 0);
  const nm = fixture([collection, node(1, 'text', 0, 60), node(2, 'text', 160, 60)]);
  drag(nm, 1, 520, 100);
  nm.endDrag();
  assert.deepEqual(collection.data.memberIds, [1, 2]);
  assert.equal(nm.containerParentId(1), 10);
  assert.equal(nm.containerParentId(2), 10);
  collection.data.collapsed = true;
  assert.equal(nm.isCanvasHidden(1), true);
  assert.equal(nm.isCanvasHidden(2), true);
});

test('拖入群组时只将群组加入收纳，群组成员保持原归属', () => {
  const collection = node(10, 'collection', 500, 0);
  const group = node(2, 'group', 160, 60, [3]);
  const nm = fixture([collection, node(1, 'text', 0, 60), group, node(3, 'text', 170, 110)], [1, 2, 3]);
  drag(nm, 1, 520, 100);
  nm.endDrag();
  assert.deepEqual(collection.data.memberIds, [1, 2]);
  assert.deepEqual(group.data.memberIds, [3]);
  assert.equal(nm.containerParentId(3), 2);
});

test('批量拖入时不会将另一个收纳嵌入目标收纳', () => {
  const collection = node(10, 'collection', 500, 0);
  const other = node(2, 'collection', 160, 60, [3]);
  const nm = fixture([collection, node(1, 'text', 0, 60), other, node(3, 'text', 180, 120)]);
  drag(nm, 1, 520, 100);
  nm.endDrag();
  assert.deepEqual(collection.data.memberIds, [1]);
  assert.equal(nm.containerParentId(2), null);
  assert.equal(nm.containerParentId(3), 2);
});

test('单击但没有移动时不会自动加入收纳', () => {
  const collection = node(10, 'collection', 500, 0);
  const nm = fixture([collection, node(1, 'text', 520, 60), node(2, 'text', 680, 60)]);
  const item = nm.nodes.get(1);
  nm.startDrag(1, item.x, item.y, item.x, item.y);
  nm.endDrag();
  assert.deepEqual(collection.data.memberIds, []);
});

test('折叠的收纳不接收拖入的节点', () => {
  const collection = node(10, 'collection', 500, 0);
  collection.data.collapsed = true;
  const nm = fixture([collection, node(1, 'text', 0, 60), node(2, 'text', 160, 60)]);
  drag(nm, 1, 520, 100);
  nm.endDrag();
  assert.deepEqual(collection.data.memberIds, []);
});

test('Shift 拖动外部节点仍会带动下游节点', () => {
  const nm = fixture([node(1, 'text', 0, 60), node(2, 'text', 160, 60), node(3, 'text', 320, 60)], [1, 3]);
  nm.state.connectionManager.connections = [{ fromNodeId: 1, toNodeId: 2 }];
  drag(nm, 1, 20, 30, true);
  nm.endDrag();
  assert.deepEqual([nm.nodes.get(1).x, nm.nodes.get(2).x, nm.nodes.get(3).x], [20, 180, 320]);
});

test('拖动未选中的收纳成员时只移动当前成员', () => {
  const nm = insideFixture([2, 3]);
  drag(nm, 1, 20, 30);
  nm.endDrag();
  assert.deepEqual([nm.nodes.get(1).x, nm.nodes.get(2).x, nm.nodes.get(3).x], [60, 180, 320]);
});

test('群组成员仍保持单成员拖动', () => {
  const nm = fixture([node(10, 'group', 0, 0, [1, 2]), node(1, 'text', 40, 80), node(2, 'text', 180, 80)]);
  nm.startDrag(1, 40, 80, 40, 80);
  assert.deepEqual(nm.dragging.items.map((item) => item.id), [1]);
});
