import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const mainSource = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');
const routerSource = readFileSync(join(here, '..', 'src', 'EventRouter.js'), 'utf8');
const eventSource = readFileSync(join(here, '..', 'src', 'NodeEventHandler.js'), 'utf8');
const nodeManagerSource = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const connectionManagerSource = readFileSync(join(here, '..', 'src', 'ConnectionManager.js'), 'utf8');
const htmlSource = readFileSync(join(here, '..', 'canvas.html'), 'utf8');

assert.doesNotMatch(htmlSource, /node-glow|glow-opacity|glow-x|glow-y|node-glow-toggle/);
assert.doesNotMatch(mainSource, /NODE_GLOW|nodeGlow|ActiveGlow|activeGlow|glow-opacity|glow-x|glow-y/);

assert.match(
  mainSource,
  /const INTERACTION_MODE_STORAGE_KEY = 'zhenhui-canvas-interaction-mode'/,
  'interaction mode should use a stable local preference key'
);

assert.match(
  mainSource,
  /function readInteractionMode\(\)[\s\S]*?localStorage\.getItem\(INTERACTION_MODE_STORAGE_KEY\) === 'select' \? 'select' : 'pan'/,
  'canvas should restore the last interaction mode and default to pan'
);

assert.match(
  mainSource,
  /interactionMode:\s*readInteractionMode\(\)/,
  'initial canvas state should use the persisted interaction mode'
);

assert.match(
  mainSource,
  /function toggleInteractionMode\(\)[\s\S]*?localStorage\.setItem\(INTERACTION_MODE_STORAGE_KEY, state\.interactionMode\)[\s\S]*?updateInteractionMode\(\)/,
  'mode changes should persist and refresh the toolbar state'
);

assert.match(
  mainSource,
  /\/\/ 初始变换[\s\S]*?updateInteractionMode\(\);[\s\S]*?updateTransform\(\);/,
  'restored interaction mode should be reflected by the initial button and cursor'
);

assert.match(
  mainSource,
  /function imageFilesFromTransfer\(transfer\)[\s\S]*?SUPPORTED_IMAGE_MIME[\s\S]*?SUPPORTED_IMAGE_FILE/,
  'clipboard and drop imports should accept supported image files only'
);

