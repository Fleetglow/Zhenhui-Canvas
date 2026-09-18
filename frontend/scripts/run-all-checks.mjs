#!/usr/bin/env node
// 聚合执行器：一次跑完 scripts/ 下所有 check-*.mjs，输出 PASS/FAIL 汇总。
//
// 收集方式：readdirSync 动态收集（**不硬编码列表**），这样以后新增
//   check-*.mjs 会自动被纳入，不会漏跑。
//
// 判定规则（重要，供维护者参考）：
//   1) **以子进程退出码为准**（primary）。本仓库所有 check-*.mjs 均使用
//      node:assert —— 失败即抛 AssertionError，Node 进程以非 0 退出；
//      成功仅 console.log 一行并正常退出 0。因此退出码是权威信号。
//   2) **输出关键字兜底**（fallback）：个别脚本可能自行 try/catch 吞掉异常
//      或因环境问题（如 unhandledRejection）打印了失败字样却异常地以 0 退出。
//      为避免"退出码 0 但输出里有 FAIL"漏判，额外扫描 stdout/stderr：
//      若出现 `AssertionError` / `ReferenceError` / `TypeError` /
//      `SyntaxError` / `\bFAIL\b` / `Uncaught` / `未通过` 等关键字，
//      即使退出码为 0 也判为 FAIL。
//   二者取"更严格"的一方：任一命中即 FAIL。
//
// 退出码：全部通过 → 0；任一条 FAIL → 1。

import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// 动态收集所有 check-*.mjs（排除聚合器自身；本文件名为 run-all-checks.mjs，
// 不以 check- 前缀开头，天然不会自匹配，但显式过滤更稳）。
const checkFiles = readdirSync(here)
  .filter((name) => /^check-.*\.mjs$/.test(name))
  .sort();

if (checkFiles.length === 0) {
  console.error('未发现任何 check-*.mjs —— 聚合器可能找错了目录');
  process.exit(1);
}

// 输出中出现这些关键字 = 视为失败（兜底，见文件头判定规则说明）。
const FAILURE_MARKERS = [
  /AssertionError/,
  /ReferenceError/,
  /TypeError/,
  /SyntaxError/,
  /RangeError/,
  /\bError:/,
  /\bFAIL(ED)?\b/,
  /Uncaught/,
  /未通过|校验失败/,
];

const results = [];
let failed = 0;

for (const file of checkFiles) {
  const started = Date.now();
  const proc = spawnSync(process.execPath, [join(here, file)], {
    encoding: 'utf8',
    cwd: dirname(here),
  });
  const ms = Date.now() - started;
  const output = `${proc.stdout || ''}\n${proc.stderr || ''}`;
  const exitCode = proc.status;

  const markerHit = FAILURE_MARKERS.some((re) => re.test(output));
  // 退出码非 0 或 输出含失败关键字 → FAIL
  const ok = exitCode === 0 && !markerHit;

  if (!ok) failed += 1;
  results.push({ file, ok, exitCode, markerHit, ms });

  const label = ok ? 'PASS' : 'FAIL';
  const detail = ok
    ? `${ms}ms`
    : `exit=${exitCode}${markerHit ? ' (output marker matched)' : ''} ${ms}ms`;
  console.log(`  ${label}  ${file}  ${detail}`);
  // [CI-FIX] 失败时透传子进程输出。CI 日志记录的是本聚合器的 stdout；不透传的话
  // 远端只能看到 "exit=1"，看不到真实的 AssertionError / ReferenceError 报错
  // （首次 CI 运行的排查就卡在这里，只能靠本地假设反推）。
  if (!ok) {
    const lines = output.trim().split('\n');
    if (lines.length && lines[0]) {
      lines.slice(0, 30).forEach((line) => console.log(`        | ${line}`));
      if (lines.length > 30) console.log('        | …（输出已截断）');
    }
  }
}

const passed = checkFiles.length - failed;
console.log('');
console.log(`Check summary: ${passed}/${checkFiles.length} passed`);
if (failed > 0) {
  console.log(`Failed checks:`);
  for (const r of results.filter((r) => !r.ok)) {
    console.log(`  - ${r.file} (exit=${r.exitCode}${r.markerHit ? ', marker' : ''})`);
  }
}

process.exit(failed > 0 ? 1 : 0);
