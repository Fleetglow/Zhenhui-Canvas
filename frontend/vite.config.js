// vite.config.js
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// [H-01] 文档级安全响应头必须加在**这里**，而不是只加在后端。
//
// 后端 `SecurityHeadersMiddleware` 只包住 FastAPI app，它的头挂在 `/api/*` 的 JSON
// 响应上；用户真正打开的 HTML 由 Vite dev server 提供（后端没有 StaticFiles/mount，
// run.py 固定跑 `npm run dev`）。而 **CSP / X-Frame-Options / nosniff 这类头只对
// 「文档响应」生效** —— 加在 JSON 上浏览器既不执行也不上报，等于完全空转：
// 后端那份 CSP 看起来像「灰度中」，实际一条违例都收不到。
//
// 这不是理论风险：本应用有删项目、导入覆盖全部数据、更换数据目录、消耗 API 额度
// 这类不可逆操作，点击劫持可实际达成。
//
// CSP 策略与后端保持**逐字一致**，report-uri 指向 `/api/csp-report`（Vite 的 /api 代理
// 会转给后端，即后端已实现的落点），这样灰度数据来源是同一个通道。
// script-src 故意不带 'unsafe-inline'：report-only 不阻断渲染，去掉它才能让「内联脚本」
// 这类最需要观察的违例真正上报出来。
//
// ✅ 两类永久违例源都已消除（此前每次加载必报 4 条，现已清零）：
//   1. 内联主题引导脚本 → 外置成 `public/theme-bootstrap.js`，HTML 里以**经典脚本**
//      （不加 type="module"）引入。放 public/ 而不是 src/ 是硬约束：Vite 只打包
//      type="module" 的 script src，经典脚本会原样输出 `<script src="/src/...">`，
//      dev 能跑、dist 直接 404。
//   2. PixiJS v8 的 `new Function`（着色器 / uniform 同步代码生成 + eval 能力探测）
//      → `src/main.js` 顶部 `import 'pixi.js/unsafe-eval'`，官方 polyfill 用普通循环
//      替换掉全部 `new Function`，连探测本身都不会再触发。
//      ⚠️ 少了这一行就转 enforce，`AbstractRenderer` 会抛
//      "Current environment does not allow unsafe-eval"，画布直接不渲染。
//
// 剩下的收尾顺序（**不能反**）：先观察一段 /api/csp-report 确认无新违例 →
//   'report-sample' 收窄成实际白名单 → 去掉 `-Report-Only` 转 enforce。
//   注意 tests/securityHeaders.test.js 有一条断言锁住「本轮不做 enforce」，
//   转 enforce 时必须同步改那条。
const cspReportOnly = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'report-sample'",
  // Vite HMR 客户端在 WebSocket ping 不通时会退化为 `new SharedWorker(blobURL)`
  // （node_modules/vite/dist/client/client.mjs:935）。worker-src 没指定就一路回退到
  // default-src 'self'，blob: 不在其中 → 每次退化都报一条违例。
  // 放到这里而不是只加在 dev：run.py 固定跑 `npm run dev`，@vite/client 是常驻的，
  // 只放宽 dev 等于没修。blob: 只能由同源代码创建，风险可控。
  // **'self' 不能省**：一旦显式声明 worker-src，就只有这里列得才允许 —— 只写 blob: 会
  // 把 pixi 从同 origin URL 创建的 Worker 一起挡掉（产物里的 webworkerAll chunk）。
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  'report-uri /api/csp-report',
].join('; ');

// dev 与 preview 都要带：两者都由 Vite 提供文档，只加 dev 会让「构建后预览」这条路径裸奔。
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy-Report-Only': cspReportOnly,
};

export default defineConfig({
  root: '.',
  server: {
    port: 3004,
    strictPort: true,
    open: false,
    headers: securityHeaders,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      }
    }
  },
  preview: {
    port: 3004,
    strictPort: true,
    headers: securityHeaders,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      }
    }
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    rollupOptions: {
      input: {
        home: resolve(import.meta.dirname, 'index.html'),
        canvas: resolve(import.meta.dirname, 'canvas.html'),
      },
    },
  }
});
