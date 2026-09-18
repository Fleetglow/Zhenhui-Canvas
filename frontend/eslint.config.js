// ESLint flat config (ESLint 9+)
//
// 目的：为前端建立**最小**静态门禁，直接针对本项目历史上漏到上线前的病灶 ——
//   「未定义引用」(no-undef)。R7 的悬空调用 `scheduleProjectSave` 就是这类
//   缺陷漏过所有检查的直接受害者，no-undef 是它的对症规则。
//
// 规则集刻意最小化，只保留两条：
//   - no-undef:      "error" —— 未定义即报错（门禁核心）
//   - no-unused-vars:"warn"  —— 未使用变量仅告警（历史代码噪音，不阻断门禁）
//
// 覆盖范围：src/、scripts/、tests/ 三个目录。
//
// globals 白名单策略：
//   本仓库是「Vite + 原生 ES 模块（无框架）」：
//     - src/     运行在浏览器 → 需要浏览器全局（window/document/...）
//     - scripts/ 运行在 Node  → 需要 Node 全局（process/console/...）
//     - tests/   运行在 Node（vitest environment: 'node'）→ 需要 Node 全局
//   PixiJS 8 通过 `import * as PIXI from 'pixi.js'` 引入（ESM），故 PIXI 不作为
//   全局；但为兼容脚本中可能出现的全局引用，仍白名单化 PIXI，避免误报。
//   白名单以「实际报出的 no-undef」为准收敛，不做无差别全量浏览器 API 罗列。

import js from '@eslint/js';

const browserGlobals = {
  // 核心浏览器全局
  window: 'readonly',
  document: 'readonly',
  navigator: 'readonly',
  location: 'readonly',
  history: 'readonly',
  localStorage: 'readonly',
  sessionStorage: 'readonly',
  // 定时器 / 帧
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  requestAnimationFrame: 'readonly',
  cancelAnimationFrame: 'readonly',
  queueMicrotask: 'readonly',
  // 网络 / 编解码
  fetch: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  Headers: 'readonly',
  Request: 'readonly',
  Response: 'readonly',
  atob: 'readonly',
  btoa: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  // 观察者 / 事件
  ResizeObserver: 'readonly',
  MutationObserver: 'readonly',
  IntersectionObserver: 'readonly',
  Event: 'readonly',
  CustomEvent: 'readonly',
  KeyboardEvent: 'readonly',
  MouseEvent: 'readonly',
  PointerEvent: 'readonly',
  DragEvent: 'readonly',
  WheelEvent: 'readonly',
  // DOM / 媒体 / 文件
  HTMLElement: 'readonly',
  SVGElement: 'readonly',
  Node: 'readonly',
  Element: 'readonly',
  DOMRect: 'readonly',
  Image: 'readonly',
  Audio: 'readonly',
  Blob: 'readonly',
  File: 'readonly',
  FormData: 'readonly',
  FileReader: 'readonly',
  DOMParser: 'readonly',
  XMLHttpRequest: 'readonly',
  createImageBitmap: 'readonly',
  OffscreenCanvas: 'readonly',
  ImageData: 'readonly',
  Path2D: 'readonly',
  // 其他常用
  console: 'readonly',
  crypto: 'readonly',
  performance: 'readonly',
  getComputedStyle: 'readonly',
  matchMedia: 'readonly',
  structuredClone: 'readonly',
  CSS: 'readonly',
  customElements: 'readonly',
  alert: 'readonly',
  confirm: 'readonly',
  prompt: 'readonly',
  globalThis: 'readonly',
  // 视口尺寸 / 浏览器异常 / SSE（src 内存在裸引用）
  innerWidth: 'readonly',
  innerHeight: 'readonly',
  DOMException: 'readonly',
  EventSource: 'readonly',
  // PixiJS 8 走 ESM import，但保留兜底白名单避免全局引用误报
  PIXI: 'readonly',
};

const nodeGlobals = {
  process: 'readonly',
  console: 'readonly',
  global: 'readonly',
  Buffer: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  module: 'readonly',
  require: 'readonly',
  exports: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  queueMicrotask: 'readonly',
  fetch: 'readonly',
  atob: 'readonly',
  btoa: 'readonly',
};

export default [
  {
    // 不检查构建产物与依赖
    ignores: ['dist/**', 'node_modules/**', '**/*.min.js'],
  },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: browserGlobals,
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': 'warn',
      // 提示级（不阻塞门禁）：catch {} 吞 localStorage 异常是本仓库刻意模式；
      // 断言脚本的正则刻意匹配源码 2 空格缩进。
      'no-empty': 'warn',
      'no-regex-spaces': 'warn',
      'no-useless-escape': 'warn',
    },
  },
  {
    files: ['scripts/**/*.mjs', 'scripts/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...nodeGlobals, ...browserGlobals },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': 'warn',
      'no-empty': 'warn',
      'no-regex-spaces': 'warn',
      'no-useless-escape': 'warn',
    },
  },
  {
    // 单元测试跑在 Node 环境（vitest 配置 environment: 'node'），需要 Node 全局
    // （典型如 Buffer —— 构造 mojibake 输入时使用）。无需浏览器全局。
    files: ['tests/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: nodeGlobals,
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': 'warn',
      'no-empty': 'warn',
      'no-regex-spaces': 'warn',
      'no-useless-escape': 'warn',
    },
  },
];
