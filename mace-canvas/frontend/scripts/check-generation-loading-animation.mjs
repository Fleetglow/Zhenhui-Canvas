import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');

assert.match(source, /generation-loader-boxes[\s\S]*?generation-loader-box/);
assert.match(source, /Array\.from\(\{ length: 4 \}/);
assert.doesNotMatch(source, /<span class="generation-spinner"><\/span>/);
assert.match(html, /\.generation-single-state:has\(> \.generation-tile-generating\),\s*\.generation-single-state:has\(> \.generation-tile-success\),\s*\.generation-single-state:has\(> \.generation-tile-error\)\s*\{[\s\S]*?padding:\s*0/);
assert.match(html, /\.generation-tile-generating\s*\{[\s\S]*?gap:\s*24px/);
assert.match(html, /\.generation-loader-boxes\s*\{[\s\S]*?--size:\s*12px[\s\S]*?--duration:\s*800ms/);
assert.match(html, /\.generation-loader-box > span:nth-child\(4\)[\s\S]*?--background:\s*var\(--Colors-Neutral-Neutral-Alpha-3\)[\s\S]*?--translate-z:\s*calc\(var\(--size\) \* -2\)/);
assert.match(html, /@keyframes generationLoaderBox1/);
assert.match(html, /@keyframes generationLoaderBox2/);
assert.match(html, /@keyframes generationLoaderBox3/);
assert.match(html, /@keyframes generationLoaderBox4/);
assert.match(html, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.generation-loader-boxes \.generation-loader-box\s*\{\s*animation:\s*none/);
assert.doesNotMatch(html, /\.generation-spinner\s*\{/);

console.log('generation loading boxes animation is wired');
