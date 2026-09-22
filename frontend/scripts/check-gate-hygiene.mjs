// [7.1] 门禁卫生棘轮（ratchet）
//
// 背景：`check-*.mjs` 里有一批是**源码文本正则断言** —— 它们把文件布局/缩进/引号
// 变成了 CI 契约，重构时会误报，且已成为重构刹车（修复计划 §7.1）。正确方向是改成
// 「import 取值后断言行为」，但这是一次**跨多批次的迁移**（每个脚本都要重新建模行为
// 并做假绿验证），不能一次全改 —— 批量重写正是最可能引入"假绿"的做法。
//
// 本脚本因此不尝试自动迁移，而是提供一个**棘轮**：
//   1) 统计「真行为」与「纯文本」两类脚本的数量；
//   2) 用 `TEXT_ONLY_REGISTRY` 登记当前仍为纯文本的脚本（即技术债清单）；
//   3) **新增的纯文本脚本** → 直接失败（不允许债务增加）；
//   4) 登记项已被迁移（不再纯文本）→ 也失败，提示把它从登记表移除（保证棘轮只往一个方向转）。
//
// 这样进度是单调的、可量化的，且不会因为"没人管"而回退。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const selfName = 'check-gate-hygiene.mjs';

// ---------------------------------------------------------------------------
// 纯文本脚本登记表（技术债清单）—— 每迁移一个就从这里删掉一项。
//
// 分类仅用于产出报告：
//   css-html  = 只读 .css/.html —— Node 无法 import 样式表，文本分析是**本质约束**，
//               不算债，列在此仅为统计口径统一。
//   cross-lang = 需要同时读 Python 与 JS —— 跨语言一致性本质需要文本/数据交换，
//               彻底解法是让两侧读同一份数据（共享 JSON），属独立议题。
//   js-source = 只读 JS 源码 —— **可迁移**，是真正的技术债。
// ---------------------------------------------------------------------------
const TEXT_ONLY_REGISTRY = {
  'check-agent-tools.mjs': 'cross-lang',
  // [7.1] 以下 7 个已迁移为「import 后真跑行为」，从 js-source 债务清单移除：
  //   check-agent / check-canvas-interactions / check-dom-node-rendering /
  //   check-generation-node / check-generation-result-actions /
  //   check-modal-and-lightbox / check-settings-model-selector
  'check-error-contract.mjs': 'cross-lang',
  'check-generation-protocol.mjs': 'cross-lang',
  'check-generation-styles.mjs': 'css-html',
  'check-grid-style.mjs': 'css-html',
  'check-text-node-style.mjs': 'css-html',
  'check-theme-support.mjs': 'css-html',
  'check-tokens-generated.mjs': 'cross-lang',
  'check-tokens.mjs': 'css-html',
};

// ---------------------------------------------------------------------------
// 判定：脚本是否「import 取值后断言行为」
//   任一成立即算真行为：
//     a) 静态 import 了 ../src/ 下的模块
//     b) 动态 import() 了 ../src/ 下的模块
//     c) 用 node:vm 执行源码切片（把实现真正跑起来）
// ---------------------------------------------------------------------------
const isBehaviorBased = (source) =>
  /^import[\s\S]*?from\s+['"]\.\.\/src\//m.test(source) ||
  /await\s+import\(\s*['"]\.\.\/src\//.test(source) ||
  /from\s+['"]node:vm['"]/.test(source);

const files = readdirSync(here)
  .filter((name) => /^check-.*\.mjs$/.test(name) && name !== selfName)
  .sort();

const behavior = [];
const textOnly = [];
for (const name of files) {
  const source = readFileSync(join(here, name), 'utf8');
  (isBehaviorBased(source) ? behavior : textOnly).push(name);
}

// ---------------------------------------------------------------------------
// 棘轮断言
// ---------------------------------------------------------------------------
const unregistered = textOnly.filter((name) => !(name in TEXT_ONLY_REGISTRY));
assert.deepEqual(
  unregistered,
  [],
  '检测到**未登记**的纯文本断言脚本 —— 门禁债务不允许增加。\n'
    + `新增脚本：${unregistered.join(', ')}\n`
    + '请把它改成「import 取值后断言行为」（参考 check-project-save.mjs / check-canvas-history.mjs / '
    + 'check-focus-trap.mjs）；若确实无法（例如只读 .css/.html），再登记进 TEXT_ONLY_REGISTRY 并注明理由。',
);

const alreadyMigrated = Object.keys(TEXT_ONLY_REGISTRY).filter((name) => !textOnly.includes(name));
assert.deepEqual(
  alreadyMigrated,
  [],
  '以下脚本已不再是纯文本断言（迁移完成）—— 请把它们从 TEXT_ONLY_REGISTRY 移除，'
    + '否则棘轮记录会与实际不符：\n'
    + alreadyMigrated.map((name) => `  - ${name}`).join('\n'),
);

const staleEntries = Object.keys(TEXT_ONLY_REGISTRY).filter((name) => !files.includes(name));
assert.deepEqual(staleEntries, [], `TEXT_ONLY_REGISTRY 中有已不存在的脚本：${staleEntries.join(', ')}`);

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------
const countByCategory = (category) =>
  Object.entries(TEXT_ONLY_REGISTRY).filter(([, value]) => value === category).length;

const total = files.length;
const migrated = behavior.length;
const debt = countByCategory('js-source');
console.log(`门禁卫生：${migrated}/${total} 为「import 取值后断言行为」（${Math.round((migrated / total) * 100)}%）`);
console.log(`  真行为脚本      : ${migrated}`);
console.log(`  纯文本 · 本质约束: ${countByCategory('css-html')}（.css/.html，Node 无法 import 样式表）`);
console.log(`  纯文本 · 跨语言  : ${countByCategory('cross-lang')}（需同时读 Python 与 JS）`);
console.log(`  纯文本 · 可迁移  : ${debt}  ← 技术债，建议逐批改为行为断言`);
