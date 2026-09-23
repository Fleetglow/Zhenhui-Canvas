// [7.1 门禁升级] 本脚本的主体是「节点必须渲染成 DOM/SVG 而不是 Pixi 纹理」这条结构约束，
// 它只能靠读源码确认（断言的是"没有 import pixi.js"、"用了 document.createElement"，
// 这类负向/结构约束无法用行为表达）。
//
// 但其中"节点数据契约"是可以真跑的：import NodeManager，断言 ensureGenerationData 真的
// 补齐默认值、getGenerationInputs 真的按连接收集输入。旧的文本断言只看那两个方法名
// 还在不在，把实现改成返回空对象也会通过。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

import { NodeManager } from '../src/NodeManager.js';
import { IMAGE_GENERATION_TYPE, GENERATION_DEFAULTS } from '../src/constants.js';

const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// 行为面：节点数据契约必须真的生效
// ---------------------------------------------------------------------------
const manager = Object.create(NodeManager.prototype);
manager.nodes = new Map();
manager.state = { connectionManager: { connections: [] } };

const node = { id: 1, type: IMAGE_GENERATION_TYPE, data: {} };
const data = manager.ensureGenerationData(node);
assert.equal(data.ratio, GENERATION_DEFAULTS.ratio, 'a fresh generation node must receive the default ratio');
assert.equal(data.resolution, GENERATION_DEFAULTS.resolution, 'a fresh generation node must receive the default resolution');
assert.deepEqual(data.results, [], 'a fresh generation node must start with no results');
assert.equal(data.count, 1, 'a fresh generation node must request one result');

// 已有字段必须保留，不能被默认值覆盖
node.data.prompt = '用户写的';
node.data.ratio = '16:9';
const again = manager.ensureGenerationData(node);
assert.equal(again.prompt, '用户写的', 'ensuring data must not overwrite an existing prompt');
assert.equal(again.ratio, '16:9', 'ensuring data must not overwrite an existing ratio');

// 输入收集：文本节点的内容必须成为下游的文本输入，失败的图片结果必须被排除
manager.nodes.set(1, node);
manager.nodes.set(2, { id: 2, type: 'text', data: { text: '描述' } });
manager.nodes.set(3, { id: 3, type: IMAGE_GENERATION_TYPE, data: { results: [{ status: 'error', url: '/bad' }], image: '/fallback.png' } });
manager.state.connectionManager.connections = [
  { fromNodeId: 2, toNodeId: 1 },
  { fromNodeId: 3, toNodeId: 1 },
];
const inputs = manager.getGenerationInputs(node);
assert.deepEqual(inputs.map((input) => input.kind), ['text', 'image'], 'connected nodes must become inputs, text first');
assert.equal(inputs[0].value, '描述', 'a text node must contribute its text');
assert.equal(inputs[1].value, '/fallback.png', 'a node with no successful result must fall back to its idle image');
assert.equal(inputs.some((input) => input.value === '/bad'), false, 'a failed result must never become an input');

// ---------------------------------------------------------------------------
// 结构面：DOM/SVG 渲染约束（负向断言，无法用行为表达）
// ---------------------------------------------------------------------------

const nodeManagerSource = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const rendererSource = readFileSync(join(here, '..', 'src', 'NodeRenderer.js'), 'utf8');
const mainSource = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');
const htmlSource = readFileSync(join(here, '..', 'canvas.html'), 'utf8');

assert.doesNotMatch(
  nodeManagerSource,
  /import\s+\*\s+as\s+PIXI|new PIXI\.(Text|Sprite|Graphics|Container)|PIXI\.Assets/,
  'NodeManager should render nodes as DOM/SVG instead of Pixi textures'
);

assert.match(
  htmlSource,
  /<div id="node-layer" class="node-html-overlay"><\/div>/,
  'index.html should provide a DOM node layer above the Pixi canvas'
);

assert.match(
  nodeManagerSource,
  /this\.layer = document\.getElementById\('node-layer'\)/,
  'NodeManager should attach nodes to the DOM node layer'
);

const createNodeElement = rendererSource.match(/createNodeElement\(node\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
const paintNodeElement = rendererSource.match(/paintNodeElement\(el, node\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
assert.match(createNodeElement, /document\.createElement\('div'\)/, 'createNodeElement should allocate the node element');
assert.match(createNodeElement, /this\.paintNodeElement\(el, node\)/, 'createNodeElement should paint the element it creates');
assert.match(paintNodeElement, /className = `canvas-node/, 'paintNodeElement should mark the element as a canvas node');

assert.match(
  nodeManagerSource,
  /inlineIcon\(name, tone = 'neutral'\)[\s\S]*?themeInlineSvg\(svg, tone\)/,
  'NodeManager should render node icons using the shared inline SVG registry'
);

assert.match(
  mainSource,
  /function updateTransform\(\)[\s\S]*?state\.nodeManager\?\.updateTransform\(\)/,
  'canvas transform should update the DOM node layer transform'
);

assert.doesNotMatch(
  mainSource,
  /setViewportScale\(state\.scale\)/,
  'main should not ask DOM nodes to rebuild raster textures on zoom'
);

console.log('DOM/SVG node rendering rules are wired');
