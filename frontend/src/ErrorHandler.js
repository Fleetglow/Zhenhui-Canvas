// 后端错误响应契约：同时返回 error 与 detail（两者同值），前端按此顺序取第一个可读信息。
// 单一来源常量——新增/调整错误键只改这里，避免多处硬编码漂移。
// 契约校验：frontend/scripts/check-error-contract.mjs
export const ERROR_MESSAGE_KEYS = ['detail', 'error', 'message', 'msg'];

export function repairMojibake(value) {
  const text = String(value || '').trim();
  if (!/[ÃÂÐÏÍÎÓÇÊ]/.test(text) || typeof TextDecoder === 'undefined') return text;
  try {
    const bytes = Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);
    const repaired = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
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
    if (!this.container) return;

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
    toast.textContent = message;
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
