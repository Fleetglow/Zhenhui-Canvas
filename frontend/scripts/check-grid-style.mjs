import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const mainSource = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');
const drawGridSource = mainSource.match(/function drawGrid\(\) \{[\s\S]*?\n\}/)?.[0] || '';

assert.match(
  mainSource,
  /const GRID_SIZE = 24/,
  'canvas grid should use the 24px Background_grid unit from Figma'
);

assert.match(
  mainSource,
  /const GRID_DOT_RADIUS = 1/,
  'canvas grid should render 1px radius dots for closer visual weight to Figma'
);

assert.match(
  mainSource,
  /function parseCssPaint\(value, fallbackColor = 0x000000, fallbackAlpha = 1\)/,
  'canvas colors should preserve rgba alpha from Figma variables'
);

assert.match(
  mainSource,
  /cssVar\('--Background-Grid',\s*'rgba\(0, 9, 50, 0\.1\)'\)/,
  'canvas grid dots should read the Theme background-grid variable'
);

assert.match(
  drawGridSource,
  /g\.setFillStyle\(\{ color: grid\.color, alpha: grid\.alpha \}\)/,
  'canvas grid dots should use the rgba alpha from --Background-Grid'
);

assert.match(
  drawGridSource,
  /g\.circle\(x, y, GRID_DOT_RADIUS\)/,
  'drawGrid should draw Figma-style dot cells'
);

assert.doesNotMatch(
  drawGridSource,
  /g\.lineTo\(/,
  'drawGrid should not render line-based grid strokes'
);

assert.match(
  drawGridSource,
  /state\.app\.stage\.addChildAt\(sprite, 0\)/,
  'grid should be rendered on the fixed screen stage, not inside the zoomed world'
);
assert.match(
  drawGridSource,
  /tilePosition\.set\(offsetX, offsetY\)/,
  'panning should shift the cached grid tile instead of redrawing dots'
);

assert.doesNotMatch(
  mainSource,
  /state\.world\.addChild\(state\.grid\)/,
  'grid should not be added to the zoomed world container'
);

assert.match(
  drawGridSource,
  /const width = state\.app\.screen\.width/,
  'grid should use screen-space width so dot density does not follow zoom'
);

assert.match(
  drawGridSource,
  /const height = state\.app\.screen\.height/,
  'grid should use screen-space height so dot density does not follow zoom'
);

assert.match(
  drawGridSource,
  /const offsetX = \(\(state\.position\.x % GRID_SIZE\) \+ GRID_SIZE\) % GRID_SIZE/,
  'grid should pan with the viewport using a screen-space offset'
);

assert.doesNotMatch(
  drawGridSource,
  /state\.app\.screen\.(width|height) \/ state\.scale/,
  'grid bounds should not divide by state.scale'
);

console.log('canvas grid matches Figma dot grid rules');
