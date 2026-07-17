import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');
const errorStyle = html.match(/\.generation-tile-error\s*\{[\s\S]*?\n\s*\}/)?.[0] ?? '';

assert.ok(errorStyle);
assert.doesNotMatch(errorStyle, /background(?:-color)?\s*:/);

console.log('generation error tile has no background');
