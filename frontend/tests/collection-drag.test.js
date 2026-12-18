import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeManager } from '../src/NodeManager.js';
import { ConnectionManager } from '../src/ConnectionManager.js';
import { errorHandler } from '../src/ErrorHandler.js';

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
  drag(nm, 1, 13, 21);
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

test('自由布局群组拖动多选成员时保留相对位置，只带动同组成员', () => {
  const group = node(10, 'group', 0, 0, [1, 2, 3]);
  group.w = 500;
  group.h = 400;
  group.data.layoutMode = 'free';
  const nm = fixture([group, node(1, 'text', 40, 80), node(2, 'text', 180, 80),
    node(3, 'text', 320, 80), node(4, 'text', 800, 80)], [1, 2, 4, 10]);
  drag(nm, 1, 20, 30);
  nm.endDrag();
  assert.deepEqual([1, 2, 3, 4].map((id) => nm.nodes.get(id).x), [60, 200, 320, 800]);
  assert.deepEqual([1, 2, 3, 4].map((id) => nm.nodes.get(id).y), [110, 110, 80, 80]);
  assert.deepEqual(group.data.memberIds, [1, 2, 3]);
});

function groupFixture(selected = [1]) {
  const group = node(10, 'group', 0, 0, [1, 2, 3, 4]);
  group.data.columns = 2;
  const wide = node(4, 'text', 0, 0);
  wide.w = 300;
  const nm = fixture([group, node(1, 'image-generation', 0, 0), node(2, 'text', 0, 0), node(3, 'text', 0, 0), wide], selected);
  nm.layoutGroupMembers(10, false);
  return { nm, group };
}

test('自动布局群组跨行多选时，缩放后的轻微抖动不会改变分行', () => {
  for (const scale of [0.5, 1, 2]) {
    const { nm, group } = groupFixture([1, 3]);
    group.data.rowSizes = [2, 2];
    nm.state.scale = scale;
    nm.startDrag(1, 12, 52, 52, 82);
    nm.updateDrag(52 + 1 / scale, 82);
    nm.endDrag();
    assert.deepEqual(group.data.memberIds, [1, 2, 3, 4], `缩放 ${scale}`);
    assert.deepEqual(group.data.rowSizes, [2, 2]);
    assert.deepEqual([nm.nodes.get(1).x, nm.nodes.get(3).x], [12, 12]);
  }
});

for (const [title, pointerY, memberIds, rowSizes] of [
  ['插入现有行', 150, [2, 4, 1, 3], [1, 3]],
  ['插入新行', 116, [2, 1, 3, 4], [1, 2, 1]],
]) {
  test(`自动布局群组的多选成员一起移动并按原行序${title}`, () => {
    const { nm, group } = groupFixture([3, 1]);
    let guide;
    nm.renderAlignmentGuides = ([first]) => { guide = first; };
    nm.startDrag(3, 12, 120, 52, 150);
    nm.updateDrag(355, pointerY);
    assert.equal(nm.nodes.get(3).x, nm.nodes.get(1).x);
    assert.equal(nm.nodes.get(3).y - nm.nodes.get(1).y, 68);
    assert.equal(guide?.insertion, true);
    assert.deepEqual(group.data.memberIds, [1, 2, 3, 4]);
    nm.endDrag();
    assert.deepEqual(group.data.memberIds, memberIds);
    assert.deepEqual(group.data.rowSizes, rowSizes);
    assert.equal(nm.nodes.get(1).y, nm.nodes.get(3).y);
  });
}

test('自动布局群组的多选拖动取消时恢复位置，拖出后一起脱组', () => {
  const { nm, group } = groupFixture([1, 3]);
  drag(nm, 1, 100, 100);
  nm.endDrag({ cancelled: true });
  assert.deepEqual([1, 3].map((id) => nm.nodes.get(id).y), [52, 120]);
  assert.deepEqual(group.data.memberIds, [1, 2, 3, 4]);
  drag(nm, 1, 600, 0);
  nm.endDrag();
  assert.deepEqual(group.data.memberIds, [2, 4]);
  assert.deepEqual(group.data.rowSizes, [1, 1]);
  assert.deepEqual([1, 3].map((id) => nm.containerParentId(id)), [null, null]);
});

