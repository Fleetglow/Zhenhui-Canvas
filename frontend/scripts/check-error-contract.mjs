// 契约校验：后端错误响应必须同时返回 `error` 与 `detail`（两键同值，兼容新旧前端）。
//
// 为什么不能只做「文件里出现 error / detail 两个字符串」的弱断言：
//   那种断言在「某个 handler 只回 detail」的回归下依然会通过（因为文件别处仍有 error 字样）。
// 本脚本改用**构造点级别的静态分析**：
//   1) 抽取所有 error 响应体的构造点（JSONResponse content=、_error_body），
//      逐个要求其解析结果同时含 error 与 detail；
//   2) 显式检测「只含 detail」的回归模式（本任务修复的 RequestSizeLimitMiddleware 原状）；
//   3) 校验 raise HTTPException 的异常均被已注册的 handler 收口，
//      从而保证 R36 等新增 400 文案自动获得双键，无需单独登记；
//   4) 校验前端消费单一来源常量 ERROR_MESSAGE_KEYS，防止键顺序在多处硬编码漂移。
//
// 退出码 0 = 契约成立。

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(here, '..', '..', 'backend');
const read = (...parts) => readFileSync(join(backendRoot, ...parts), 'utf8');

const mainSource = read('main.py');
const securitySource = read('middleware', 'security.py');
const errorHandlerSource = read('middleware', 'error_handler.py');
const frontendErrorSource = readFileSync(join(here, '..', 'src', 'ErrorHandler.js'), 'utf8');

// ---------------------------------------------------------------------------
// 1) 抽取 error 响应体的构造点，并逐个判定是否满足双键契约
// ---------------------------------------------------------------------------

// 允许「构造点返回双键体」的两种合法形态：
//   a) 字面量 dict 同时含 "error" 与 "detail"（键顺序/额外键如 "details" 不限）
//   b) 委托给共享 helper（_error_body）
const hasErrorKey = /"error"\s*:/;
const hasDetailKey = /"detail"\s*:/;

// 收集形如 JSONResponse( ... content=<EXPR> ... ) 的调用片段。
// 逐字符扫描以正确处理嵌套括号/字符串，避免正则跨片段误配。
function extractJsonResponses(source) {
  const sites = [];
  const marker = 'JSONResponse(';
  let idx = source.indexOf(marker);
  while (idx !== -1) {
    let i = idx + marker.length;
    let depth = 1;
    let inStr = null;
    while (i < source.length && depth > 0) {
      const ch = source[i];
      if (inStr) {
        if (ch === '\\') { i += 2; continue; }
        if (ch === inStr) inStr = null;
      } else if (ch === '"' || ch === "'") {
        inStr = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      i += 1;
    }
    const call = source.slice(idx, i);
    const line = source.slice(0, idx).split('\n').length;
    const contentMatch = call.match(/content\s*=\s*([\s\S]*?)(?:,\s*headers\s*=|\)\s*$)/);
    sites.push({ line, call, content: contentMatch ? contentMatch[1].trim() : '' });
    idx = source.indexOf(marker, i);
  }
  return sites;
}

const jsonResponseSites = [
  ...extractJsonResponses(mainSource).map((s) => ({ ...s, file: 'main.py' })),
  ...extractJsonResponses(securitySource).map((s) => ({ ...s, file: 'middleware/security.py' })),
  ...extractJsonResponses(errorHandlerSource).map((s) => ({ ...s, file: 'middleware/error_handler.py' })),
];

assert.ok(jsonResponseSites.length > 0, '未找到任何 JSONResponse 构造点，检查器可能已失效');

