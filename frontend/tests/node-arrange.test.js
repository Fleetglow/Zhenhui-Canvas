import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeManager } from '../src/NodeManager.js';

const node = (id, x, y, w = 100, h = 60) => ({ id, x, y, w, h });

function fixture(connections = []) {
  return Object.assign(Object.create(NodeManager.prototype), {
    state: { connectionManager: { connections } },
  });
}

function arrange(nodes, connections = [], left = 10, top = 20) {
  const next = new Map();
  fixture(connections).arrangeSelectedNodes(nodes, left, top, next);
  assert.equal(next.size, nodes.length);
  for (const item of nodes) assert.equal(next.get(item.id).node, item);
  assertNoOverlap(next);
  return next;
}

function assertNoOverlap(layout) {
  const positions = [...layout.values()];
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const a = positions[i], b = positions[j];
      assert.ok(
        a.x + a.node.w <= b.x || b.x + b.node.w <= a.x
        || a.y + a.node.h <= b.y || b.y + b.node.h <= a.y,
        `nodes ${a.node.id} and ${b.node.id} must not overlap`,
      );
    }
  }
}

const coordinates = layout => [...layout].map(([id, { x, y }]) => [id, x, y]);

test('独立节点横排按实际宽度保留 60 间距', () => {
  const layout = arrange([node(1, 0, 0, 80), node(2, 500, 0, 150), node(3, 1000, 0, 40)]);
  assert.deepEqual(coordinates(layout), [[1, 10, 20], [2, 150, 20], [3, 360, 20]]);
  assert.equal(layout.get(2).x - layout.get(1).x - layout.get(1).node.w, 60);
  assert.equal(layout.get(3).x - layout.get(2).x - layout.get(2).node.w, 60);
});

test('独立节点竖排按实际高度保留 30 间距', () => {
  const layout = arrange([node(1, 0, 0, 100, 40), node(2, 0, 500, 200, 90), node(3, 0, 1000, 80, 60)]);
  assert.deepEqual(coordinates(layout), [[1, 10, 20], [2, 10, 90], [3, 10, 210]]);
  assert.equal(layout.get(2).y - layout.get(1).y - layout.get(1).node.h, 30);
  assert.equal(layout.get(3).y - layout.get(2).y - layout.get(2).node.h, 30);
});

test('不同尺寸独立节点网格使用整列最大宽度和整行最大高度，互不重叠', () => {
  const layout = arrange([
    node(1, 0, 0, 100, 60), node(2, 1000, 0, 200, 90),
    node(3, 0, 1000, 160, 120), node(4, 1000, 1000, 80, 40),
  ], [], -40, 80);
  assert.deepEqual(coordinates(layout), [[1, -40, 80], [2, 180, 80], [3, -40, 200], [4, 180, 200]]);
  assert.equal(layout.get(4).x - layout.get(3).x - layout.get(3).node.w, 60);
  assert.equal(layout.get(4).y - layout.get(2).y - layout.get(2).node.h, 30);
});

test('连通链按连接方向分列，相邻不同宽度节点间距为 60', () => {
  const layout = arrange([
    node(3, 0, 0, 80, 40), node(1, 500, 500, 100, 60), node(2, 1000, 1000, 160, 90),
  ], [
    { fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 2, toNodeId: 3 },
  ]);
  assert.deepEqual(coordinates(layout), [[1, 10, 20], [2, 170, 20], [3, 390, 20]]);
  assert.equal(layout.get(2).x - layout.get(1).x - layout.get(1).node.w, 60);
  assert.equal(layout.get(3).x - layout.get(2).x - layout.get(2).node.w, 60);
});

test('真实 arrangeNodeGroup 将分支放入同列，纵向 30，返回实际组边界', () => {
  const nodes = [node(1, 0, 0, 100, 70), node(2, 500, 400, 80, 40), node(3, 500, 100, 200, 100)];
  const layout = new Map();
  const bounds = fixture().arrangeNodeGroup(nodes, [{ from: 1, to: 2 }, { from: 1, to: 3 }], layout);
  assert.deepEqual(coordinates(layout), [[1, 0, 0], [3, 160, 0], [2, 160, 130]]);
  assert.deepEqual(bounds, { width: 360, height: 170 });
  assert.equal(layout.get(2).y - layout.get(3).y - layout.get(3).node.h, 30);
  assertNoOverlap(layout);
});

test('分支连通组与独立节点整体排列，组内间距和组外 60 间距均保留', () => {
  const layout = arrange([
    node(1, 0, 0, 100, 70), node(2, 500, 400, 80, 40), node(3, 500, 100, 200, 100),
    node(4, 1200, 0, 150, 200),
  ], [
    { fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 1, toNodeId: 3 },
    // 非选中节点的连接不应参与分组或组内布局。
    { fromNodeId: 4, toNodeId: 99 },
  ]);
  assert.deepEqual(coordinates(layout), [[1, 10, 20], [3, 170, 20], [2, 170, 150], [4, 430, 20]]);
  assert.equal(layout.get(4).x - layout.get(3).x - layout.get(3).node.w, 60);
  assert.equal(layout.get(2).y - layout.get(3).y - layout.get(3).node.h, 30);
});
