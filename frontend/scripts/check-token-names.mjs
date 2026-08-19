import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const lightCss = readFileSync(join(root, 'src/design-tokens.css'), 'utf8');
const darkCss = readFileSync(join(root, 'src/design-tokens-dark.css'), 'utf8');
const sourceFiles = [
  join(root, 'index.html'),
  join(root, 'src/main.js'),
  join(root, 'src/NodeManager.js'),
  join(root, 'scripts/check-text-node-style.mjs'),
  join(root, 'scripts/check-theme-support.mjs'),
  join(root, 'scripts/check-grid-style.mjs'),
].map((file) => [file, readFileSync(file, 'utf8')]);

for (const css of [lightCss, darkCss]) {
  assert.match(
    css,
    /--Colors-Neutral-Neutral-12:/,
    'Figma token Colors/Neutral/Neutral/12 should generate --Colors-Neutral-Neutral-12'
  );
  assert.match(
    css,
    /--Colors-Neutral-Neutral-Alpha-8:/,
    'Figma token Colors/Neutral/Neutral Alpha/8 should generate --Colors-Neutral-Neutral-Alpha-8'
  );
  assert.doesNotMatch(
    css,
    /--colors-neutral-neutral-12:/,
    'generated token CSS should not use old lowercase neutral variable names'
  );
}

for (const [file, content] of sourceFiles) {
  assert.doesNotMatch(
    content,
    /--colors-neutral/,
    `${file} should use Figma-readable neutral token names`
  );
}

console.log('token names match Figma-readable paths');