const violations = [];
for (const site of jsonResponseSites) {
  const c = site.content;
  const isDoubleKeyLiteral = hasErrorKey.test(c) && hasDetailKey.test(c);
  // 委托给共享 helper 也算合法 —— helper 本身会被下面的断言逐一核验
  const delegatesToHelper = /_error_body\s*\(/.test(c) || /\.to_dict\s*\(/.test(c);
  // 非错误响应（如流式下载 JSON）不在契约范围：仅当字面量里出现 detail/error 单键才算破坏
  const looksLikeErrorBody = hasDetailKey.test(c) || hasErrorKey.test(c) || delegatesToHelper;

  if (looksLikeErrorBody && !(isDoubleKeyLiteral || delegatesToHelper)) {
    violations.push(`${site.file}:${site.line} → content=${c.slice(0, 120)}`);
  }
}

assert.deepStrictEqual(
  violations,
  [],
  `发现只返回 detail（缺 error）的错误响应体，破坏双键契约：\n${violations.join('\n')}`
);

// 显式回归检测：曾经修复的「只含 detail」模式绝不能再出现。
const detailOnlyPattern = /content\s*=\s*\{\s*"detail"\s*:/;
assert.doesNotMatch(
  securitySource,
  detailOnlyPattern,
  'security.py 出现 content={"detail": ...} 单键错误体（RequestSizeLimitMiddleware 回归）'
);
assert.doesNotMatch(
  errorHandlerSource,
  detailOnlyPattern,
  'error_handler.py 出现 content={"detail": ...} 单键错误体'
);

// ---------------------------------------------------------------------------
// 2) 共享 helper 本身必须构造双键
// ---------------------------------------------------------------------------
assert.match(
  securitySource,
  /def _error_body\(message: str\) -> dict:[\s\S]*?return \{"error": message, "detail": message\}/,
  'security.py 的 _error_body helper 必须返回 error 与 detail 双键'
);
assert.ok(
  (securitySource.match(/_error_body\(/g) || []).length >= 4,
  'RequestSizeLimitMiddleware 的 400/413 分支应全部经由 _error_body（扫描到的调用数偏少）'
);

// 注：[7.7 死代码清理] 原先这里还有一条「ApiError.to_dict 必须返回双键」的断言，
// 但 `ApiError` 全仓**零 raise**（定义/注册/处理器/导出四处齐备却无人使用），
// 已随 utils/api_error.py 一并删除。双键契约的覆盖面由下面「所有 JSONResponse 构造点
// 逐点判定」+「_error_body helper」+「HTTPException handler 双键」共同保证。

// ---------------------------------------------------------------------------
// 3) 异常收口：所有 raise HTTPException 须由已注册 handler 补双键
// ---------------------------------------------------------------------------
for (const key of [
  'app.add_exception_handler(HTTPException, http_exception_handler)',
  'app.add_exception_handler(StarletteHTTPException, http_exception_handler)',
]) {
  assert.ok(mainSource.includes(key), `缺少异常处理器注册：${key}`);
}

// http_exception_handler 必须输出双键（这是所有 raise HTTPException 文案获得双键的唯一来源，
// 因此 R36 新增的「源工作空间不存在，无法移动项目」等 400 文案自动获得双键，无需单独登记）
assert.match(
  errorHandlerSource,
  /async def http_exception_handler\([\s\S]*?content=\{"error": detail, "detail": detail\}/,
  'http_exception_handler 必须输出 error 与 detail 双键'
);

// 至少存在若干 raise HTTPException 站点，确保上面的收口断言确实有意义
function pythonSources(dir) {
  const chunks = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__pycache__') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) chunks.push(...pythonSources(path));
    else if (entry.name.endsWith('.py')) chunks.push(readFileSync(path, 'utf8'));
  }
  return chunks;
}
const raisedHttpExceptions = pythonSources(backendRoot).join('\n').match(/raise HTTPException\(/g)?.length ?? 0;
assert.ok(
  raisedHttpExceptions > 0,
  'backend 未发现 raise HTTPException，异常收口断言可能已失焦'
);

// ---------------------------------------------------------------------------
// 4) 前端单一来源常量：契约键只在一处定义，且被消费
// ---------------------------------------------------------------------------
assert.match(
  frontendErrorSource,
  /export const ERROR_MESSAGE_KEYS = \['detail', 'error', 'message', 'msg'\];/,
  'ErrorHandler.js 必须导出 ERROR_MESSAGE_KEYS 单一来源常量'
);
assert.match(
  frontendErrorSource,
  /ERROR_MESSAGE_KEYS\s*\.\s*map\(/,
  'ErrorHandler.js 必须消费 ERROR_MESSAGE_KEYS，而非再硬编码键数组'
);
// 回归：契约键数组只应出现在 ERROR_MESSAGE_KEYS 的**定义**处（恰好一次）。
// 若别处再出现，说明又回到了多处硬编码、契约容易漂移。
const keyArrayOccurrences = frontendErrorSource.match(/\['detail', 'error', 'message', 'msg'\]/g) || [];
assert.strictEqual(
  keyArrayOccurrences.length,
  1,
  `契约键数组应仅在 ERROR_MESSAGE_KEYS 定义处出现 1 次，实际出现 ${keyArrayOccurrences.length} 次`
);

console.log(`error/detail contract holds across ${jsonResponseSites.length} response sites`);
