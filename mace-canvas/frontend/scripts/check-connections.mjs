import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { ConnectionManager } from '../src/ConnectionManager.js';

const here = dirname(fileURLToPath(import.meta.url));
const nodeManagerSource = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const connectionManagerSource = readFileSync(join(here, '..', 'src', 'ConnectionManager.js'), 'utf8');
const mainSource = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');
const htmlSource = readFileSync(join(here, '..', 'index.html'), 'utf8');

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

assert.match(
  connectionManagerSource,
  /canConnectTypes\(fromType, toType\)[\s\S]*?fromType === 'preview'[\s\S]*?toType === 'preview'[\s\S]*?generation[\s\S]*?img2img/,
  'connection type compatibility should keep the current preview rules'
);

assert.match(
  connectionManagerSource,
  /createConnection\(fromNodeId, toNodeId\)[\s\S]*?this\.canConnect\(fromNodeId, toNodeId\)/,
  'connection creation should use the shared compatibility rule'
);

assert.match(
  connectionManagerSource,
  /findConnectionAt\(x, y\)[\s\S]*?isConnectionNear[\s\S]*?selectConnectionAt\(x, y\)[\s\S]*?findConnectionAt\(x, y\)[\s\S]*?removeConnectionAt\(x, y\)[\s\S]*?findConnectionAt\(x, y\)/,
  'selection and double-click removal should share one connection hit test'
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
    nodes: new Map([
      [1, { id: 1, type: 'text' }],
      [2, { id: 2, type: 'generation' }],
    ]),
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
assert.equal(manager.canConnectTypes('generation', 'preview'), true, 'generation should connect to preview');
assert.equal(manager.canConnectTypes('text', 'preview'), false, 'text should not connect to preview');
assert.equal(manager.canConnectTypes('preview', 'generation'), false, 'preview should not be a connection source');

assert.match(
  mainSource,
  /function handleDocumentPointerMove\(e\)[\s\S]*?drawingConnection[\s\S]*?getCanvasPointFromEvent\(e\)[\s\S]*?updateDrawingConnection\(point\.wx, point\.wy\)/,
  'document pointermove should update the temporary connection in world coordinates'
);

assert.match(
  mainSource,
  /function handleDocumentPointerUp\(e\)[\s\S]*?drawingConnection[\s\S]*?getCanvasPointFromEvent\(e\)[\s\S]*?getNodeAt\(point\.wx, point\.wy\)[\s\S]*?finishDrawConnection\(targetNode\.id\)[\s\S]*?cancelDrawConnection\(\)[\s\S]*?showContextMenu\(e\.clientX, e\.clientY, \{ fromNodeId \}\)/,
  'releasing on a node should connect the whole card and releasing on canvas should open filtered creation'
);

assert.match(
  mainSource,
  /canvas\.addEventListener\('dblclick'[\s\S]*?getNodeAt\(point\.wx, point\.wy\)[\s\S]*?removeConnectionAt\(point\.wx, point\.wy\)[\s\S]*?showContextMenu\(e\.clientX, e\.clientY\)/,
  'double-click should remove a hit connection before opening the normal creation menu'
);

assert.match(
  mainSource,
  /const COMPOUND_CREATE_TYPES = new Set\(\['text2img', 'img2img'\]\)[\s\S]*?showContextMenu\(x, y, \{ fromNodeId = null \} = \{\}\)[\s\S]*?!COMPOUND_CREATE_TYPES\.has\(nodeType\)[\s\S]*?canConnectTypes\(fromNode\.type, nodeType\)[\s\S]*?pendingConnectionCreate = \{ fromNodeId, canvasX, canvasY \}[\s\S]*?suppressContextMenuCloseClick = true/,
  'connection creation menu should exclude compound entries, filter compatible node types, and survive the trailing drag click'
);

assert.match(
  htmlSource,
  /#context-menu \.menu-item\[hidden\],[\s\S]*?#context-menu \.menu-separator\[hidden\][\s\S]*?display:\s*none !important/,
  'hidden connection creation items should override the menu flex display rule'
);

assert.match(
  mainSource,
  /createTextToImageChain\(canvasX, canvasY\)[\s\S]*?createSingleNodeAt\('text'[\s\S]*?createSingleNodeAt\([\s\S]*?'generation'[\s\S]*?DEFAULT_NODE_WIDTH \+ COMPOUND_NODE_GAP[\s\S]*?createConnection\(textId, generationId\)/,
  'text-to-image should create and connect a horizontal text-to-generation chain'
);

assert.match(
  mainSource,
  /createImageToImageChain\(canvasX, canvasY\)[\s\S]*?createSingleNodeAt\('generation'[\s\S]*?createSingleNodeAt\([\s\S]*?'generation'[\s\S]*?DEFAULT_NODE_WIDTH \+ COMPOUND_NODE_GAP[\s\S]*?createConnection\(sourceGenerationId, targetGenerationId\)/,
  'image-to-image should create and connect two horizontal generation nodes'
);

assert.match(
  mainSource,
  /const createdId = createNodeAt\(type, x, y\)[\s\S]*?createConnection\(pending\.fromNodeId, createdId\)[\s\S]*?closeContextMenu\(\)/,
  'choosing a filtered menu item should create and connect the new node'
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
