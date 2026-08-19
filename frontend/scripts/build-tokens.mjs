// Figma Tokens → CSS + JS 转换脚本 (ES Module)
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
    .replace(/[^a-zA-Z0-9\-]/g, '')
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

// ===== 生成 JS 模块 =====
function generateJS(tokens, exportName = 'tokens', resolveTokens = tokens) {
  const obj = {};

  for (const [tokenPath, token] of Object.entries(tokens)) {
    const parts = tokenPath.split('.');
    let current = obj;

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].replace(/\//g, '');
      if (i === parts.length - 1) {
        const value = extractTokenValue(token, resolveTokens, true);
        current[p] = value;
      } else {
        if (!current[p]) current[p] = {};
        current = current[p];
      }
    }
  }

  return `// Auto-generated from Figma Tokens - DO NOT EDIT MANUALLY
// Generated: ${new Date().toISOString()}

export const ${exportName} = ${JSON.stringify(obj, null, 2)
    .replace(/"([a-zA-Z0-9_$]+)":/g, '$1:')};

export default ${exportName};
`;
}

// ===== 执行生成 =====

// 1. Light Theme CSS
const lightCSS = generateCSS(allLight, ':root', mergedLight);
fs.writeFileSync(
  path.join(OUTPUT_DIR, 'src/design-tokens.css'),
  lightCSS
);
console.log('✅ Generated: src/design-tokens.css');

// 2. Dark Theme CSS
if (Object.keys(allDark).length > 0) {
  const darkCSS = generateCSS(allDark, '[data-theme="dark"]', mergedDark);
  fs.writeFileSync(
    path.join(OUTPUT_DIR, 'src/design-tokens-dark.css'),
    darkCSS
  );
  console.log('✅ Generated: src/design-tokens-dark.css');
}

// 3. Radius CSS
const radiusCSS = generateCSS(allRadius, ':root', radiusTokens || {});
fs.writeFileSync(
  path.join(OUTPUT_DIR, 'src/design-tokens-radius.css'),
  `/* Radius Tokens */\n${radiusCSS}`
);
console.log('✅ Generated: src/design-tokens-radius.css');

// 4. JS Token 模块
const jsContent = generateJS(allLight, 'tokens', mergedLight);
fs.writeFileSync(
  path.join(OUTPUT_DIR, 'src/design-tokens.js'),
  jsContent
);
console.log('✅ Generated: src/design-tokens.js');

// 5. 打印关键 token 预览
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
