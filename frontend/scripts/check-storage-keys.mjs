// [R-39] localStorage 键名必须集中定义，禁止在业务模块里硬编码。
//
// 背景：15+ 个 `zhenhui-*` 键原先散落在 6 个文件里，`zhenhui-canvas-theme` 甚至在
// main.js 与 project-home.js 各写了一遍。改键名要改 6 处，漏一处就是「本页写了、
// 另一页读不到」的静默分叉 —— 而这类问题在代码审查里几乎看不出来，因为两处字符串
// 长得一模一样时没人会怀疑它。
//
// 现在唯一真相源是 `src/storageKeys.js`，其余模块一律通过 `STORAGE_KEYS.*` 引用。
// 本检查负责把这条约定固化下来，防止以后有人顺手又写下字符串字面量。
//
// 覆盖范围（本次补强，此前有两处缺口会让本检查「盖章确认一个不成立的事实」）：
//   1. 递归扫描 src/ 下所有 .js —— 原来只 readdirSync 顶层，将来出现子目录会静默失效；
//   2. 两个 HTML 的首屏主题内联脚本 —— 它必须内联（模块 import 在解析后才执行，
//      来不及阻止首屏闪浅色），是**唯一合法的表外硬编码**。这里断言其字面量等于
//      STORAGE_KEYS.theme：漏改这一处的表现是「刷新时先闪一下浅色再变暗」，极难发现。

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { STORAGE_KEYS } from '../src/storageKeys.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const srcDir = join(root, 'src');

// 引号（含反引号）紧跟 zhenhui- 且以引号收尾的字符串字面量。
// 字符类覆盖数字/下划线/点号，从而不再漏掉 `zhenhui-canvas-v2`、`zhenhui-user_id` 这类键。
// **故意不含冒号**：剪贴板常量 `'zhenhui-canvas:nodes'` 正是靠这一点被放过 ——
// 它是 MIME 风格的内部标记、不是存储键，属既有白名单（见 main.js NODE_CLIPBOARD_TEXT）。
// 另：`'application/x-zhenhui-canvas-nodes'` 的 zhenhui- 前是 `/`，同样匹配不到。
// 末段里的 `\$\{[^}]*\}` 覆盖模板字符串的插值段：`` `zhenhui-draft-${id}` `` 这类
// 拼接键此前整条漏检（中段出现 `${` 就匹配不到收尾引号）。
// 首尾用同一个捕获组（\1）配对引号，避免 `'zhenhui-x"` 这种跨引号误配。
const KEY_LITERAL = /(['"`])zhenhui-(?:[a-z0-9_.-]+|\$\{[^}]*\})+\1/;

const offenders = [];

// readdirSync({ recursive: true }) 需要 Node >= 20.12（本仓库 engines 要求 node>=22）。
const relFiles = readdirSync(srcDir, { recursive: true })
  .map((name) => String(name).replaceAll('\\', '/'))
  .filter((name) => name.endsWith('.js'))
  .sort();

for (const rel of relFiles) {
  if (rel === 'storageKeys.js' || rel.endsWith('/storageKeys.js')) continue; // 真相源本身当然包含这些字面量
  const text = readFileSync(join(srcDir, rel), 'utf8');
  text.split('\n').forEach((line, index) => {
    if (KEY_LITERAL.test(line)) {
      offenders.push(`src/${rel}:${index + 1}: ${line.trim()}`);
    }
  });
}

assert.equal(
  offenders.length,
  0,
  `以下位置硬编码了 zhenhui-* 存储键，请改用 src/storageKeys.js 的 STORAGE_KEYS：\n${offenders.join('\n')}`,
);

// HTML 首屏脚本是唯一的表外硬编码，必须与真相源一致（见 storageKeys.js 顶部清单）。
assert.equal(typeof STORAGE_KEYS.theme, 'string', 'storageKeys.js should export STORAGE_KEYS.theme');
for (const html of ['index.html', 'canvas.html']) {
  const text = readFileSync(join(root, html), 'utf8');
  const found = text.match(/localStorage\.getItem\('(zhenhui-[a-z0-9_.-]+)'\)/);
  assert.ok(
    found,
    `${html} 的首屏主题内联脚本里找不到 zhenhui- 键名（防闪烁脚本被删或被改写成读别的键？）`,
  );
  assert.equal(
    found[1],
    STORAGE_KEYS.theme,
    `${html} 首屏主题键 '${found[1]}' 与 STORAGE_KEYS.theme ('${STORAGE_KEYS.theme}') 不一致；` +
      '漏改会让刷新时先闪一下浅色再变暗',
  );
}

console.log('storage keys are centralized in src/storageKeys.js (src/ recursive + both HTML shells)');
