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

// [R8-stale] 原断言锚定 updateDrag 内的字面量 `node.container.style.left = \`${newX}px\``
// 已过期：updateDrag 重构为 items.forEach 内直接写 node.x/node.y（NodeManager.js:3294-3301，
// 不再有 newX 中间变量）。意图不变：拖动过程中位置更新后仍触发 requestMinimapRender（:3304）。
assert.match(
  source,
  /updateDrag\([^)]*\)\s*{(?:(?!\n  endDrag\(\)).)*node\.container\.style\.left = `\$\{node\.x\}px`;(?:(?!\n  endDrag\(\)).)*this\.requestMinimapRender\(\);/s,
  'updateDrag should request a minimap render during node movement'
);

// [R16] 断言目标随实现迁移：镜像赋值已收敛到唯一入口 setSelection
// （NodeManager.js 的 setSelection 内），原字面量 `state.selectedNodeId = id/null`
// 不再出现在调用点。意图不变：选中/清空后仍同步镜像并触发 minimap 重绘。
assert.match(
  source,
  /selectNode\([^)]*\)\s*{[\s\S]*?this\.setSelection\(this\.selectedIds, \{ active: this\.selectedId \}\);[\s\S]*?this\.requestMinimapRender\(\);/,
  'selectNode should sync selection state for minimap styling'
);

assert.match(
  source,
  /deselectAll\(refresh = true\)\s*{[\s\S]*?this\.setSelection\(this\.selectedIds, \{ active: this\.selectedId \}\);[\s\S]*?if \(refresh\) this\.requestMinimapRender\(\);/,
  'deselectAll should sync selection state for minimap styling'
);

console.log('minimap refresh hooks are wired');
