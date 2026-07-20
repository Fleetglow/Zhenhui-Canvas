import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');

assert.match(source, /renderGenerationTile\(result, fallbackStatus, elapsed, index = 0\)/);
assert.match(source, /generation-result-resolution[\s\S]*?data-result-index="\$\{index\}"/);
assert.match(source, /generation-result-delete[\s\S]*?data-result-index="\$\{index\}"/);
assert.match(source, /inlineIcon\('template-delete'\)/);
assert.match(source, /removeGenerationResult\(id, index\)[\s\S]*?data\.results\.length <= 1[\s\S]*?data\.status = 'idle'[\s\S]*?data\.results = \[\][\s\S]*?data\.results\.splice\(index, 1\)/);
assert.match(source, /querySelectorAll\('\.generation-result-delete'\)[\s\S]*?removeGenerationResult\(id, Number\(button\.dataset\.resultIndex\)\)/);
assert.match(source, /querySelectorAll\('\.generation-tile-success img'\)[\s\S]*?naturalWidth[\s\S]*?naturalHeight/);
assert.match(html, /\.generation-result-resolution[\s\S]*?display:\s*none/);
assert.match(html, /\.generation-tile-success:hover \.generation-result-resolution[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.generation-tile-success:hover \.generation-time-badge[\s\S]*?display:\s*none/);
assert.match(html, /\.generation-tile-success:hover \.generation-result-delete[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.canvas-node\.dragging \.generation-tile-success\.is-drag-source \.generation-result-resolution[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.canvas-node\.dragging \.generation-tile-success\.is-drag-source \.generation-time-badge[\s\S]*?display:\s*none/);
assert.match(source, /closest\('\.generation-tile-success, \.generation-idle-preview'\)\?\.classList\.add\('is-drag-source'\)/);
assert.match(source, /const minW = [\s\S]*?results\?\.length > 1[\s\S]*?\? 512[\s\S]*?node\.minW \|\| NODE_W/);

console.log('generation result hover metadata and deletion are wired');
