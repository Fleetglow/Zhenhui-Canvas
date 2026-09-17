import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const nodeManagerSource = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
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

assert.match(
  nodeManagerSource,
  /createNodeElement\(node\)[\s\S]*?document\.createElement\('div'\)[\s\S]*?className = `canvas-node/,
  'NodeManager should create each node as a DOM element'
);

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
