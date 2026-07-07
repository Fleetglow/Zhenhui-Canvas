import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const nodeManagerPath = join(here, '..', 'src', 'NodeManager.js');
const source = readFileSync(nodeManagerPath, 'utf8');

assert.match(
  source,
  /createNode\([^)]*\)\s*{[\s\S]*?this\.requestMinimapRender\(\);[\s\S]*?return id;/,
  'createNode should request a minimap render after node geometry changes'
);

assert.match(
  source,
  /endDrag\(\)\s*{[\s\S]*?this\.requestMinimapRender\(\);[\s\S]*?this\.dragging = null;/,
  'endDrag should request a minimap render before clearing drag state'
);

assert.match(
  source,
  /updateDrag\([^)]*\)\s*{(?:(?!\n  endDrag\(\)).)*node\.container\.style\.left = `\$\{newX\}px`;(?:(?!\n  endDrag\(\)).)*this\.requestMinimapRender\(\);/s,
  'updateDrag should request a minimap render during node movement'
);

assert.match(
  source,
  /selectNode\([^)]*\)\s*{[\s\S]*?this\.state\.selectedNodeId = id;[\s\S]*?this\.requestMinimapRender\(\);/,
  'selectNode should sync selection state for minimap styling'
);

assert.match(
  source,
  /deselectAll\(refresh = true\)\s*{[\s\S]*?this\.state\.selectedNodeId = null;[\s\S]*?this\.state\.selectedNodeIds = new Set\(\);[\s\S]*?if \(refresh\) this\.requestMinimapRender\(\);/,
  'deselectAll should sync selection state for minimap styling'
);

console.log('minimap refresh hooks are wired');