for (const [mode, selected, linkedId] of [['auto', [2], 2], ['free', [2], 2], ['free', [2, 3], 3]]) {
  test(`${mode} 群组拒绝包含已连线节点的拖入（${selected.length} 个节点），保留原连线`, (t) => {
    const group = node(10, 'group', 500, 0, [1]);
    group.data.layoutMode = mode;
    const nm = fixture([group, node(1, 'text', 512, 52), node(2, 'text', 0, 80), node(3, 'text', 100, 180)], selected);
    nm.layoutGroupMembers(10, false);
    group.w = 250;
    group.h = 264;
    const edge = { fromNodeId: 10, toNodeId: linkedId };
    const connections = nm.state.connectionManager;
    connections.state = { nodeManager: nm };
    connections.canConnectTypes = ConnectionManager.prototype.canConnectTypes;
    connections.connections.push(edge);
    const show = t.mock.method(errorHandler, 'show', () => {});

    drag(nm, 2, 530, 65);
    nm.endDrag();

    assert.deepEqual(group.data.memberIds, [1]);
    assert.deepEqual(ConnectionManager.prototype.serializeConnections.call(connections), [edge]);
    assert.equal(ConnectionManager.prototype.canConnect.call(connections, 10, linkedId), true);
    assert.equal(show.mock.callCount(), 1);

    connections.connections.length = 0;
    drag(nm, 2, 20, 0);
    nm.endDrag();
    assert.equal(nm.containerParentId(2), 10);
    if (selected.length > 1) assert.equal(nm.containerParentId(3), 10);
  });
}

test('空自由布局群组随多选缩放，并在重新计算边框之后保持新尺寸', () => {
  const group = node(10, 'group', 120, 0);
  group.data.layoutMode = 'free';
  const nm = fixture([node(1, 'text', 0, 0), group], [1, 10]);
  nm.clientToWorld = (x, y) => ({ x, y });
  nm.hideFloatingToolbar = () => {};
  nm.startMultiSelectionResize(2);
  nm.updateMultiSelectionResize(400, 120);
  nm.cancelMultiSelectionResize();
  nm.fitAllContainerBounds();

  assert.deepEqual([group.x, group.w, group.h], [240, 160, 120]);
  assert.equal(group.data.manualSize, true);
  assert.equal(nm.nodes.get(1).w, 160);
});

test('群组在 10% 缩放下跨行回拖，按最后一条插入线落位且不限制列数', () => {
  const { nm, group } = groupFixture();
  nm.state.scale = 0.1;
  let guide;
  nm.renderAlignmentGuides = (guides) => { guide = guides[0]; };
  nm.startDrag(1, 12, 52, 52, 82);
  nm.updateDrag(355, 150);
  assert.equal(guide.pos, 404);
  nm.updateDrag(115, 150);
  assert.deepEqual(guide, { axis: 'x', pos: 96, start: 120, end: 180, insertion: true });
  assert.deepEqual(group.data.memberIds, [1, 2, 3, 4]);
  nm.endDrag();
  assert.deepEqual(group.data.memberIds, [2, 3, 1, 4]);
  assert.deepEqual(group.data.rowSizes, [1, 3]);
  assert.deepEqual([3, 1, 4].map((id) => nm.nodes.get(id).y), [120, 120, 120]);
});

test('把群组成员拖到行间会新建一行，重新计算布局时保留分行', () => {
  const { nm, group } = groupFixture();
  let guide;
  nm.renderAlignmentGuides = (guides) => { guide = guides[0]; };
  nm.startDrag(1, 12, 52, 52, 82);
  nm.updateDrag(80, 116);
  assert.equal(guide.axis, 'y');
  assert.equal(guide.pos, 116);
  nm.endDrag();
  assert.deepEqual(group.data.memberIds, [2, 1, 3, 4]);
  assert.deepEqual(group.data.rowSizes, [1, 1, 2]);
  nm.fitAllContainerBounds();
  assert.deepEqual([2, 1, 3, 4].map((id) => nm.nodes.get(id).y), [52, 120, 188, 188]);
  nm.detachMember(1);
  nm.layoutGroupMembers(10, false);
  assert.deepEqual(group.data.rowSizes, [1, 2]);
  assert.equal(nm.nodes.get(3).y, 120);
});

test('鼠标进入预览撑开的外框仍能按插入线落位', () => {
  const { nm, group } = groupFixture();
  let guide;
  nm.renderAlignmentGuides = ([first]) => { guide = first; };
  nm.startDrag(1, 12, 52, 52, 82);
  nm.updateDrag(355, 150);
  const insertion = guide;
  assert.ok(insertion?.insertion);
  assert.ok(group.w < 440 && parseFloat(group.container.style.width) > 440);
  nm.updateDrag(440, 150);
  assert.deepEqual(guide, insertion);
  nm.endDrag();
  assert.deepEqual(group.data.memberIds, [2, 3, 4, 1]);
  assert.deepEqual(group.data.rowSizes, [1, 3]);
});

