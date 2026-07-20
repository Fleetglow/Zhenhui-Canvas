import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');
const idleShell = html.match(/\.generation-idle-shell\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? '';
const idleInner = html.match(/\.generation-idle-inner\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? '';

assert.match(idleShell, /padding:\s*16px/);
assert.match(idleInner, /border-radius:\s*var\(--Radius-8\)/);
assert.match(html, /\.generation-idle-preview\s*\{[\s\S]*?border-radius:\s*calc\(var\(--Radius-12\) - 1px\)/);
assert.match(html, /\.generation-single-state > \.generation-result-tile\s*\{[\s\S]*?border-radius:\s*calc\(var\(--Radius-12\) - 1px\)/);
assert.doesNotMatch(html, /\.canvas-node-card:has\(\.canvas-gen-node-content\)\s*\{/);
assert.doesNotMatch(html, /\.canvas-node-card:has\(\.generation-single-state > \.generation-tile-(?:generating|success)\)/);
assert.match(html, /\.canvas-node-card\s*\{[\s\S]*?background:\s*var\(--Panel-default\)/);
assert.match(html, /\.generation-multi-grid \.generation-result-tile::after\s*\{[\s\S]*?border:\s*1px solid var\(--Colors-Neutral-Neutral-Alpha-4\)/);
assert.match(html, /\.generation-multi-grid \.generation-result-tile:hover::after\s*\{[\s\S]*?border-color:\s*var\(--Colors-Neutral-Neutral-Alpha-12\)/);

console.log('generation idle content fills the node card');
