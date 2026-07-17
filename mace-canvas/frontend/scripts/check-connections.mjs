import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { ConnectionManager } from '../src/ConnectionManager.js';

const here = dirname(fileURLToPath(import.meta.url));
const nodeManagerSource = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const connectionManagerSource = readFileSync(join(here, '..', 'src', 'ConnectionManager.js'), 'utf8');
const mainSource = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');

assert.match(
  nodeManagerSource,
  /const inputPort = container\.querySelector\('\.canvas-node-port-in'\);[\s\S]*?const outputPort = container\.querySelector\('\.canvas-node-port-out'\);/,
  'NodeManager should find both node ports'
);

assert.match(
  nodeManagerSource,
  /outputPort\?\.addEventListener\('pointerdown'[\s\S]*?e\.preventDefault\(\);[\s\S]*?e\.stopPropagation\(\);[\s\S]*?startDrawConnection\(id\)/,
  'output pointerdown should start a connection without dragging the node'
);

assert.match(
  nodeManagerSource,
  /inputPort\?\.addEventListener\('pointerup'[\s\S]*?e\.preventDefault\(\);[\s\S]*?e\.stopPropagation\(\);[\s\S]*?finishDrawConnection\(id\)/,
  'input pointerup should finish the active connection without dragging the node'
);

assert.match(
  connectionManagerSource,
  /startDrawConnection\(nodeId\)\s*{[\s\S]*?this\.cancelDrawConnection\(\);[\s\S]*?fromNodeId: nodeId/,
  'starting a new connection should discard any unfinished connection'
);

assert.match(
  connectionManagerSource,
  /finishDrawConnection\(toNodeId\)\s*{[\s\S]*?fromNodeId === toNodeId[\s\S]*?return;[\s\S]*?createConnection\(fromNodeId, toNodeId\)/,
  'finishing a connection should reject self-connections'
);

let selectedStrokeWidth = 0;
const graphics = {
  clear() {},
  moveTo() {},
  bezierCurveTo() {},
  setStrokeStyle(style) { selectedStrokeWidth = style.width; },
  stroke() {},
  destroy() {},
};
const manager = new ConnectionManager({
  scale: 1,
  nodeManager: {
    getOutputPoint: () => ({ x: 0, y: 100 }),
    getInputPoint: () => ({ x: 100, y: 0 }),
    updateParamPanels() {},
  },
});
const connection = { fromNodeId: 1, toNodeId: 2, graphics };
manager.connections.push(connection);
assert.equal(manager.createConnection(1, 2), false, 'duplicate connections should be rejected');
assert.equal(manager.connections.length, 1, 'rejecting a duplicate should keep one connection');
assert.equal(manager.selectConnectionAt(50, 50), true, 'clicking near a connection should select it');
assert.equal(manager.selectedConnection, connection, 'the hit connection should become selected');
assert.equal(selectedStrokeWidth, 5, 'a selected connection should use the emphasized stroke');
assert.equal(manager.deleteSelectedConnection(), true, 'the selected connection should be deletable');
assert.equal(manager.connections.length, 0, 'deleting the selected connection should remove it');

assert.match(
  mainSource,
  /function handleDocumentPointerMove\(e\)[\s\S]*?drawingConnection[\s\S]*?getCanvasPointFromEvent\(e\)[\s\S]*?updateDrawingConnection\(point\.wx, point\.wy\)/,
  'document pointermove should update the temporary connection in world coordinates'
);

assert.match(
  mainSource,
  /function handleDocumentPointerUp\(e\)[\s\S]*?drawingConnection[\s\S]*?\.canvas-node-port-in[\s\S]*?cancelDrawConnection\(\)/,
  'releasing away from an input port should cancel the temporary connection'
);

assert.match(
  mainSource,
  /state\.connectionManager\?\.selectConnectionAt\(point\.wx, point\.wy\)[\s\S]*?state\.nodeManager\?\.deselectAll\(\)/,
  'clicking a connection should select it and clear node selection'
);

assert.match(
  mainSource,
  /e\.key !== 'Delete'[\s\S]*?deleteSelectedConnection\(\)[\s\S]*?deleteSelectedNode\(\)/,
  'Delete should remove a selected connection before checking node selection'
);

assert.match(
  mainSource,
  /document\.addEventListener\('keydown'[\s\S]*?e\.key === 'Escape'[\s\S]*?cancelDrawConnection\(\)/,
  'Escape should cancel the temporary connection'
);

console.log('connection drag, dedupe, selection, and deletion rules are wired');
