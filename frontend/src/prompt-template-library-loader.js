import { isVisibleImageTrigger } from './utils.js';

export function createPromptTemplateLibraryLoader({ onLoadError, ...options }) {
  let library;
  let pending;

  async function readTemplates(signal) {
    // 等待本窗口的保存。失败时保留内存中的修改，避免被服务器旧版本覆盖。
    if (library && (await library.persistQueue) === false) return;
    const response = await fetch('/api/prompt-templates', { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  return {
    get isOpen() { return !!library?.root.classList.contains('is-open'); },
    async open({ target, trigger, isCurrent }) {
      if (pending || this.isOpen || !isVisibleImageTrigger(trigger)) return;
      const controller = new AbortController();
      const { signal } = controller;
      pending = controller;
      trigger.setAttribute('aria-busy', 'true');
      try {
        const [{ PromptTemplateLibrary }, payload] = await Promise.all([
          import('./PromptTemplateLibrary.js'),
          readTemplates(signal),
        ]);
        if (signal.aborted || !isVisibleImageTrigger(trigger) || (isCurrent && !isCurrent())) return;
        library ||= new PromptTemplateLibrary(options);
        if (payload !== undefined) library.restoreState(payload);
        library.open({ target, trigger });
      } catch (error) {
        if (signal.aborted || (isCurrent && !isCurrent())) return;
        controller.abort();
        console.error('提示词模板库加载失败', error);
        onLoadError?.('提示词模板库加载失败，请稍后重试');
      } finally {
        pending = null;
        trigger.removeAttribute('aria-busy');
      }
    },
    close(options) {
      pending?.abort();
      if (this.isOpen) library.close(options);
    },
  };
}
