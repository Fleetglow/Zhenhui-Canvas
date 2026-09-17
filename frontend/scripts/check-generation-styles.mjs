// 生成节点的样式契约：错误瓦片 / 空态 / 加载动画 / 计时徽标
// 合并自 check-generation-{error,idle,loading-animation,time-badge}-style.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'canvas.html'), 'utf8');
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');

// ===== 错误瓦片 =====
const errorStyle = html.match(/\.generation-tile-error\s*\{[\s\S]*?\n\s*\}/)?.[0] ?? '';

assert.ok(errorStyle);
// [R8-stale] 原断言"错误瓦片不得有 background"已过期：视觉设计已改为给错误瓦片
// 显式的 Panel-default 背景以承载错误文案与复制按钮（canvas.html:1746-1748）。
// 意图更新为：错误瓦片使用主题面板背景色，而非透明/彩色底。
assert.match(errorStyle, /background:\s*var\(--Panel-default\)/);
assert.match(errorStyle, /color:\s*var\(--Colors-Semantic-Error-10\)/);

// ===== 空态 =====
const idleShell = html.match(/\.generation-idle-shell\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? '';
const idleInner = html.match(/\.generation-idle-inner\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? '';

assert.match(idleShell, /padding:\s*16px/);
assert.match(idleInner, /border-radius:\s*var\(--Radius-8\)/);
assert.match(html, /\.generation-idle-preview\s*\{[\s\S]*?border-radius:\s*calc\(var\(--Radius-12\) - 1px\)/);
assert.match(html, /\.generation-single-state > \.generation-result-tile\s*\{[\s\S]*?border-radius:\s*calc\(var\(--Radius-12\) - 1px\)/);
assert.doesNotMatch(html, /\.canvas-node-card:has\(\.canvas-gen-node-content\)\s*\{/);
assert.doesNotMatch(html, /\.canvas-node-card:has\(\.generation-single-state > \.generation-tile-(?:generating|success)\)/);
assert.match(html, /\.canvas-node-card\s*\{[\s\S]*?background:\s*var\(--Panel-default\)/);
// [R8-stale] 原断言"::after 常驻 1px Alpha-4 边框 + hover 时边框升为 Alpha-12"已过期：
// 现行设计（canvas.html:1696-1713）为基础态 border: 0（无描边）、hover 保持无描边、
// 仅选中态（.is-selected::after）显示 2px Alpha-12 描边。意图更新为：
// 多图网格瓦片的描边只属于选中态，使用主题 Alpha token。
assert.match(html, /\.generation-multi-grid \.generation-result-tile::after\s*\{[\s\S]*?border:\s*0;/);
assert.match(html, /\.generation-multi-grid \.generation-result-tile\.is-selected::after,[\s\S]*?border:\s*2px solid var\(--Colors-Neutral-Neutral-Alpha-12\)/);

// ===== 加载动画 =====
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

// ===== 计时徽标 =====
const badgeStyle = html.match(/\.generation-time-badge\s*\{[\s\S]*?\n\s*\}/)?.[0] ?? '';

assert.ok(badgeStyle);
assert.match(badgeStyle, /color:\s*var\(--Text-White\)/);
assert.match(html, /\.generation-time-badge\.is-generating\s*\{[\s\S]*?color:\s*var\(--Colors-Default-white\)/);

console.log('generation node styles (error/idle/loading/time-badge) are wired');
