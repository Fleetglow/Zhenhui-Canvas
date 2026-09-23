import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
// [R8-stale] 原读取 target index.html 有误：本脚本断言的主题/图标/项目控件样式
// 全部定义在 canvas.html（画布主页面），index.html 是 37 行的项目首页。
const indexSource = readFileSync(join(root, 'canvas.html'), 'utf8');
const mainSource = readFileSync(join(root, 'src', 'main.js'), 'utf8');
const nodeManagerSource = readFileSync(join(root, 'src', 'NodeManager.js'), 'utf8');
const rendererSource = readFileSync(join(root, 'src', 'NodeRenderer.js'), 'utf8');
const iconsSource = readFileSync(join(root, 'src', 'icons.js'), 'utf8');
const darkCss = readFileSync(join(root, 'src', 'design-tokens-dark.css'), 'utf8');
// [R-40] dark 已是「仅差异」的覆盖层：与 light 同值的变量不再在 dark 里声明，
// 而是由 :root 继承。所以「主题变量必须存在」要在 light ∪ dark 的并集里断言，
// 否则某个变量两主题取值一旦相同，这条守卫就会无故变红。
const themeCss = `${readFileSync(join(root, 'src', 'design-tokens.css'), 'utf8')}\n${darkCss}`;

assert.match(indexSource, /\.generation-param-menu\s*\{[\s\S]*?background:\s*var\(--Panel-solid\)/);
assert.doesNotMatch(nodeManagerSource, /--Panel-solid/);

function cssBlock(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Array.from(indexSource.matchAll(new RegExp(`[^{}]*${escaped}[^{}]*\\{([\\s\\S]*?)\\}`, 'g')))
    .map((match) => match[1])
    .join('\n');
}

function assertCssRule(selector, pattern, message) {
  assert.match(cssBlock(selector), pattern, message);
}

assert.match(
  indexSource,
  /href="\/src\/design-tokens-dark\.css"/,
  'canvas.html should load dark design tokens'
);

assert.match(
  mainSource,
  /function toggleTheme\(\)[\s\S]*?document\.documentElement\.dataset\.theme/,
  'main.js should toggle data-theme on the document element'
);

assert.match(
  mainSource,
  /state\.nodeManager\?\.refreshTheme\(\)/,
  'theme toggle should refresh Pixi-rendered nodes'
);

assert.match(
  nodeManagerSource,
  /readThemeColors\(\)[\s\S]*?--Text-Main[\s\S]*?--Panel-default[\s\S]*?--Colors-Neutral-Neutral-Alpha-4/,
  'NodeManager should read semantic Theme CSS variables at runtime'
);

assert.match(
  nodeManagerSource,
  /refreshTheme\(\)[\s\S]*?this\.theme = this\.readThemeColors\(\)[\s\S]*?this\.refreshAllNodeVisuals\(\)/,
  'NodeManager should refresh existing nodes after theme changes'
);

assert.match(
  indexSource,
  /\.ui-icon[\s\S]*?color:\s*var\(--Colors-Neutral-Neutral-12\)[\s\S]*?\.ui-icon svg/,
  'DOM icons should use Colors/Neutral/Neutral/12 as their theme color'
);

assert.match(
  iconsSource,
  /"color-settings":[\s\S]*?fill=\\"var\(--Colors-Neutral-Neutral-1, #FCFCFD\)\\"/,
  'color settings icon fill should use Colors/Neutral/Neutral/1'
);

assert.match(
  iconsSource,
  /"color-settings":[\s\S]*?stroke=\\"var\(--Colors-Neutral-Neutral-Alpha-8, rgba\(0, 8, 48, 0\.27\)\)\\"/,
  'color settings icon stroke should use Colors/Neutral/Neutral Alpha/8'
);

assert.match(
  iconsSource,
  /"color-settings":[\s\S]*?stroke-width=\\"1\\"/,
  'color settings icon stroke width should be 1'
);

assert.match(
  iconsSource,
  /"logo":[\s\S]*?fill=\\"var\(--Colors-Neutral-Neutral-12, #1C2024\)\\"/,
  'logo dark fill should use Colors/Neutral/Neutral/12'
);

assert.match(
  iconsSource,
  /"logo":[\s\S]*?fill=\\"var\(--Colors-Neutral-Neutral-1, #FCFCFD\)\\"/,
  'logo light fill should use Colors/Neutral/Neutral/1'
);

assert.match(
  indexSource,
  /\.ui-icon[\s\S]*?color:\s*var\(--Colors-Neutral-Neutral-12\)[\s\S]*?\.ui-icon svg/,
  'DOM icons should expose inline SVGs styled through currentColor'
);

assert.match(
  indexSource,
  /\.ui-icon\s*\{[^}]*opacity:\s*1;/,
  'DOM icons should render at full opacity by default'
);

// [R8-stale] 原锚定 .project-name-btn 已随结构重组改名 .project-back-btn
// （canvas.html:2845，panel 内现在是"返回项目首页"按钮），意图不变。
assert.doesNotMatch(
  indexSource,
  /\.project-back-btn\s+\.ui-icon\s*\{[^}]*opacity:/,
  'project name icons should not override the full-opacity icon default'
);

assert.doesNotMatch(
  indexSource,
  /<div id="project-controls" class="panel">/,
  'new Figma project controls should not put the whole logo/name group in a panel'
);

// [R8-stale] 原断言锚定 <div class="logo-icon"> 与 <button class="project-name-btn">。
// 现结构（canvas.html:2840-2850）：logo 改为 <button class="logo-icon">（可聚焦控件），
// panel 内按钮改名 <button class="project-back-btn">。结构意图不变：
// 松散 logo + panel 包裹 + 内部按钮。
assert.match(
  indexSource,
  /<div id="project-controls">\s*[\s\S]*?<button class="logo-icon"[\s\S]*?<div class="project-name-panel panel">[\s\S]*?<button class="project-back-btn"/,
  'project controls should match the corrected structure: loose logo plus panel wrapper plus inner button'
);

assertCssRule('#project-controls', /gap:\s*calc\(var\(--Spacing-8\) \* 1px\);/, 'project controls should use the new Figma 8px outer gap');
assertCssRule('#project-controls', /padding:\s*0;/, 'project controls outer wrapper should not add panel padding');
assertCssRule('#project-controls', /height:\s*40px;/, 'project controls should keep the 40px Figma height');
assertCssRule('.project-name-panel', /height:\s*40px;/, 'project name panel should be 40px tall');
assertCssRule('.project-name-panel', /padding:\s*4px;/, 'project name panel should own the Figma 4px padding');
// [R8-stale] 原 .project-name-btn 的 height:100%/gap/padding 断言已随结构重组过期：
// 按钮改名 .project-back-btn 且为固定 32px（40px 面板 − 4px×2 padding，语义等同
// "填满 padding 后高度"）；按钮内部 8px 间距改由 .project-name-display 的
// 8px 水平 padding 承担（canvas.html:1530 附近）。
assertCssRule('.project-back-btn', /height:\s*32px;/, 'project back button should fill the padded panel height (40px minus 4px padding)');
assertCssRule('.project-name-display', /padding:\s*0 calc\(var\(--Spacing-8\) \* 1px\);/, 'project name display should carry the Figma 8px horizontal inset');
assertCssRule('.project-back-btn', /border:\s*0;/, 'project name inner button should not own the panel border');
assertCssRule('.project-back-btn', /background:\s*transparent;/, 'project name inner button should only show background on hover');
assertCssRule('.project-back-btn', /border-radius:\s*var\(--Radius-8\);/, 'project name inner button should use the Figma 8px radius');
assertCssRule('#toolbar', /padding:\s*4px;/, 'right toolbar should use the requested 4px padding');

assert.doesNotMatch(
  indexSource,
  /:hover\s+\.ui-icon\s*\{[^}]*opacity:/,
  'hover states should only change button backgrounds, not icon opacity'
);

assert.match(
  indexSource,
  /\.project-back-btn:hover\s*\{\s*background:\s*var\(--Colors-Neutral-Neutral-Alpha-3\);\s*\}/,
  'project name hover should use the theme-aware panel border light variable'
);

assert.match(
  indexSource,
  /\.menu-item:hover\s*\{\s*background:\s*var\(--Colors-Neutral-Neutral-Alpha-3\);\s*\}/,
  'creation menu item hover should use the theme-aware panel border light variable'
);

assert.doesNotMatch(
  indexSource,
  /--accent:/,
  'unused hardcoded accent variable should not remain in index.html'
);

assert.match(
  indexSource,
  /\.menu-separator-line\s*\{[\s\S]*?background:\s*var\(--Colors-Neutral-Neutral-Alpha-3\);[\s\S]*?\}/,
  'creation menu separator should use Colors/Neutral/Neutral Alpha/3'
);

assert.doesNotMatch(
  indexSource,
  /\.(project-back-btn|menu-item):hover\s*\{\s*background:\s*rgba\(0,\s*0,\s*0,\s*0\.04\)/,
  'project panel and creation menu hover colors should not be hardcoded light-mode rgba values'
);

assert.doesNotMatch(
  indexSource,
  /-webkit-mask:\s*var\(--icon\)|mask:\s*var\(--icon\)/,
  'DOM icons should not use CSS masks because masks flatten multicolor SVGs'
);

assert.match(
  mainSource,
  /function themeInlineSvg\(svgText, tone\)[\s\S]*?currentColor/,
  'main.js should theme neutral inline SVG paths through currentColor'
);

assert.match(
  mainSource,
  /import \{ icons as svgIcons \} from '\.\/icons\.js';/,
  'main.js should import the shared icon registry'
);

assert.match(
  mainSource,
  /function inlineSvgIcons\(\)[\s\S]*?svgIcons\[name\][\s\S]*?themeInlineSvg\(svg, tone\)/,
  'main.js should inline SVG icons from the shared icon registry'
);

assert.match(
  mainSource,
  /function inlineSvgIcons\(\)[\s\S]*?iconTone/,
  'main.js should inline SVG icons from the shared icon registry and respect each icon tone mode'
);

assert.doesNotMatch(
  mainSource,
  /fetch\(`?\/icons\/|\/icons\/\$\{name\}\.svg/,
  'DOM icons should not fetch public SVG files at runtime'
);

assert.match(
  nodeManagerSource,
  /import \{ icons as svgIcons \} from '\.\/icons\.js';[\s\S]*?inlineIcon\(name, tone = 'neutral'\)[\s\S]*?svgIcons\[name\]/,
  'DOM node icons should be generated from the shared icon registry'
);

assert.doesNotMatch(
  nodeManagerSource,
  /fetch\(path\)|\/icons\/[^'"]+\.svg|const iconPaths/,
  'DOM node icons should not fetch public SVG files at runtime'
);

assert.match(
  mainSource,
  /function applyBoxSelectTheme\(\)[\s\S]*?--Colors-Neutral-Neutral-Alpha-12[\s\S]*?--Colors-Neutral-Neutral-Alpha-3/,
  'box selection rectangle should read theme-aware neutral alpha variables'
);

assert.match(
  mainSource,
  /ensureBoxSelectElement\(\)[\s\S]*?applyBoxSelectTheme\(\)/,
  'box selection rectangle should apply theme-aware colors when created'
);

assert.match(
  mainSource,
  /beginBoxSelect\(e\)[\s\S]*?applyBoxSelectTheme\(\)/,
  'box selection rectangle should refresh theme-aware colors when selection begins'
);

assert.doesNotMatch(
  mainSource,
  /el\.style\.(border|background)\s*=\s*['"](?:1px solid )?rgba\(/,
  'box selection rectangle should not hardcode rgba border or background colors'
);

assert.doesNotMatch(
  nodeManagerSource,
  /icon\.tint = C\.neutral12\.color/,
  'DOM node icons should not use Sprite tint because node icons are no longer Pixi textures'
);

assert.match(
  rendererSource,
  /neutralSvgColors[\s\S]*?'#1C2024'[\s\S]*?themeInlineSvg\(svgText, tone = 'neutral'\)[\s\S]*?neutralSvgColors\.has[\s\S]*?currentColor/,
  'DOM inline SVG icons should theme neutral paths without flattening multicolor icons'
);

for (const varName of [
  '--Text-Main',
  '--Panel-default',
  '--Background-Canvas',
  '--Background-Grid',
  '--Colors-Neutral-Neutral-Alpha-4',
]) {
  assert.match(
    themeCss,
    new RegExp(`${varName}:`),
    `light or dark token CSS should include ${varName}`
  );
}

assert.match(
  themeCss,
  /--Background-Canvas:\s*#0F0F12;/,
  'theme token CSS should resolve Theme aliases through the dark Color scheme'
);

console.log('theme switching is wired');
