// Figma Tokens → CSS + JS 转换脚本
// 读取 Figma 导出的 .tokens.json 文件，生成：
//   1. src/design-tokens.css  (CSS 自定义属性)
//   2. src/design-tokens.js  (JS 模块)
//   3. src/design-tokens-dark.css  (暗色主题)

const fs = require('fs');
const path = require('path');

// ===== 配置 =====
const INPUT_DIR = 'E:/Users/Desktop/变量';
const OUTPUT_DIR = path.join(__dirname, '..');

// ===== 工具函数 =====

// 读取 JSON
function readJSON(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    console.warn('Cannot read:', filePath, e.message);
    return null;
  }
}

// 将 token 路径转为有效的 CSS 变量名
// "Colors.Neutral.Neutral.1" → "--color-neutral-1"
function toCSSVarName(parts) {
  return '--' + parts
    .join('-')
    .replace(/[.*\/]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9\-]/g, '')
    .toLowerCase();
}

// 从 $value 中提取 hex 颜色
// $value 可能是：
//   - { "colorSpace": "srgb", "components": [...], "alpha": 1, "hex": "#FFF" }
//   - "{Colors.Neutral.Neutral/1}"  (别名引用)
//   - 直接数值（如 Radius）
function extractValue($value, allTokens, resolveAlias = true) {
  if ($value === null || $value === undefined) return null;

  // 别名引用：以 { 开头
  if (typeof $value === 'string' && $value.startsWith('{')) {
    const refPath = $value.slice(1, -1); // 去掉 {}
    if (resolveAlias && allTokens) {
      const resolved = getTokenByPath(allTokens, refPath);
      if (resolved) return extractValue(resolved.$value, allTokens, true);
    }
    return `var(${refPath.toLowerCase().replace(/\./g, '-').replace(/\s/g, '-')})`;
  }

  // 颜色对象
  if (typeof $value === 'object' && $value !== null) {
    if ($value.hex) return $value.hex;
    if ($value.colorSpace && $value.components) {
      const [r, g, b] = $value.components;
      const a = $value.alpha !== undefined ? $value.alpha : 1;
      if (a < 1) {
        return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
      }
      return rgbToHex(r, g, b);
    }
    // 数字值
    if (typeof $value === 'number') return $value;
  }

  // 直接值
  return $value;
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
  const parts = pathStr.split('.');
  let current = tokens;
  for (const p of parts) {
    if (current == null) return null;
    // 处理带 / 的 key
    if (current[p] != null) {
      current = current[p];
    } else {
      // 尝试找到匹配的 key
      const found = Object.keys(current || {}).find(k => k.split('/').pop() === p);
      if (!found) return null;
      current = current[found];
    }
  }
  return current;
}

// 收集所有 token（展平）
function flattenTokens(obj, prefix = '', result = {}) {
  for (const [key, val] of Object.entries(obj)) {
    if (key.startsWith('$')) continue;  // 跳过 $type/$value 等
    if (key === '$extensions') continue;
    if (typeof val !== 'object' || val === null) continue;

    const newPrefix = prefix ? `${prefix}.${key}` : key;

    if (val.$value !== undefined) {
      // 这是一个 token
      result[newPrefix] = val;
    } else {
      // 继续递归
      flattenTokens(val, newPrefix, result);
    }
  }
  return result;
}

// ===== 主转换逻辑 =====

// 读取所有输入文件
const lightTokens = readJSON(path.join(INPUT_DIR, 'Color scheme/Light.tokens.json'));
const darkTokens = readJSON(path.join(INPUT_DIR, 'Color scheme/Dark.tokens.json'));
const radiusTokens = readJSON(path.join(INPUT_DIR, 'Radius/Mode 1.tokens.json'));
const scalingTokens = readJSON(path.join(INPUT_DIR, 'Scaling/Mode 1.tokens.json'));

// 展平所有 token
const allLight = flattenTokens(lightTokens || {});
const allDark = flattenTokens(darkTokens || {});
const allRadius = flattenTokens(radiusTokens || {});
const allScaling = flattenTokens(scalingTokens || {});

console.log(`Light tokens: ${Object.keys(allLight).length}`);
console.log(`Dark tokens: ${Object.keys(allDark).length}`);
console.log(`Radius tokens: ${Object.keys(allRadius).length}`);
console.log(`Scaling tokens: ${Object.keys(allScaling).length}`);

// ===== 生成 CSS（Light Theme） =====
function generateCSS(tokens, selector = ':root') {
  const lines = [];
  lines.push(`${selector} {`);

  for (const [tokenPath, token] of Object.entries(tokens)) {
    const cssVarName = toCSSVarName(tokenPath.split('.'));
    const value = extractValue(token.$value, tokens, true);
    if (value !== null && typeof value === 'string') {
      lines.push(`  ${cssVarName}: ${value};`);
    } else if (typeof value === 'number') {
      // 判断单位
      const unit = tokenPath.includes('Radius') ? 'px' : '';
      lines.push(`  ${cssVarName}: ${value}${unit};`);
    }
  }

  lines.push(`}`);
  return lines.join('\n');
}

// ===== 生成 JS 模块 =====
function generateJS(tokens, exportName = 'tokens') {
  const obj = {};

  for (const [tokenPath, token] of Object.entries(tokens)) {
    const parts = tokenPath.split('.');
    let current = obj;

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].replace(/\//g, '');
      if (i === parts.length - 1) {
        // 最后一层：赋值
        const value = extractValue(token.$value, tokens, true);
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
    .replace(/"([^"]+)":/g, '$1:')  // 去掉 key 的引号（有效 JS 标识符）
    .replace(/:"(#[A-Fa-f0-9]+)"/g, ': "$1"')  // 颜色值加引号
  };

export default ${exportName};
`;
}

// ===== 执行生成 =====

// 1. 生成 Light Theme CSS
const lightCSS = generateCSS(allLight, ':root');
fs.writeFileSync(
  path.join(OUTPUT_DIR, 'src/design-tokens.css'),
  lightCSS
);
console.log('✅ Generated: src/design-tokens.css');

// 2. 生成 Dark Theme CSS
if (Object.keys(allDark).length > 0) {
  const darkCSS = generateCSS(allDark, '[data-theme="dark"]');
  fs.writeFileSync(
    path.join(OUTPUT_DIR, 'src/design-tokens-dark.css'),
    darkCSS
  );
  console.log('✅ Generated: src/design-tokens-dark.css');
}

// 3. 生成 Radius CSS
const radiusCSS = generateCSS(allRadius, ':root');
fs.writeFileSync(
  path.join(OUTPUT_DIR, 'src/design-tokens-radius.css'),
  `/* Radius Tokens */\n${radiusCSS}`
);
console.log('✅ Generated: src/design-tokens-radius.css');

// 4. 生成 JS Token 模块（Light）
const jsContent = generateJS(allLight, 'tokens');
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
  'Colors.Neutral.Neutral.1',
  'Colors.Neutral.Neutral.12',
  'Colors.Accent.Accent.6',
  'Colors.Accent.Accent.12',
];
for (const p of previewPaths) {
  const t = allLight[p];
  if (t) {
    const v = extractValue(t.$value, allLight, true);
    console.log(`  ${p}: ${v}`);
  }
}
