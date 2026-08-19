import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const iconsSource = readFileSync(join(here, '..', 'src', 'icons.js'), 'utf8');
const indexSource = readFileSync(join(here, '..', 'index.html'), 'utf8');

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
  source,
  /function readTextNodeStyle\(theme\)[\s\S]*?radius:\s*theme\.radius12[\s\S]*?contentPadding:\s*theme\.space16[\s\S]*?toolbarPaddingX:\s*theme\.space12[\s\S]*?toolbarPaddingY:\s*theme\.space8/,
  'text node style should preserve the Figma 300x200 card using runtime Theme radius and spacing tokens'
);

assert.match(
  source,
  /textMain:\s*colorToken\(cssVar\('--Text-Main'[\s\S]*?textSecond:\s*colorToken\(cssVar\('--Text-Second'[\s\S]*?textDisable:\s*colorToken\(cssVar\('--Text-Disable'[\s\S]*?panelDefault:\s*colorToken\(cssVar\('--Panel-default'/,
  'text node should read semantic Theme CSS variables for text and panel colors'
);

assert.match(
  source,
  /neutral1:\s*colorToken\(cssVar\('--Colors-Neutral-Neutral-1'[\s\S]*?neutral12:\s*colorToken\(cssVar\('--Colors-Neutral-Neutral-12'[\s\S]*?neutralAlpha4:\s*colorToken\(cssVar\('--Colors-Neutral-Neutral-Alpha-4'[\s\S]*?neutralAlpha10:\s*colorToken\(cssVar\('--Colors-Neutral-Neutral-Alpha-10'/,
  'text node should read Theme Neutral CSS variables instead of static token values'
);

assert.match(
  source,
  /radius12:\s*numberToken\(cssVar\('--Radius-12'[\s\S]*?space4:\s*numberToken\(cssVar\('--Spacing-4'[\s\S]*?space8:\s*numberToken\(cssVar\('--Spacing-8'[\s\S]*?space12:\s*numberToken\(cssVar\('--Spacing-12'[\s\S]*?space16:\s*numberToken\(cssVar\('--Spacing-16'/,
  'text node should read Theme Radius and Spacing CSS variables'
);

assert.match(
  source,
  /text:\s*\{[\s\S]*?icon:\s*'text'[\s\S]*?inlineIcon\('template'\)[\s\S]*?inlineIcon\('translate'\)[\s\S]*?inlineIcon\('optimize'\)/,
  'text node should use the Figma-matched text, template, translate, and optimize icon keys'
);

for (const iconName of ['text', 'template', 'translate', 'optimize', 'port', 'text-node', 'generate']) {
  assert.match(
    iconsSource,
    new RegExp(`${JSON.stringify(iconName)}:`),
    `shared icon registry should include ${iconName}`
  );
}

assert.doesNotMatch(
  source,
  /\/icons\/[^'"]+\.svg|fetch\(path\)/,
  'text node icons should not depend on runtime public SVG requests'
);

assert.doesNotMatch(
  source,
  /new PIXI\.(Text|Sprite)|PIXI\.Assets|rasterResolution|inflateSvgSize/,
  'text node text and icons should stay DOM/SVG instead of being converted to Pixi textures'
);

assert.match(
  source,
  /inlineIcon\(name, tone = 'neutral'\)[\s\S]*?themeInlineSvg\(svg, tone\)/,
  'text node toolbar should render icons as inline SVG'
);

assert.match(
  source,
  /renderNodeBody\(node\)[\s\S]*?canvas-text-editor\$\{textEmptyClass\}[\s\S]*?data-placeholder="双击输入文本，可使用LLM生成"/,
  'text node placeholder should be top-left aligned at 16px, not centered'
);

assert.match(
  indexSource,
  /\.canvas-text-editor\.is-empty::before[\s\S]*?content:\s*attr\(data-placeholder\)[\s\S]*?left:\s*calc\(var\(--Spacing-16\) \* 1px\)[\s\S]*?top:\s*calc\(var\(--Spacing-16\) \* 1px\)/,
  'empty text editor should render its placeholder at the 16px top-left inset'
);

assert.match(
  source,
  /text-node-params-panel[\s\S]*?renderGenerationInputs\(node\)/,
  'text node parameter panel should render connected input previews'
);

assert.match(
  source,
  /paramsPanel\?\.addEventListener\('click'[\s\S]*?generation-input-remove[\s\S]*?removeConnection\(/,
  'text node input previews should allow removing their source connections'
);

assert.match(
  indexSource,
  /\.text-node-params-panel \.text-node-input-list[\s\S]*?min-height:\s*48px[\s\S]*?flex:\s*0 0 48px/,
  'text node input previews should use the compact 48px preview row'
);

assert.match(
  source,
  /inlineIcon\('template'\)[\s\S]*?inlineIcon\('translate'\)[\s\S]*?inlineIcon\('optimize'\)[\s\S]*?canvas-text-toolbar-divider[\s\S]*?canvas-text-llm-toggle[\s\S]*?inlineIcon\('model'\)[\s\S]*?LLM/,
  'text node toolbar should add a divided LLM text button after template, translate, and optimize actions'
);

assert.match(
  source,
  /openTextParamsNodeId = null[\s\S]*?toggleTextParams\(id\)[\s\S]*?openTextParamsNodeId === id \? null : id/,
  'text node parameters should use explicit LLM button state instead of opening by selection'
);

assert.match(
  source,
  /updateParamPanels\(\)[\s\S]*?textParamsOpen = isTextNode && !isEditing && node\.id === this\.openTextParamsNodeId[\s\S]*?classList\.toggle\('text-params-open', textParamsOpen\)/,
  'text parameter panel should only open for the selected LLM toggle and close while editing'
);

assert.match(
  indexSource,
  /\.text-node-params-panel\s*\{[\s\S]*?width:\s*480px;[\s\S]*?display:\s*none;[\s\S]*?\.canvas-node\.text-params-open \.text-node-params-panel\s*\{[\s\S]*?display:\s*flex;/,
  'text parameter panel should be hidden by default and shown only by its explicit state class'
);

assert.match(
  indexSource,
  /\.canvas-text-toolbar-divider\s*\{[\s\S]*?width:\s*1px;[\s\S]*?height:\s*16px;[\s\S]*?align-self:\s*center;/,
  'text toolbar divider should be vertically centered'
);

assert.match(
  indexSource,
  /\.canvas-text-llm-toggle\s*\{[\s\S]*?height:\s*32px;[\s\S]*?\.canvas-text-llm-toggle \.canvas-node-icon\s*\{[\s\S]*?align-self:\s*center;/,
  'text toolbar should center the model icon inside the LLM button'
);

assert.match(
  indexSource,
  /\.canvas-node \.canvas-node-port[\s\S]*?opacity:\s*0[\s\S]*?\.canvas-node\.selected \.canvas-node-port,[\s\S]*?\.canvas-node\.hover \.canvas-node-port[\s\S]*?opacity:\s*1/,
  'node connection points should appear only when the node is hovered or selected'
);

assertCssRule('.canvas-node-label', /left:\s*-1px;/, 'text node label should sit 1px left like Figma');
assertCssRule('.canvas-node-label', /top:\s*-21px;/, 'text node label should sit 21px above the card like Figma');
assertCssRule('.canvas-node-label', /gap:\s*calc\(var\(--Spacing-4\) \* 1px\);/, 'text node label should use the Figma spacing token');
assertCssRule('.canvas-node-label', /font-size:\s*calc\(var\(--Typography-Font-size-12\) \* 1px\);/, 'text node label should use the Figma 12px font token');
assertCssRule('.canvas-node-label', /line-height:\s*calc\(var\(--Typography-Line-height-16\) \* 1px\);/, 'text node label should use the Figma 16px line-height token');

assertCssRule('.canvas-node-label-icon', /width:\s*14px;/, 'text node label icon should be 14px wide like Figma');
assertCssRule('.canvas-node-label-icon', /height:\s*14px;/, 'text node label icon should be 14px high like Figma');

assertCssRule('.canvas-node-card', /display:\s*flex;/, 'text node card should use the Figma flex card structure');
assertCssRule('.canvas-node-card', /flex-direction:\s*column;/, 'text node card should stack the body and toolbar vertically');
assertCssRule('.canvas-node-card', /border-radius:\s*var\(--Radius-12\);/, 'text node card should use the Figma 12px radius token');
assertCssRule('.canvas-node-card', /border:\s*1px solid var\(--Colors-Neutral-Neutral-Alpha-4\);/, 'text node card should use the Figma default border token');
assert.match(indexSource, /\.canvas-node-card::before\s*\{[\s\S]*?background:\s*var\(--Panel-default\);[\s\S]*?backdrop-filter:\s*blur\(12px\) saturate\(115%\)/);

assert.match(
  indexSource,
  /\.canvas-node\.hover:not\(\.selected\) \.canvas-node-card\s*\{[\s\S]*?border-color:\s*var\(--Colors-Neutral-Neutral-Alpha-7\);[\s\S]*?box-shadow:\s*var\(--panel-shadow\);[\s\S]*?transform:\s*translateY\(-2px\) scale\(1\.02\);/,
  'text node hover should apply the project panel-shadow with lift and scale feedback'
);

assert.match(
  indexSource,
  /\.canvas-node\.selected \.canvas-node-card\s*\{[\s\S]*?border:\s*1px solid var\(--Colors-Neutral-Neutral-Alpha-10\);/,
  'text node selected border should use a 1px Colors/Neutral/Neutral Alpha/10 stroke'
);

assertCssRule('.canvas-text-node-content', /display:\s*flex;/, 'text node content should use a Figma flex column');
assertCssRule('.canvas-text-node-content', /flex-direction:\s*column;/, 'text node content should stack placeholder and toolbar vertically');
assertCssRule('.canvas-text-node-content', /padding:\s*0;/, 'text node content should let the body and toolbar own their Figma padding separately');

assertCssRule('.canvas-text-editor', /padding:\s*calc\(var\(--Spacing-16\) \* 1px\);/, 'text node editor should use the Figma 16px body padding');
assertCssRule('.canvas-text-editor', /font-size:\s*calc\(var\(--Typography-Font-size-14\) \* 1px\);/, 'text node editor should use the Figma 14px font token');
assertCssRule('.canvas-text-editor', /line-height:\s*calc\(var\(--Typography-Line-height-20\) \* 1px\);/, 'text node editor should use the Figma 20px line-height token');
assertCssRule('.canvas-text-editor', /color:\s*var\(--Text-Sub\);/, 'entered text should use the Text/Sub semantic color token');

assertCssRule('.canvas-text-toolbar', /padding:\s*calc\(var\(--Spacing-8\) \* 1px\) calc\(var\(--Spacing-12\) \* 1px\);/, 'text node toolbar should use the Figma 12px horizontal and 8px vertical padding');
assertCssRule('.canvas-text-toolbar', /align-items:\s*flex-end;/, 'text node toolbar should align buttons to the bottom like Figma');
assertCssRule('.canvas-text-toolbar', /justify-content:\s*flex-start;/, 'text node toolbar should keep actions grouped on the left');
assertCssRule('.canvas-text-toolbar', /gap:\s*calc\(var\(--Spacing-8\) \* 1px\);/, 'text node toolbar should separate action groups with the Figma 8px spacing token');

assertCssRule('.canvas-text-action', /width:\s*32px;/, 'text node template action should be 32px wide');
assertCssRule('.canvas-text-action', /height:\s*32px;/, 'text node template action should be 32px tall');
assertCssRule('.canvas-text-action', /padding:\s*calc\(var\(--Spacing-8\) \* 1px\);/, 'text node template action should center its 16px icon with 8px padding');
assertCssRule('.canvas-text-action', /border-radius:\s*var\(--Radius-8\);/, 'text node template action should use the Figma 8px radius token');
assertCssRule('.canvas-text-action', /font-size:\s*calc\(var\(--Typography-Font-size-13\) \* 1px\);/, 'text node template action should use the Figma 13px font token');
assertCssRule('.canvas-text-action', /transition:\s*background 0\.15s;/, 'text node template action should animate only the hover background');

assertCssRule('.canvas-icon-action', /width:\s*32px;/, 'text node icon actions should be 32px wide');
assertCssRule('.canvas-icon-action', /height:\s*32px;/, 'text node icon actions should be 32px high');
assertCssRule('.canvas-icon-action', /padding:\s*calc\(var\(--Spacing-8\) \* 1px\);/, 'text node icon actions should center 16px inline SVGs with 8px padding');
assertCssRule('.canvas-icon-action', /border-radius:\s*var\(--Radius-8\);/, 'text node icon actions should use the Figma 8px radius token');
assertCssRule('.canvas-icon-action', /transition:\s*background 0\.15s;/, 'text node icon actions should animate only the hover background');

assert.match(
  indexSource,
  /\.canvas-text-action:hover,\s*\.canvas-icon-action:hover\s*\{[\s\S]*?background:\s*var\(--Colors-Neutral-Neutral-Alpha-3\);[\s\S]*?\}/,
  'text node toolbar buttons should show a background-only hover state using Theme variables'
);

assert.match(
  indexSource,
  /\.canvas-node-port-in\s*\{[\s\S]*?left:\s*-9px;/,
  'text node input port should half-overlap the card edge like the Figma hover state'
);

assert.match(
  indexSource,
  /\.canvas-node-port-out\s*\{[\s\S]*?right:\s*-8px;/,
  'text node output port should half-overlap the card edge like the Figma hover state'
);

assert.match(
  source,
  /neutralAlpha4:\s*colorToken\(cssVar\('--Colors-Neutral-Neutral-Alpha-4'/,
  'node background should use the Theme default border token matching the Figma text node'
);

assert.match(
  source,
  /neutralAlpha10:\s*colorToken\(cssVar\('--Colors-Neutral-Neutral-Alpha-10'/,
  'node background should use the Theme hover and selected border token matching the Figma text node'
);

assert.match(
  source,
  /updateParamPanels\(\)[\s\S]*?const isTextNode = node\.type === 'text' \|\| node\.type === 'text2img'[\s\S]*?if \(isGenerationNode \|\| isTextNode\)[\s\S]*?renderGenerationInputs\(node\)/,
  'text node input previews should refresh when connections change'
);

console.log('text node style matches Figma source rules');
