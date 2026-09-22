// [R-40] 生成的 CSS 必须与 tokens/figma 源保持同步。
//
// 背景：design-tokens*.css 是 build-tokens.mjs 的**产物**，但此前没有校验，
// 于是出现了「改了源没重新生成」或「直接手改产物」两种漂移方式 —— 两者都会让
// 源文件与产物悄悄不一致，而且从 diff 上看不出哪个才是真相。
//
// 做法：跑一次生成，把结果与磁盘上的现有内容比对（**不依赖 git**，
// 因此产物尚未提交时也能正常工作）。比对完把文件恢复原样，不留下副作用。
//
// 三个实现要点（都是踩过的坑）：
//   1. 比对前统一换行：仓库 .gitattributes 是 `* text=auto`，Windows 检出的产物是
//      CRLF，而生成脚本写出的是 LF，逐字节比对会恒定失败并给出误导性指引。
//   2. 恢复放进 finally：生成脚本按 light→dark→radius 顺序非原子地写三个文件，
//      中途抛错时必须保证已写出的也被还原。
//   3. 只在内容真的变了时才写回：无条件 writeFileSync 会刷新 mtime，让 git 的
//      stat 缓存变脏（git status 报 M 但 diff 为空）。
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const GENERATED = [
  'src/design-tokens.css',
  'src/design-tokens-dark.css',
  'src/design-tokens-radius.css',
];

// 行尾归一化：见文件头要点 1
const normalize = (text) => text.replace(/\r\n/g, '\n');
const before = GENERATED.map((file) => readFileSync(join(root, file), 'utf8'));

// 固定源目录：build-tokens.mjs 会读 FIGMA_TOKENS_DIR，继承外部环境变量会让本次
// 校验比的是仓库外的 token 源 —— 产物与仓库内源不同步也会被判成通过。
const childEnv = { ...process.env };
delete childEnv.FIGMA_TOKENS_DIR;

let after;
try {
  try {
    execFileSync(process.execPath, [join(here, 'build-tokens.mjs')], {
      cwd: root,
      stdio: 'pipe',
      env: childEnv,
    });
  } catch (error) {
    // stdio: 'pipe' 会把子进程的报错吞掉，不打印的话只剩一个没有上下文的退出码。
    // stdout/stderr 可能是 Buffer（未设 encoding 时）或 undefined（进程被信号杀掉），
    // 统一按 UTF-8 解码，且只在确有内容时打印，避免刷出两行空白。
    const stdout = error.stdout?.toString('utf8') || '';
    const stderr = error.stderr?.toString('utf8') || '';
    if (stdout.trim()) console.error(stdout);
    if (stderr.trim()) console.error(stderr);
    throw error;
  }
  after = GENERATED.map((file) => readFileSync(join(root, file), 'utf8'));
} finally {
  // 恢复现场：本检查不应产生任何文件变更
  GENERATED.forEach((file, index) => {
    if (readFileSync(join(root, file), 'utf8') !== before[index]) {
      writeFileSync(join(root, file), before[index]);
    }
  });
}

GENERATED.forEach((file, index) => {
  assert.equal(
    normalize(after[index]),
    normalize(before[index]),
    `${file} 与 tokens/figma 源不同步。` +
      '请运行 `node scripts/build-tokens.mjs` 并提交生成结果；不要手改产物。',
  );
});

console.log('design tokens are in sync with tokens/figma');
