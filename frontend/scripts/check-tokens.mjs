// token 生成链契约：源目录必须是项目内 tokens/figma，且生成的 CSS 变量名保持 Figma 可读路径
// 合并自 check-token-source.mjs + check-token-names.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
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

// [R-40] dark 只输出与 light 值不同的变量（同值交给 :root 继承），
// 所以「变量必须存在」只能在 light ∪ dark 的并集里断言 —— 单独要求 dark 含有它，
// 会在两个主题取值恰好相同时无故变红，而正确修法其实是改去重白名单，不是补值。
const tokenCss = `${lightCss}\n${darkCss}`;
for (const css of [tokenCss]) {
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

// ===== [7.4] 引用完整性：被引用的 token 必须已定义（构建期硬失败）=====
//
// 背景：`agent-panel.css` 曾有 4 处引用**不存在**的 `--Colors-Warning-*`
// （真实命名是 `--Colors-Semantic-Warning-*`）。无兜底时浏览器会把**整条声明丢弃**，
// 且这 5 处已随 `npm run build` 进入 dist 产物 —— 是"已出货的缺陷"。
// 此前本脚本只断言 2 个变量名存在，完全没有覆盖"被引用但未定义"这一面，所以漏了过去。
//
// 定义来源必须同时覆盖三处，否则会误报（踩过）：
//   1) `src/*.css`（design-tokens*.css 与各组件样式）
//   2) `canvas.html` / `index.html` 的内联 <style>
//   3) `src/*.js` 模板串里的 `style="--x: ..."` —— NodeManager / ImageAnnotationEditor
//      会动态注入这类局部变量（如 --tile-aspect-ratio / --ratio-value / --iae-mode-icon），
//      以及 `setProperty('--x', ...)`。
const ALLOW_UNDEFINED = new Set([
  // 允许"被引用但未定义"的例外：仅限**运行时按需注入**且当前无静态来源的变量。
  // 当前为空 —— 保持严格。加白名单前请先确认它确实无法静态定义。
]);

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'tokens']);
const walkFiles = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
};

const allFiles = walkFiles(root);
const cssOrHtml = allFiles.filter((f) => ['.css', '.html'].includes(extname(f)));
const jsFiles = allFiles.filter((f) => ['.js', '.mjs'].includes(extname(f)));

const definedTokens = new Set();
const recordDefinitions = (text) => {
  for (const m of text.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) definedTokens.add(m[1]);
  for (const m of text.matchAll(/setProperty\(\s*['"](--[A-Za-z0-9_-]+)['"]/g)) definedTokens.add(m[1]);
};
for (const file of [...cssOrHtml, ...jsFiles]) recordDefinitions(readFileSync(file, 'utf8'));

const undefinedRefs = [];
for (const file of [...cssOrHtml, ...jsFiles]) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const m of line.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g)) {
      const token = m[1];
      if (definedTokens.has(token) || ALLOW_UNDEFINED.has(token)) continue;
      undefinedRefs.push({
        file: file.slice(root.length).replace(/\\/g, '/'),
        line: index + 1,
        token,
        hasFallback: Boolean(m[2]),
      });
    }
  });
}

if (undefinedRefs.length) {
  const dropped = undefinedRefs.filter((r) => !r.hasFallback);
  const masked = undefinedRefs.filter((r) => r.hasFallback);
  const lines = undefinedRefs.map(
    (r) => `  ${r.file}:${r.line}  ${r.token}${r.hasFallback ? '  (有兜底，降级掩盖)' : '  (无兜底，声明被整条丢弃)'}`
  );
  assert.fail(
    `引用了未定义的 CSS 变量：${undefinedRefs.length} 处`
      + `（无兜底 ${dropped.length} / 有兜底 ${masked.length}）\n`
      + `${lines.join('\n')}\n`
      + '修法：改用已定义的 token（命名参考 design-tokens.css），或在 design-tokens 源里补上该变量。'
  );
}

assert.ok(definedTokens.size > 500, `已定义 token 数量异常偏少（${definedTokens.size}），token 产物可能未生成`);
console.log(
  `all ${definedTokens.size} referenced-or-defined CSS variables resolve; `
    + 'no undefined token is referenced'
);