assert.match(
  mainSource,
  /async function importImageFiles\(files, canvasX, canvasY\)[\s\S]*?createSingleNodeAt\('image-generation'[\s\S]*?setGenerationNodeImage\(id, image\)/,
  'each imported image should create and populate a generation node'
);

assert.match(
  routerSource,
  /on\(document, 'copy',[\s\S]*?copySelectedNodes\(\)[\s\S]*?setData\(this\.callbacks\.NODE_CLIPBOARD_TYPE, '1'\)[\s\S]*?NODE_CLIPBOARD_TEXT/,
  'copied nodes should replace stale system clipboard images with an internal marker'
);

assert.match(
  routerSource,
  /on\(document, 'paste',[\s\S]*?containsNodes[\s\S]*?imageFilesFromTransfer\(transfer\)[\s\S]*?importImageFiles\(files, point\.x, point\.y\)[\s\S]*?containsNodes && this\.state\.nodeManager\?\.pasteCopiedNodes/,
  'external images and internal node copies should use distinct paste paths'
);
assert.match(
  eventSource,
  /textEditor\?\.addEventListener\('paste',[\s\S]*?contentEditable !== 'true'[\s\S]*?preventDefault\(\)[\s\S]*?getData\('text\/plain'\)[\s\S]*?execCommand\('insertHTML'[\s\S]*?node\.data\.text = textEditorValue\(textEditor\)/,
  'text editor paste should discard HTML and files and keep plain text only'
);

assert.match(
  routerSource,
  /on\(document, 'dragover',[\s\S]*?dataTransfer\?\.types[\s\S]*?dropEffect = 'copy'/,
  'external file drags over the canvas should advertise copy behavior'
);

assert.match(
  routerSource,
  /on\(document, 'drop',[\s\S]*?getCanvasPointFromEvent\(e\)[\s\S]*?importImageFiles\(files, point\.wx, point\.wy\)/,
  'dropped image files should create nodes at the canvas drop point'
);

assert.match(
  nodeManagerSource,
  /async setGenerationNodeImageFromFile\(id, file, replaceResults = false\)[\s\S]*?prepareGenerationImageFile\(file\)[\s\S]*?setGenerationNodeImage\(id, image, replaceResults\)/,
  'generation node image imports should reuse persisted assets and idle image sizing'
);
assert.match(
  nodeManagerSource,
  /prepareGenerationImageFile\(file, persist = true\)[\s\S]*?persistAsset\?\.\(dataUrl, 'input', file\.name\)/,
  'imported image files should be persisted as input assets'
);

assert.match(
  mainSource,
  /const CANVAS_HISTORY_LIMIT = 30/,
  'canvas history should keep the same bounded 30-step policy as the reference implementation'
);

assert.match(
  mainSource,
  /function captureCanvasHistory\(\)[\s\S]*?canvasUndoStack\.push\(canvasHistoryCurrent\)[\s\S]*?canvasRedoStack\.length = 0[\s\S]*?canvasHistoryCurrent = next/,
  'capturing a new canvas state should save the previous state and clear the redo branch'
);

assert.match(
  mainSource,
  /function restoreCanvasHistory\(serialized\)[\s\S]*?restoreNodes\(snapshot\.nodes \|\| \[\]\)[\s\S]*?restoreConnections\(snapshot\.connections \|\| \[\]\)[\s\S]*?restoreSelection\(selectedIds\)/,
  'history restore should rebuild nodes and connections while retaining existing selection'
);

assert.match(
  mainSource,
  /function undoCanvas\(\)[\s\S]*?canvasRedoStack\.push\(canvasHistoryCurrent\)[\s\S]*?restoreCanvasHistory\(target\)/,
  'undo should move the current state to the redo stack'
);

assert.match(
  mainSource,
  /function redoCanvas\(\)[\s\S]*?canvasUndoStack\.push\(canvasHistoryCurrent\)[\s\S]*?restoreCanvasHistory\(target\)/,
  'redo should move the current state back to the undo stack'
);

assert.match(
  mainSource,
  /async function importImageFiles[\s\S]*?beginCanvasHistoryBatch\(\)[\s\S]*?finally[\s\S]*?endCanvasHistoryBatch\(\)/,
  'asynchronous image imports should create one history entry'
);

assert.match(
  mainSource,
  /function undoCanvas\(\)[\s\S]*?canvasHistoryBatchDepth[\s\S]*?canvasHistoryPendingActions\.push\('undo'\)/,
  'undo requested during an async history batch should be queued'
);

assert.match(
  mainSource,
  /function endCanvasHistoryBatch\(\)[\s\S]*?canvasHistoryPendingActions\.splice\(0\)[\s\S]*?undoCanvas\(\)/,
  'queued history actions should replay when the async batch ends'
);

assert.match(
  routerSource,
  /on\(document, 'keydown'[\s\S]*?isTextEditingTarget\(e\.target\)[\s\S]*?e\.key\.toLowerCase\(\) === 'z'[\s\S]*?e\.shiftKey \? this\.callbacks\.redoCanvas\(\) : this\.callbacks\.undoCanvas\(\)[\s\S]*?e\.key\.toLowerCase\(\) === 'y'[\s\S]*?this\.callbacks\.redoCanvas\(\)/,
  'Ctrl+Z/Y should operate canvas history only outside native text editing'
);

assert.match(
  nodeManagerSource,
  /restoreSelection\(ids = \[\]\)[\s\S]*?this\.nodes\.has\(id\)[\s\S]*?this\.selectedIds\.add\(id\)/,
  'history restore should retain selected nodes that still exist'
);

assert.match(
  nodeManagerSource,
  /endDrag\(\)[\s\S]*?this\.scheduleHistory\(\)[\s\S]*?endResize\(\)[\s\S]*?this\.scheduleHistory\(\)/,
  'dragging and resizing should each produce one history entry at interaction end'
);

assert.match(
  eventSource,
  /textEditor\?\.addEventListener\('input'[\s\S]*?this\.nm\.scheduleHistory\(400\)/,
  'continuous text input should be grouped into a debounced history entry'
);

assert.match(
  nodeManagerSource,
  /duplicateSnapshots\(snapshots, connections, dx, dy, captureHistory = true\)[\s\S]*?if \(captureHistory\) this\.scheduleHistory\(\)[\s\S]*?duplicateSelectedNodes\(\)[\s\S]*?duplicateSnapshots\(snapshots, connections, 0, 0, false\)/,
  'Alt-drag duplication should be grouped with the final move'
);

assert.match(
  nodeManagerSource,
  /async createPreviewDerivedNode[\s\S]*?beginHistoryBatch\?\.\(\)[\s\S]*?finally[\s\S]*?endHistoryBatch\?\.\(\)/,
  'asynchronous preview-derived nodes should create one history entry'
);

assert.match(
  connectionManagerSource,
  /createConnection\(fromNodeId, toNodeId, captureHistory = true\)[\s\S]*?if \(captureHistory\) \{[\s\S]*?this\.state\.scheduleHistoryCapture\?\.\(\)[\s\S]*?removeConnection\(fromNodeId, toNodeId\)[\s\S]*?this\.state\.scheduleHistoryCapture\?\.\(\)/,
  'connection creation and removal should participate in canvas history'
);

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
  /clearSelectionOnClick:\s*false/,
  'main state should remember when a blank-canvas pan can become a deselect click'
);

assert.match(
  mainSource,
  /renderer\.events\.cursorStyles\.default = 'grab'/,
  'PixiJS should use grab as the default canvas cursor before any pointer interaction'
);

assert.match(
  mainSource,
  /function updateTransform\(\)[\s\S]*?state\.nodeManager\?\.updateTransform\(\)/,
  'canvas zoom should transform the DOM node layer so text and icons remain vector-rendered'
);

assert.match(
  mainSource,
  /function isCanvasWheelTarget\(target\)[\s\S]*?target\.closest\('#project-controls, #toolbar, #map-controls, #context-menu'\)[\s\S]*?target\.closest\('\.canvas-node, #canvas-container canvas'\)/,
  'wheel zoom should work over DOM nodes and canvas but not over floating UI panels'
);

assert.match(
  mainSource,
  /function isCanvasWheelTarget\(target\)[\s\S]*?const menu = target\.closest\('\.generation-param-menu, \.text-node-param-menu'\)[\s\S]*?menu\.scrollHeight > menu\.clientHeight[\s\S]*?return false/,
  'only scrollable generation parameter menus should keep native wheel scrolling'
);

assert.match(
  mainSource,
  /const promptEditor = target\.closest\('\.generation-prompt-editor, \.text-node-prompt-editor'\)[\s\S]*?promptEditor\.scrollHeight > promptEditor\.clientHeight[\s\S]*?return false/,
  'scrollable prompt editors should keep native wheel scrolling while non-scrollable editors zoom the canvas'
);

assert.match(
  mainSource,
  /function isCanvasWheelTarget\(target\)[\s\S]*?target\.closest\('\.canvas-node\.text-editing \.canvas-text-editor'\)[\s\S]*?return false/,
  'editing text should keep native wheel scrolling instead of zooming the canvas'
);

assert.match(
  routerSource,
  /on\(document, 'wheel', this\.callbacks\.handleCanvasWheel, \{ passive: false, capture: true \}\)/,
  'wheel zoom should be captured at document level so DOM nodes do not block canvas zoom'
);

assert.match(
  mainSource,
  /function isCanvasPointerTarget\(target\)[\s\S]*?target\.closest\('#project-controls, #toolbar, #map-controls, #context-menu'\)[\s\S]*?target\.closest\('\.canvas-node, #canvas-container canvas'\)/,
  'pointer panning should work over DOM nodes and canvas but not floating UI panels'
);

assert.match(
  mainSource,
  /function handleDocumentPointerDown\(e\)[\s\S]*?e\.button === 1[\s\S]*?e\.button === 0 && state\.isSpacePanning[\s\S]*?beginPan\(e\)/,
  'document pointerdown should start panning with middle button or Space-left over DOM nodes'
);

assert.match(
  routerSource,
  /on\(document, 'pointerdown',[\s\S]*?handleDocumentPointerDown\(e\)[\s\S]*?\{ capture: true \}\)/,
  'pointer panning should be captured at document level so DOM nodes do not block Space panning'
);

assert.match(
  routerSource,
  /on\(document, 'keydown'[\s\S]*?e\.code === 'Space'[\s\S]*?state\.isSpacePanning = true/,
  'keydown should enable Space panning outside text editing'
);

assert.match(
  routerSource,
  /on\(document, 'keydown'[\s\S]*?\(e\.ctrlKey \|\| e\.metaKey\)[\s\S]*?e\.key\.toLowerCase\(\) === 'a'[\s\S]*?state\.nodeManager\?\.selectAllNodes\(\)/,
  'Ctrl+A should select all nodes outside text editing'
);

assert.match(
  routerSource,
  /on\(document, 'keyup'[\s\S]*?e\.code === 'Space'[\s\S]*?state\.isSpacePanning = false/,
  'keyup should disable Space panning'
);

assert.match(
  routerSource,
  /on\(canvas, 'pointerdown'[\s\S]*?e\.button === 1[\s\S]*?e\.button === 0[\s\S]*?beginPan\(e, true\)/,
  'pointerdown should start panning with middle button and blank left drag'
);

assert.match(
  mainSource,
  /function finishPan\(e\)[\s\S]*?const clearSelectionOnClick = state\.clearSelectionOnClick[\s\S]*?state\.clearSelectionOnClick = false[\s\S]*?clearSelectionOnClick && !didPan[\s\S]*?state\.nodeManager\?\.deselectAll\(\)/,
  'blank canvas click should deselect nodes even when document capture finishes the pan first'
);

assert.match(
  routerSource,
  /on\(canvas, 'pointerdown'[\s\S]*?e\.shiftKey[\s\S]*?beginBoxSelect\(e\)/,
  'Shift-left blank drag should start box selection instead of panning'
);

assert.match(
  routerSource,
  /on\(canvas, 'pointermove'[\s\S]*?state\.isBoxSelecting[\s\S]*?updateBoxSelect\(e\)/,
  'pointermove should update the active box selection rectangle'
);

assert.match(
  routerSource,
  /on\(canvas, 'pointerup'[\s\S]*?finishBoxSelect\(e\)/,
  'pointerup should finish box selection'
);

assert.match(
  routerSource,
  /on\(canvas, 'contextmenu'[\s\S]*?getCanvasPointFromEvent\(e\)[\s\S]*?getNodeAt\(point\.wx, point\.wy\)[\s\S]*?if \(clickedNode\) return;[\s\S]*?showContextMenu/,
  'context menu should only open on blank canvas space'
);

assert.match(
  routerSource,
  /on\(canvas, 'dblclick'[\s\S]*?getCanvasPointFromEvent\(e\)[\s\S]*?getNodeAt\(point\.wx, point\.wy\)[\s\S]*?showContextMenu/,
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
  /deleteSelectedNode\(\)\s*{[\s\S]*?Array\.from\(this\.selectedIds\)[\s\S]*?for \(const id of ids\)[\s\S]*?this\.deleteNode\(id, false\)[\s\S]*?return deleted;/,
  'deleteSelectedNode should delete every selected node'
);

// 以下 3 条合并自 check-node-delete.mjs（节点删除链路的完整契约）
assert.match(
  nodeManagerSource,
  /deleteNode\(id, refresh = true\)\s*{[\s\S]*?this\.state\.connectionManager\?\.removeConnectionsForNode\(id\);[\s\S]*?node\.container\?\.remove\(\);[\s\S]*?this\.nodes\.delete\(id\);[\s\S]*?if \(refresh\) this\.requestMinimapRender\(\);[\s\S]*?return true;/,
  'deleteNode should remove connections, remove DOM node, update node map, and refresh minimap'
);

assert.match(
  connectionManagerSource,
  /removeConnectionsForNode\(nodeId\)\s*{[\s\S]*?conn\.graphics\?\.destroy\(\);[\s\S]*?this\.connections = this\.connections\.filter/,
  'ConnectionManager should remove all connections attached to a deleted node'
);

assert.match(
  routerSource,
  /on\(document, 'keydown'[\s\S]*?\bDelete\b[\s\S]*?\bBackspace\b[\s\S]*?state\.nodeManager\?\.deleteSelectedNode\(\)/,
  'EventRouter should delete the selected node on Delete or Backspace'
);

assert.match(
  eventSource,
  /container\.addEventListener\('pointerdown'[\s\S]*?e\.shiftKey[\s\S]*?toggleNodeSelection\(id\)[\s\S]*?startDrag/,
  'node pointerdown should allow Shift selection while preserving drag'
);

console.log('canvas interaction rules are wired');
