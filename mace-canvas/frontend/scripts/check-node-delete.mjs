import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const nodeManagerSource = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const connectionManagerSource = readFileSync(join(here, '..', 'src', 'ConnectionManager.js'), 'utf8');
const mainSource = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');

assert.match(
  nodeManagerSource,
  /deleteSelectedNode\(\)\s*{[\s\S]*?Array\.from\(this\.selectedIds\)[\s\S]*?for \(const id of ids\)[\s\S]*?this\.deleteNode\(id, false\)[\s\S]*?return deleted;/,
  'NodeManager should delete all selected nodes'
);

assert.match(
  nodeManagerSource,
  /deleteNode\(id, refresh = true\)\s*{[\s\S]*?this\.state\.connectionManager\?\.removeConnectionsForNode\(id\);[\s\S]*?node\.container\.destroy\({\s*children:\s*true\s*}\);[\s\S]*?this\.nodes\.delete\(id\);[\s\S]*?if \(refresh\) this\.requestMinimapRender\(\);[\s\S]*?return true;/,
  'deleteNode should remove connections, destroy graphics, update node map, and refresh minimap'
);

assert.match(
  connectionManagerSource,
  /removeConnectionsForNode\(nodeId\)\s*{[\s\S]*?conn\.graphics\?\.destroy\(\);[\s\S]*?this\.connections = this\.connections\.filter/,
  'ConnectionManager should remove all connections attached to a deleted node'
);

assert.match(
  mainSource,
  /document\.addEventListener\('keydown'[\s\S]*?\bDelete\b[\s\S]*?\bBackspace\b[\s\S]*?state\.nodeManager\?\.deleteSelectedNode\(\)/,
  'main should delete the selected node on Delete or Backspace'
);

console.log('node delete hooks are wired');
