// 后端错误响应契约：同时返回 error 与 detail（两者同值），前端按此顺序取第一个可读信息。
// 单一来源常量——新增/调整错误键只改这里，避免多处硬编码漂移。
export const ERROR_MESSAGE_KEYS = ['detail', 'error', 'message', 'msg'];

// Windows-1252 在 0x80–0x9F 区间映射到引号/连字符/省略号等符号（latin1 该区间是控制字符）。
// 中文 UTF-8 字节的第二、三字节常落在此区间，故还原字节时必须按 cp1252 反查——
// 直接 `charCodeAt(0) & 0xff` 会把这些符号截断成错误的控制字节，解码必然失败。
const CP1252_BYTE_BY_CODE = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85],
  [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a],
  [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92],
  [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c],
  [0x017e, 0x9e], [0x0178, 0x9f],
]);

// 把「被误读为单字节字符」的文本还原成原始字节序列；出现无法映射的字符时返回 null。
function mojibakeBytes(text) {
  const bytes = [];
  for (const char of text) {
    const code = char.codePointAt(0);
    const byte = CP1252_BYTE_BY_CODE.get(code) ?? (code <= 0xff ? code : null);
    if (byte === null) return null;
    bytes.push(byte);
  }
  return Uint8Array.from(bytes);
}

// 修复「UTF-8 被按单字节编码误读」产生的乱码（如 '中文' → 'ä¸æ–‡'）。
// 判定不依赖特定触发字符集：改为「整串可映射为字节 + 严格解码成功 + 结果含中日韩字符」
// 三重校验。原先用 /[ÃÂÐÏÍÎÓÇÊ]/ 作前置 guard 是失效的——真实乱码由 0xE4–0xE9 起始的
// 字节组成，与那个字符集完全不相交，导致修复逻辑从未执行。
export function repairMojibake(value) {
  const text = String(value || '').trim();
  if (!text || typeof TextDecoder === 'undefined') return text;
  // 纯 ASCII 不含乱码，早退
  if (!/[\u0080-\uffff]/.test(text)) return text;
  const bytes = mojibakeBytes(text);
  if (!bytes) return text;
  try {
    const repaired = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    // 仅当解出的结果确实含中日韩字符时才采信，避免把普通文本误判为乱码
    return /[\u3400-\u9fff]/.test(repaired) ? repaired : text;
  } catch {
    return text;
  }
}

export function apiErrorMessage(payload, fallback = '请求失败') {
  if (!payload) return fallback;
  if (typeof payload === 'string') return repairMojibake(payload) || fallback;
  if (Array.isArray(payload)) {
    const messages = payload.map((item) => apiErrorMessage(item, '')).filter(Boolean);
    return messages.find((message) => /[\u3400-\u9fff]/.test(message)) || messages.join('；') || fallback;
  }
  if (typeof payload === 'object') {
    const messages = ERROR_MESSAGE_KEYS
      .map((key) => apiErrorMessage(payload[key], ''))
      .filter(Boolean);
    return messages.find((message) => /[\u3400-\u9fff]/.test(message)) || messages[0] || (() => {
      try {
        return JSON.stringify(payload) || fallback;
      } catch {
        return fallback;
      }
    })();
  }
  return fallback;
}

export async function responseErrorMessage(response, fallback = '请求失败') {
  try {
    return apiErrorMessage(await response.clone().json(), fallback);
  } catch {
    try {
      return apiErrorMessage(await response.text(), fallback);
    } catch {
      return fallback;
    }
  }
}

// 后端错误响应同时带 error 与 detail，这里按下游可读顺序取第一个中文可读信息
export function localizeGenerationError(message) {
  const original = String(message || '上游生图接口错误，请重试').trim();
  const normalized = original.toLowerCase();
  const mappings = [
    [/insufficient (?:balance|quota)|quota exceeded|billing hard limit|credit balance/, '余额或额度不足'],
    [/rate limit|too many requests/, '请求过于频繁，请稍后重试'],
    [/model[_ ]?not[_ ]?found|model does not exist|no access to model/, '模型不存在或无权访问'],
    [/unauthorized|invalid api key|incorrect api key|authentication failed/, 'API Key 无效或已过期'],
    [/content policy|safety policy|moderation|sensitive content/, '内容未通过安全审核'],
    [/invalid image size|unsupported (?:image )?size|size not supported|invalid dimensions/, '图片尺寸不受支持'],
    [/timed? out|timeout/, '请求超时，请稍后重试'],
  ];
  const localized = mappings.find(([pattern]) => pattern.test(normalized))?.[1];
  return localized && !original.includes(localized) ? `${localized}\n原始信息：${original}` : original;
}

