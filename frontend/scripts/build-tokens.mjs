// Figma Tokens → CSS 转换脚本 (ES Module)
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = path.join(__dirname, '..');
const LOCAL_TOKENS_DIR = path.join(OUTPUT_DIR, 'tokens', 'figma');
const INPUT_DIR = process.env.FIGMA_TOKENS_DIR || LOCAL_TOKENS_DIR;

// ===== 工具函数 =====

function readJSON(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    console.warn('Cannot read:', filePath, e.message);
    return null;
  }
}

// 将 token 路径转为有效的 CSS 变量名
function toCSSVarName(parts) {
  return '--' + parts
    .join('-')
    .replace(/[/.]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function normalizeFigmaPath(pathStr) {
  return String(pathStr || '').replace(/\//g, '.');
}

function extractTokenValue(token, allTokens, resolveAlias = true, seen = new Set()) {
  if (!token || typeof token !== 'object') return null;

  const aliasData = token.$extensions?.['com.figma.aliasData'];
  const targetName = aliasData?.targetVariableName;
  const targetSetName = aliasData?.targetVariableSetName;
  if (resolveAlias && targetName && targetSetName === 'Color scheme') {
    const refPath = normalizeFigmaPath(targetName);
    const resolved = getTokenByPath(allTokens, refPath);
    if (resolved && resolved !== token && !seen.has(refPath)) {
      seen.add(refPath);
      return extractTokenValue(resolved, allTokens, true, seen);
    }
  }

  return extractValue(token.$value, allTokens, resolveAlias, seen);
}

// 从 $value 中提取 hex 颜色
function extractValue($value, allTokens, resolveAlias = true, seen = new Set()) {
  if ($value === null || $value === undefined) return null;

  // 别名引用：以 { 开头
  if (typeof $value === 'string' && $value.startsWith('{')) {
    const refPath = $value.slice(1, -1);
    if (resolveAlias && allTokens) {
      const resolved = getTokenByPath(allTokens, refPath);
      if (resolved && !seen.has(refPath)) {
        seen.add(refPath);
        return extractTokenValue(resolved, allTokens, true, seen);
      }
    }
    return null; // 无法解析的别名暂时跳过
  }

  // 颜色对象
  if (typeof $value === 'object' && $value !== null) {
    if ($value.hex && $value.alpha !== undefined && $value.alpha < 1) {
      const [r, g, b] = $value.components || hexToRgb($value.hex);
      return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${$value.alpha})`;
    }
    if ($value.hex) return $value.hex;
    if ($value.colorSpace && $value.components) {
      const [r, g, b] = $value.components;
      const a = $value.alpha !== undefined ? $value.alpha : 1;
      if (a < 1) {
        return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
      }
      return rgbToHex(r, g, b);
    }
    if (typeof $value === 'number') return $value;
  }

  return $value;
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255,
  ];
}

function rgbToHex(r, g, b) {
  const toHex = (v) => {
    const hex = Math.round(v * 255).toString(16);
    return hex.length === 1 ? '0' + hex : hex;
  };
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

// 按路径获取 token
function getTokenByPath(tokens, pathStr) {
  if (tokens?.[pathStr]) return tokens[pathStr];
  const parts = pathStr.split('.');
  let current = tokens;
  for (const p of parts) {
    if (current == null) return null;
    if (current[p] != null) {
      current = current[p];
    } else {
      const found = Object.keys(current || {}).find(k => k.split('/').pop() === p);
      if (!found) return null;
      current = current[found];
    }
  }
  return current;
}

function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object') return base;
  const result = { ...(base || {}) };
  for (const [key, value] of Object.entries(extra)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value.$value !== undefined) &&
      base?.[key] &&
      typeof base[key] === 'object' &&
      !(base[key].$value !== undefined)
    ) {
      result[key] = deepMerge(base[key], value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

// 收集所有 token（展平）
function flattenTokens(obj, prefix = '', result = {}) {
  for (const [key, val] of Object.entries(obj)) {
    if (key.startsWith('$')) continue;
    if (key === '$extensions') continue;
    if (typeof val !== 'object' || val === null) continue;

    const newPrefix = prefix ? `${prefix}.${key}` : key;

    if (val.$value !== undefined) {
      result[newPrefix] = val;
    } else {
      flattenTokens(val, newPrefix, result);
    }
  }
  return result;
}

// ===== 主转换逻辑 =====

const lightTokens = readJSON(path.join(INPUT_DIR, 'Color scheme/Light.tokens.json'));
const darkTokens = readJSON(path.join(INPUT_DIR, 'Color scheme/Dark.tokens.json'));
const themeTokens = readJSON(path.join(INPUT_DIR, 'Theme/Theme A.tokens.json'));
const radiusTokens = readJSON(path.join(INPUT_DIR, 'Radius/Mode 1.tokens.json'));
const scalingTokens = readJSON(path.join(INPUT_DIR, 'Scaling/Mode 1.tokens.json'));

const mergedLight = deepMerge(lightTokens || {}, themeTokens || {});
const mergedDark = deepMerge(darkTokens || {}, themeTokens || {});
const allLight = flattenTokens(mergedLight);
const allDark = flattenTokens(mergedDark);
const allRadius = flattenTokens(radiusTokens || {});
const allScaling = flattenTokens(scalingTokens || {});

console.log(`Light tokens: ${Object.keys(allLight).length}`);
console.log(`Dark tokens: ${Object.keys(allDark).length}`);
console.log(`Theme tokens: ${Object.keys(flattenTokens(themeTokens || {})).length}`);
console.log(`Radius tokens: ${Object.keys(allRadius).length}`);
console.log(`Scaling tokens: ${Object.keys(allScaling).length}`);

// ===== 生成 CSS =====
function generateCSS(tokens, selector = ':root', resolveTokens = tokens) {
  const lines = [];
  lines.push(`${selector} {`);

  for (const [tokenPath, token] of Object.entries(tokens)) {
    const cssVarName = toCSSVarName(tokenPath.split('.'));
    const value = extractTokenValue(token, resolveTokens, true);
    if (value !== null && typeof value === 'string') {
      lines.push(`  ${cssVarName}: ${value};`);
    } else if (typeof value === 'number') {
      const unit = tokenPath.includes('Radius') || tokenPath.includes('Scaling') ? 'px' : '';
      lines.push(`  ${cssVarName}: ${value}${unit};`);
    }
  }

  lines.push(`}`);
  return lines.join('\n');
}

// ===== 执行生成 =====

// [R-40] 产物头部说明：这几个 CSS 是 tokens/figma 的**生成结果**。
// 不加说明时，最常见的问题是有人手改产物（下次生成即被覆盖，且改动无声消失），
// 或看到暗色文件变量比亮色少、误判成"生成漏了"。两件事都在这里讲清楚。
const HEADER_LIGHT = `/* 生成产物：由 scripts/build-tokens.mjs 依据 tokens/figma 生成，请勿手改。
   需要改 token 请改源文件，然后运行：node scripts/build-tokens.mjs
   本文件是 :root 基础层，包含全部亮色变量。 */`;

const HEADER_DARK = `/* 生成产物：由 scripts/build-tokens.mjs 依据 tokens/figma 生成，请勿手改。
   本文件**只包含与亮色主题值不同的变量**：值相同的变量由 :root（design-tokens.css）
   继承，不再重复声明。因此这里的变量数少于 design-tokens.css 是预期行为，
   不是生成缺失（见 R-40）。 */`;

// 1. Light Theme CSS
const lightCSS = generateCSS(allLight, ':root', mergedLight);
fs.writeFileSync(
  path.join(OUTPUT_DIR, 'src/design-tokens.css'),
  `${HEADER_LIGHT}\n${lightCSS}`
);
console.log('✅ Generated: src/design-tokens.css');

// 2. Dark Theme CSS
// [R-40] 只输出与 light **值不同**的变量，同值变量交给 :root 继承。
//
// 此前两个文件各自维护全套变量（各 1039 个，其中 132 个值完全相同）。同值变量写两份的
// 唯一后果就是漂移：改主题时漏改一处，两个主题会悄悄不一致，而 diff 上看不出来哪个是对的。
// CSS 层叠天然支持这种下沉 —— [data-theme="dark"] 里没写的变量会继承 :root 的值，
// 既然值相同，继承与重复声明在视觉上完全等价。
if (Object.keys(allDark).length > 0) {
  const lightValues = new Map();
  for (const [tokenPath, token] of Object.entries(allLight)) {
    lightValues.set(toCSSVarName(tokenPath.split('.')), extractTokenValue(token, mergedLight, true));
  }

  const darkOnly = {};
  let inherited = 0;
  for (const [tokenPath, token] of Object.entries(allDark)) {
    const cssVarName = toCSSVarName(tokenPath.split('.'));
    const value = extractTokenValue(token, mergedDark, true);
    if (lightValues.has(cssVarName) && lightValues.get(cssVarName) === value) {
      inherited += 1;
      continue; // 与 light 同值 → 不重复声明，由 :root 继承
    }
    darkOnly[tokenPath] = token;
  }

  const darkCSS = generateCSS(darkOnly, '[data-theme="dark"]', mergedDark);
  fs.writeFileSync(
    path.join(OUTPUT_DIR, 'src/design-tokens-dark.css'),
    `${HEADER_DARK}\n${darkCSS}`
  );
  console.log(`✅ Generated: src/design-tokens-dark.css (${Object.keys(darkOnly).length} 个差异变量，${inherited} 个同值变量由 :root 继承)`);
}

// 3. Radius CSS
const radiusCSS = generateCSS(allRadius, ':root', radiusTokens || {});
fs.writeFileSync(
  path.join(OUTPUT_DIR, 'src/design-tokens-radius.css'),
  `/* Radius Tokens\n   生成产物：由 scripts/build-tokens.mjs 依据 tokens/figma 生成，请勿手改。 */\n${radiusCSS}`
);
console.log('✅ Generated: src/design-tokens-radius.css');

// 4. 打印关键 token 预览
console.log('\n=== 关键颜色预览 ===');
const previewPaths = [
  'Custom.Canvas Background',
  'Variables.Effects.solid',
  'Variables.Effects.translucent',
  'Text.Main',
  'Text.Second',
  'Text.Disable',
  'Panel.solid',
  'Colors.Neutral.Neutral Alpha.4',
  'Colors.Neutral.Neutral Alpha.12',
  'Colors.Neutral.Neutral.1',
  'Colors.Neutral.Neutral.12',
  'Colors.Accent.Accent.6',
  'Colors.Accent.Accent.12',
];
for (const p of previewPaths) {
  const t = allLight[p];
  if (t) {
    const v = extractTokenValue(t, mergedLight, true);
    console.log(`  ${p}: ${v}`);
  }
}
