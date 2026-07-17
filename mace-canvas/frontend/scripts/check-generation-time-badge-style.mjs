import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');
const badgeStyle = html.match(/\.generation-time-badge\s*\{[\s\S]*?\n\s*\}/)?.[0] ?? '';

assert.ok(badgeStyle);
assert.match(badgeStyle, /color:\s*var\(--Text-White\)/);
assert.match(html, /\.generation-time-badge\.is-generating\s*\{[\s\S]*?color:\s*var\(--Colors-Default-white\)/);

console.log('generation time badge uses state-specific white tokens');
