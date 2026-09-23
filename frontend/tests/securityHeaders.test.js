// [H-01] §2.1 安全响应头回归测试。
//
// 断言对象是 **vite.config.js 实际导出的配置对象**（不是对源码文本做正则），
// 因此文件布局 / 缩进 / 引号变了也不会误报，改配置内容才会红。
//
// 局限（如实记录，不粉饰）：本测试证明「配置里挂了这 4 个头」，**不能**证明
// 「浏览器真的收到了这 4 个头」—— 那需要真机起 Vite 再 `curl -I`（见交付报告中的
// 运行时验证一节）。所以它是「比正则强、比 curl 弱」的中档门禁。
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../vite.config.js';

const HERE = dirname(fileURLToPath(import.meta.url));

// 三个「文档级」安全头必须有固定值（CSP 单独断言，见下）
const REQUIRED_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};
const CSP_HEADER = 'Content-Security-Policy-Report-Only';

describe('[H-01] 文档级安全响应头（vite.config.js 实际导出对象）', () => {
  it('server 与 preview 都挂了这 4 个头', () => {
    for (const section of ['server', 'preview']) {
      expect(config[section], `${section} 配置段必须存在`).toBeTruthy();
      expect(config[section].headers, `${section}.headers 必须存在`).toBeTruthy();
      for (const [name, value] of Object.entries(REQUIRED_HEADERS)) {
        expect(config[section].headers[name], `${section} 缺少 ${name}`).toBe(value);
      }
      expect(config[section].headers[CSP_HEADER], `${section} 缺少 ${CSP_HEADER}`).toBeTruthy();
    }
  });

  it('server 与 preview 复用同一份 headers（避免以后只改一处）', () => {
    expect(config.preview.headers).toBe(config.server.headers);
  });

  it('CSP 必须是 report-only，且含 frame-ancestors / report-uri', () => {
    const csp = config.server.headers[CSP_HEADER];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('report-uri /api/csp-report');
    // 本轮明确不做 enforce（清单 §0.1：先让头到达文档，再谈收窄）
    expect(config.server.headers['Content-Security-Policy']).toBeUndefined();
  });

  it('CSP 指令与后端 SecurityHeadersMiddleware 逐字一致（防两端漂移）', () => {
    // 后端那份 CSP 写在 Python 里，没有可 import 的 JS 对象，只能做包含性断言。
    // 这里逐条比对指令，任一端单独改动都会被这条抓住。
    const csp = config.server.headers[CSP_HEADER];
    // CSP 定义在 middleware/security.py，不在 main.py —— 指错文件会让这条断言一直在报错，
    // 看起来像「后端漏了指令」，实际是比对对象本身就不对。
    const backendSource = readFileSync(resolve(HERE, '../../backend/middleware/security.py'), 'utf8');
    for (const directive of csp.split('; ')) {
      expect(backendSource, `后端 CSP 缺少指令：${directive}`).toContain(directive);
    }
  });
});