// 全局错误处理器
class ErrorHandler {
  constructor() {
    this.container = null;
    this.hideTimer = null;
  }

  init() {
    this.createUI();
    this.bindGlobalHandlers();
  }

  createUI() {
    this.container = document.createElement('div');
    this.container.className = 'error-toast-container';
    this.container.setAttribute('role', 'alert');
    this.container.setAttribute('aria-live', 'assertive');
    document.body.appendChild(this.container);
  }

  bindGlobalHandlers() {
    window.addEventListener('error', (event) => {
      console.error('全局错误:', event.error);
      this.show('页面运行出错，请刷新重试');
      event.preventDefault();
    });

    window.addEventListener('unhandledrejection', (event) => {
      console.error('未处理的 Promise 拒绝:', event.reason);
      // 非 API 错误只显示通用文案，避免暴露技术栈细节
      this.show('操作失败，请重试');
      event.preventDefault();
    });
  }

  extractErrorMessage(error) {
    if (!error) return '未知错误';
    if (typeof error === 'string') return error;
    if (error.message) return error.message;
    if (error.detail) return error.detail;
    if (error.error) return error.error;
    return '操作失败';
  }

  show(message, duration = 5000) {
    // [M8/L13] 此前是裸 `return`：容器未创建时**静默丢弃**提示，调用方无从判断
    // 「提示已展示」还是「被丢掉了」—— 这会让所有「补用户可见反馈」的改动在极端情况下
    // 又退化成静默失败。改成显式告警，调用方也能靠 `this.container` 自行判断。
    if (!this.container) {
      console.warn('错误提示未能展示（容器未初始化，init() 可能尚未执行或已失败）：', message);
      return;
    }

    // 取消旧定时器，避免新 toast 被提前清空
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    
    // 移除旧 toast，不清空 container
    const oldToast = this.container.querySelector('.error-toast.show');
    if (oldToast) {
      oldToast.classList.remove('show');
      setTimeout(() => {
        if (oldToast.parentNode === this.container) {
          this.container.removeChild(oldToast);
        }
      }, 300);
    }
    
    const toast = document.createElement('div');
    toast.className = 'error-toast';
    const messageElement = document.createElement('span');
    messageElement.className = 'error-toast-message';
    messageElement.textContent = message;
    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'error-toast-close';
    closeButton.setAttribute('aria-label', '关闭提示');
    closeButton.textContent = '×';
    closeButton.addEventListener('click', () => this.hide());
    toast.append(messageElement, closeButton);
    this.container.appendChild(toast);

    requestAnimationFrame(() => {
      toast.classList.add('show');
    });

    this.hideTimer = setTimeout(() => this.hide(), duration);
  }

  hide() {
    if (!this.container) return;
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    const toast = this.container.querySelector('.error-toast.show');
    if (toast) {
      toast.classList.remove('show');
      setTimeout(() => {
        if (toast.parentNode === this.container) {
          this.container.removeChild(toast);
        }
      }, 300);
    }
  }

  // 网络请求错误处理
  async handleFetchError(response, context = '操作') {
    let message = `${context}失败`;
    
    try {
      const data = await response.json();
      const contractMessage = ERROR_MESSAGE_KEYS
        .map((key) => (data && data[key]))
        .find((value) => typeof value === 'string' && value);
      message = contractMessage || message;
      
      // 技术细节输出到控制台
      if (data.code || data.details) {
        console.error(`${context}错误详情:`, {
          code: data.code,
          details: data.details,
          status: response.status
        });
      }
    } catch {
      message = `${context}失败 (HTTP ${response.status})`;
    }

    this.show(message);
    console.error(`${context}失败:`, response.status, response.statusText);
  }

  // 包装 fetch，自动处理错误
  async fetch(url, options = {}, context = '请求') {
    try {
      const response = await fetch(url, options);
      
      if (!response.ok) {
        await this.handleFetchError(response, context);
        throw new Error(`HTTP ${response.status}`);
      }
      
      return response;
    } catch (error) {
      if (error.name === 'AbortError') {
        throw error;
      }
      
      const isHttpStatusError = /^HTTP \d+$/.test(error.message);
      if (!navigator.onLine) {
        this.show('网络连接已断开');
      } else if (!isHttpStatusError) {
        this.show(`${context}失败: ${error.message}`);
      }
      
      console.error(`${context}异常:`, error);
      throw error;
    }
  }
}

// 单例
const errorHandler = new ErrorHandler();

export { ErrorHandler, errorHandler };
