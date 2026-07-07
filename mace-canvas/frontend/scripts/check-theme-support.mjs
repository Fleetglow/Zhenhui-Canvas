import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const indexSource = readFileSync(join(root, 'index.html'), 'utf8');
const mainSource = readFileSync(join(root, 'src', 'main.js'), 'utf8');
const nodeManagerSource = readFileSync(join(root, 'src', 'NodeManager.js'), 'utf8');
const darkCss = readFileSync(join(root, 'src', 'design-tokens-dark.css'), 'utf8');
const colorSettingsSvg = readFileSync(join(root, 'public', 'icons', 'color-settings.svg'), 'utf8');
const logoSvg = readFileSync(join(root, 'public', 'icons', 'logo.svg'), 'utf8');

assert.match(
  indexSource,
  /href="\/src\/design-tokens-dark\.css"/,
  'index.html should load dark design tokens'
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
  /readThemeColors\(\)[\s\S]*?--text-main[\s\S]*?--panel-solid[\s\S]*?--colors-neutral-neutral-alpha-4/,
  'NodeManager should read semantic Theme CSS variables at runtime'
);

assert.match(
  nodeManagerSource,
  /refreshTheme\(\)[\s\S]*?this\.theme = this\.readThemeColors\(\)[\s\S]*?this\.refreshAllNodeVisuals\(\)/,
  'NodeManager should refresh existing nodes after theme changes'
);

assert.match(
  indexSource,
  /--icon-color:\s*var\(--colors-neutral-neutral-12\)/,
  'DOM icons should use Colors/Neutral/Neutral/12 as their theme color'
);

assert.match(
  indexSource,
  /--Colors-Neutral-Neutral-1:\s*var\(--colors-neutral-neutral-1\)/,
  'index.html should expose the Figma-style Neutral 1 variable alias for inline SVG icons'
);

assert.match(
  indexSource,
  /--Colors-Neutral-Neutral-12:\s*var\(--colors-neutral-neutral-12\)/,
  'index.html should expose the Figma-style Neutral 12 variable alias for inline SVG icons'
);

assert.match(
  indexSource,
  /--Colors-Neutral-Neutral-Alpha-8:\s*var\(--colors-neutral-neutral-alpha-8\)/,
  'index.html should expose the Figma-style Neutral Alpha 8 variable alias for inline SVG icons'
);

assert.match(
  colorSettingsSvg,
  /fill="var\(--Colors-Neutral-Neutral-1, #FCFCFD\)"/,
  'color settings icon fill should use Colors/Neutral/Neutral/1'
);

assert.match(
  colorSettingsSvg,
  /stroke="var\(--Colors-Neutral-Neutral-Alpha-8, rgba\(0, 8, 48, 0\.27\)\)"/,
  'color settings icon stroke should use Colors/Neutral/Neutral Alpha/8'
);

assert.match(
  colorSettingsSvg,
  /stroke-width="1"/,
  'color settings icon stroke width should be 1'
);

assert.match(
  logoSvg,
  /fill="var\(--Colors-Neutral-Neutral-12, #1C2024\)"/,
  'logo dark fill should use Colors/Neutral/Neutral/12'
);

assert.match(
  logoSvg,
  /fill="var\(--Colors-Neutral-Neutral-1, #FCFCFD\)"/,
  'logo light fill should use Colors/Neutral/Neutral/1'
);

assert.match(
  indexSource,
  /\.ui-icon[\s\S]*?color:\s*var\(--icon-color\)[\s\S]*?\.ui-icon svg/,
  'DOM icons should expose inline SVGs styled through currentColor'
);

assert.match(
  indexSource,
  /\.ui-icon\s*\{[^}]*opacity:\s*1;/,
  'DOM icons should render at full opacity by default'
);

assert.doesNotMatch(
  indexSource,
  /\.project-name-btn\s+\.ui-icon\s*\{[^}]*opacity:/,
  'project name icons should not override the full-opacity icon default'
);

assert.doesNotMatch(
  indexSource,
  /:hover\s+\.ui-icon\s*\{[^}]*opacity:/,
  'hover states should only change button backgrounds, not icon opacity'
);

assert.match(
  indexSource,
  /\.project-name-btn:hover\s*\{\s*background:\s*var\(--panel-border-light\);\s*\}/,
  'project name hover should use the theme-aware panel border light variable'
);

assert.match(
  indexSource,
  /\.menu-item:hover\s*\{\s*background:\s*var\(--panel-border-light\);\s*\}/,
  'creation menu item hover should use the theme-aware panel border light variable'
);

assert.doesNotMatch(
  indexSource,
  /--accent:/,
  'unused hardcoded accent variable should not remain in index.html'
);

assert.match(
  indexSource,
  /\.menu-separator-line\s*\{[\s\S]*?background:\s*var\(--colors-neutral-neutral-alpha-3\);[\s\S]*?\}/,
  'creation menu separator should use Colors/Neutral/Neutral Alpha/3'
);

assert.doesNotMatch(
  indexSource,
  /\.(project-name-btn|menu-item):hover\s*\{\s*background:\s*rgba\(0,\s*0,\s*0,\s*0\.04\)/,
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
  /function inlineSvgIcons\(\)[\s\S]*?iconTone[\s\S]*?themeInlineSvg/,
  'main.js should inline SVG icons and respect each icon tone mode'
);

assert.match(
  mainSource,
  /function applyBoxSelectTheme\(\)[\s\S]*?--colors-neutral-neutral-alpha-12[\s\S]*?--colors-neutral-neutral-alpha-3/,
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
  'Pixi node icons should not use Sprite tint because tint flattens multicolor SVG textures'
);

assert.match(
  nodeManagerSource,
  /neutralSvgColors[\s\S]*?'#1C2024'[\s\S]*?themeSvgIcon\(svg\)[\s\S]*?neutralSvgColors\.has[\s\S]*?this\.themeIconHex/,
  'Pixi SVG icon textures should theme neutral paths without flattening multicolor icons'
);

for (const varName of [
  '--text-main',
  '--panel-solid',
  '--background-canvas',
  '--background-grid',
  '--colors-neutral-neutral-alpha-4',
]) {
  assert.match(
    darkCss,
    new RegExp(`${varName}:`),
    `dark token CSS should include ${varName}`
  );
}

assert.match(
  darkCss,
  /--background-canvas:\s*#0F0F12;/,
  'dark token CSS should resolve Theme aliases through the dark Color scheme'
);

console.log('theme switching is wired');
