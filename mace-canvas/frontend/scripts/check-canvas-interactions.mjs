import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const mainSource = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');
const nodeManagerSource = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');

assert.match(
  mainSource,
  /isSpacePanning:\s*false/,
  'main state should track Space-held panning mode'
);

assert.match(
  mainSource,
  /isBoxSelecting:\s*false/,
  'main state should track Shift-drag box selection mode'
);

assert.match(
  mainSource,
  /renderer\.events\.cursorStyles\.default = 'grab'/,
  'PixiJS should use grab as the default canvas cursor before any pointer interaction'
);

assert.match(
  mainSource,
  /document\.addEventListener\('keydown'[\s\S]*?e\.code === 'Space'[\s\S]*?state\.isSpacePanning = true/,
  'keydown should enable Space panning outside text editing'
);

assert.match(
  mainSource,
  /document\.addEventListener\('keydown'[\s\S]*?\(e\.ctrlKey \|\| e\.metaKey\)[\s\S]*?e\.key\.toLowerCase\(\) === 'a'[\s\S]*?state\.nodeManager\?\.selectAllNodes\(\)/,
  'Ctrl+A should select all nodes outside text editing'
);

assert.match(
  mainSource,
  /document\.addEventListener\('keyup'[\s\S]*?e\.code === 'Space'[\s\S]*?state\.isSpacePanning = false/,
  'keyup should disable Space panning'
);

assert.match(
  mainSource,
  /canvas\.addEventListener\('pointerdown'[\s\S]*?e\.button === 1[\s\S]*?e\.button === 0[\s\S]*?beginPan\(e\)/,
  'pointerdown should start panning with middle button and blank left drag'
);

assert.match(
  mainSource,
  /canvas\.addEventListener\('pointerdown'[\s\S]*?e\.shiftKey[\s\S]*?beginBoxSelect\(e\)/,
  'Shift-left blank drag should start box selection instead of panning'
);

assert.match(
  mainSource,
  /canvas\.addEventListener\('pointermove'[\s\S]*?state\.isBoxSelecting[\s\S]*?updateBoxSelect\(e\)/,
  'pointermove should update the active box selection rectangle'
);

assert.match(
  mainSource,
  /canvas\.addEventListener\('pointerup'[\s\S]*?finishBoxSelect\(e\)/,
  'pointerup should finish box selection'
);

assert.match(
  mainSource,
  /canvas\.addEventListener\('contextmenu'[\s\S]*?getCanvasPointFromEvent\(e\)[\s\S]*?getNodeAt\(point\.wx, point\.wy\)[\s\S]*?if \(clickedNode\) return;[\s\S]*?showContextMenu/,
  'context menu should only open on blank canvas space'
);

assert.match(
  mainSource,
  /canvas\.addEventListener\('dblclick'[\s\S]*?getCanvasPointFromEvent\(e\)[\s\S]*?getNodeAt\(point\.wx, point\.wy\)[\s\S]*?showContextMenu/,
  'double-click create menu should only open on blank canvas space'
);

assert.match(
  nodeManagerSource,
  /this\.selectedIds = new Set\(\)/,
  'NodeManager should keep a selectedIds set for multi-selection'
);

assert.match(
  nodeManagerSource,
  /toggleNodeSelection\(id\)[\s\S]*?this\.selectedIds\.has\(id\)[\s\S]*?this\.selectedIds\.delete\(id\)[\s\S]*?this\.selectedIds\.add\(id\)/,
  'NodeManager should support Shift-click toggling selection'
);

assert.match(
  nodeManagerSource,
  /selectNode\(id, additive = false\)[\s\S]*?if \(!additive\) this\.deselectAll\(/,
  'selectNode should support additive Shift selection'
);

assert.match(
  nodeManagerSource,
  /selectAllNodes\(\)[\s\S]*?for \(const id of this\.nodes\.keys\(\)\)[\s\S]*?this\.selectedIds\.add\(id\)/,
  'NodeManager should expose selectAllNodes for Ctrl+A'
);

assert.match(
  nodeManagerSource,
  /selectNodesInRect\(rect, additive = true\)[\s\S]*?rectsIntersect\(rect,[\s\S]*?this\.selectedIds\.add\(id\)/,
  'NodeManager should select nodes intersecting a Shift-drag box'
);

assert.match(
  nodeManagerSource,
  /deleteSelectedNode\(\)[\s\S]*?Array\.from\(this\.selectedIds\)[\s\S]*?for \(const id of ids\)[\s\S]*?this\.deleteNode\(id, false\)/,
  'deleteSelectedNode should delete every selected node'
);

assert.match(
  nodeManagerSource,
  /container\.on\('pointerdown'[\s\S]*?e\.shiftKey[\s\S]*?toggleNodeSelection\(id\)[\s\S]*?startDrag/,
  'node pointerdown should allow Shift selection while preserving drag'
);

console.log('canvas interaction rules are wired');