test('对齐吸附抵消位移时仍按插入线新建行', () => {
  const { nm, group } = groupFixture();
  let guide;
  nm.renderAlignmentGuides = ([first]) => { guide = first; };
  nm.startDrag(2, 100, 52, 140, 64);
  nm.updateDrag(140, 59);
  assert.equal(guide?.axis, 'y');
  assert.deepEqual([nm.nodes.get(2).x, nm.nodes.get(2).y], [100, 52]);
  nm.endDrag();
  assert.deepEqual(group.data.memberIds, [2, 1, 3, 4]);
  assert.deepEqual(group.data.rowSizes, [1, 1, 2]);
});

test('滚轮缩放后不再移动指针，松手采用最后显示的新行', () => {
  const { nm, group } = groupFixture();
  let guide;
  nm.renderAlignmentGuides = ([first]) => { guide = first; };
  nm.state.scale = 1;
  nm.startDrag(1, 12, 52, 52, 82);
  nm.updateDrag(180, 59.5);
  assert.equal(guide?.axis, 'y');
  nm.state.scale = 1.1;
  nm.endDrag();
  assert.deepEqual(group.data.memberIds, [1, 2, 3, 4]);
  assert.deepEqual(group.data.rowSizes, [1, 1, 2]);
});

test('下一次拖动打断动画时，连线立即回到群组边缘', (t) => {
  const { nm, group } = groupFixture();
  let frame;
  let endpoint;
  const previousFrame = globalThis.requestAnimationFrame;
  const previousCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (next) => { frame = next; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = null; };
  t.after(() => {
    globalThis.requestAnimationFrame = previousFrame;
    globalThis.cancelAnimationFrame = previousCancel;
  });
  nm.state.connectionManager.redraw = () => { endpoint = nm.getOutputPoint(10).x; };
  nm.startDrag(1, 12, 52, 52, 82);
  nm.updateDrag(355, 150);
  frame(performance.now() + 150);
  assert.ok(endpoint > 412 && endpoint < 500);
  nm.endDrag();
  nm.startDrag(2, 12, 52, 52, 82);
  assert.equal(endpoint, group.x + group.w);
  assert.equal(frame, null);
});

test('取消群组拖动会恢复原位，不提交预览顺序', () => {
  const { nm, group } = groupFixture();
  nm.startDrag(1, 12, 52, 52, 82);
  nm.updateDrag(180, 150);
  assert.equal(nm.nodes.get(2).container.style.left, '12px');
  assert.equal(group.container.style.width, `${group.w + 88}px`);
  nm.endDrag({ cancelled: true });
  assert.deepEqual(group.data.memberIds, [1, 2, 3, 4]);
  assert.deepEqual([nm.nodes.get(1).x, nm.nodes.get(1).y], [12, 52]);
  assert.equal(nm.nodes.get(2).container.style.left, '100px');
  assert.equal(group.container.style.width, `${group.w}px`);
});

test('图片换行拖动期间工具条不重显，松手后恢复', (t) => {
  const { nm } = groupFixture();
  nm.nodes.get(1).data.image = '/picture.png';
  nm.state.position = { x: 0, y: 0 };
  nm.state.scale = 1;
  nm.state.connectionManager.getIncomingSources = () => [];
  t.mock.method(nm, 'updateFloatingToolbar', NodeManager.prototype.updateFloatingToolbar);
  const classes = new Set();
  nm.floatingToolbar = {
    classList: { add: (name) => classes.add(name), remove: (...names) => names.forEach((name) => classes.delete(name)) },
    querySelectorAll: () => [], style: {}, offsetWidth: 100, offsetHeight: 30,
  };
  const previousFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (frame) => frame(performance.now() + 300);
  t.after(() => { globalThis.requestAnimationFrame = previousFrame; });
  nm.updateFloatingToolbar();
  assert.ok(classes.has('is-visible'));
  nm.startDrag(1, 12, 52, 52, 82);
  nm.updateDrag(120, 150);
  nm.updateFloatingToolbar();
  assert.ok(!classes.has('is-visible'));
  nm.endDrag();
  assert.ok(classes.has('is-visible'));
});
