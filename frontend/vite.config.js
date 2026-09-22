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
// ⚠️ 噪音源不止 HMR，且有一条是**永久**的（安全卫士复核核实，纠正了此前"噪音来自 HMR"的误判）：
//   `canvas.html:7` / `index.html:7` 各有一条内联主题引导脚本（读 localStorage 设
//   `data-theme`，用于避免主题闪烁），**构建产物 `dist/*.html:7` 里同样是内联的**。
//   在 `script-src` 不含 'unsafe-inline' 的前提下，它会在**每一次页面加载**都产生一条
//   违例上报（dev / preview / build 都有），与 Vite HMR 的临时噪音叠加在一起。
//
// ⚠️ 因此「收尾计划」的**第一步必须是**：把这条内联主题脚本外置为文件，或给它补
//   sha256 hash（`'sha256-…'` 加进 script-src）—— 否则永远拿不到「干净基线」，
//   也永远切不到 enforce（硬切会打断主题引导、造成主题闪烁）。
//   之后才是：累计一段 /api/csp-report 日志 → 'report-sample' 换成实际白名单 →
//   去掉 `-Report-Only` 转 enforce。
//   **顺序不能反**：先让头真正到达文档，再消除永久违例，最后才谈 enforce。
const cspReportOnly = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'report-sample'",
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
