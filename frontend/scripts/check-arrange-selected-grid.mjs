import assert from 'node:assert/strict';
import { NodeManager } from '../src/NodeManager.js';

const nodes = [];
const connections = [];
for (let index = 0; index < 6; index += 1) {
  const id = index * 2 + 1;
  const x = (index % 2) * 800;
  const y = Math.floor(index / 2) * 320;
  nodes.push(
    { id, x, y, w: 180, h: 120 },
    { id: id + 1, x: x + 260, y: y + 30, w: 220, h: 160 },
  );
  connections.push({ fromNodeId: id, toNodeId: id + 1 });
}

const manager = Object.create(NodeManager.prototype);
manager.state = { connectionManager: { connections } };
const next = new Map();
manager.arrangeSelectedNodes(nodes, 0, 0, next);

const origins = connections.map(({ fromNodeId }) => next.get(fromNodeId));
assert.ok(new Set(origins.map(({ y }) => y)).size > 1, 'a wide selection must still use multiple grid rows');
connections.forEach(({ fromNodeId, toNodeId }) => {
  const from = next.get(fromNodeId);
  const to = next.get(toNodeId);
  assert.ok(to.x > from.x, 'connected components should be arranged by link depth from left to right');
  assert.equal(to.y, from.y, 'a simple connected pair should be row-aligned');
});
const placed = [...next.values()];
for (let first = 0; first < placed.length; first += 1) {
  for (let second = first + 1; second < placed.length; second += 1) {
    const a = placed[first];
    const b = placed[second];
    const overlap = a.x < b.x + b.node.w && a.x + a.node.w > b.x
      && a.y < b.y + b.node.h && a.y + a.node.h > b.y;
    assert.equal(overlap, false, `arranged nodes ${a.node.id} and ${b.node.id} must not overlap`);
  }
}

const horizontalNodes = nodes.map((node, index) => ({ ...node, x: index * 500, y: 0 }));
const horizontalNext = new Map();
manager.arrangeSelectedNodes(horizontalNodes, 0, 0, horizontalNext);
assert.equal(new Set(connections.map(({ fromNodeId }) => horizontalNext.get(fromNodeId).y)).size, 1, 'a manually horizontal layout must stay horizontal');

const verticalNodes = nodes.map((node, index) => ({ ...node, x: 0, y: index * 300 }));
const verticalNext = new Map();
manager.arrangeSelectedNodes(verticalNodes, 0, 0, verticalNext);
assert.equal(new Set(connections.map(({ fromNodeId }) => verticalNext.get(fromNodeId).x)).size, 1, 'a manually vertical layout must stay vertical');

console.log('arrange selected adapts between line and grid layouts without overlaps');
