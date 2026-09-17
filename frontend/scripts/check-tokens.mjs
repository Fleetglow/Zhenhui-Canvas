// token 生成链契约：源目录必须是项目内 tokens/figma，且生成的 CSS 变量名保持 Figma 可读路径
// 合并自 check-token-source.mjs + check-token-names.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

// ===== 源目录 =====
const buildSource = readFileSync(join(here, 'build-tokens.mjs'), 'utf8');

assert.match(
  buildSource,
  /LOCAL_TOKENS_DIR\s*=\s*path\.join\(OUTPUT_DIR,\s*'tokens',\s*'figma'\)/,
  'token builder should define a project-local Figma token source directory'
);

assert.match(
  buildSource,
  /process\.env\.FIGMA_TOKENS_DIR\s*\|\|\s*LOCAL_TOKENS_DIR/,
  'token builder should default to the project-local token source, with env override only'
);

assert.doesNotMatch(
  buildSource,
  /F:\/Users\/Desktop|E:\/Users\/Desktop/,
  'token builder should not depend on desktop export paths'
);

// ===== 变量命名 =====
const lightCss = readFileSync(join(root, 'src/design-tokens.css'), 'utf8');
const darkCss = readFileSync(join(root, 'src/design-tokens-dark.css'), 'utf8');
const sourceFiles = [
  join(root, 'canvas.html'),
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

console.log('token source is project-local and names match Figma-readable paths');
