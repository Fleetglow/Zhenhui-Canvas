// 旧记录使用 images，新版记录可能同时带有默认的空 outputs。
export function generationLogOutputField(log) {
  return Array.isArray(log.outputs) && (log.outputs.length || !Array.isArray(log.images)) ? 'outputs' : 'images';
}

export function appendGenerationLog(logs, record, sequence) {
  const data = {
    id: `generation-log-${Date.now()}-${sequence}`,
    createdAt: Date.now(),
    status: record.error ? 'failed' : 'success',
    platform: '',
    nodeType: '',
    model: '',
    request: {},
    prompt: '',
    refs: [],
    runMs: 0,
    error: '',
    outputs: [],
    run: null,
    ...record,
  };
  const entry = typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data));
  entry.outputs = (entry.outputs || []).filter((output) => output?.url);
  logs.unshift(entry);
  return entry;
}

export function createGenerationLogLoader({ ensureLogs, onLoadError, onDeleteImage, onImageAction, ...options }) {
  let panel;
  let loading = false;
  let sequence = 0;

  function render() {
    if (panel?.root.classList.contains('is-open')) panel.render();
  }

  return {
    add(record) {
      const entry = appendGenerationLog(options.logs, record, sequence++);
      render();
      return entry;
    },
    async open(trigger) {
      if (loading || panel?.root.classList.contains('is-open')) return;
      if (panel) return panel.open(trigger);
      loading = true;
      trigger?.setAttribute('aria-busy', 'true');
      try {
        const [{ GenerationLog }] = await Promise.all([import('./GenerationLog.js'), ensureLogs?.()]);
        if (trigger && (!trigger.isConnected || trigger.closest('[inert]'))) return;
        panel = new GenerationLog(options);
        panel.open(trigger);
      } catch (error) {
        console.error('生成日志加载失败', error);
        onLoadError?.('生成日志加载失败，请稍后重试');
      } finally {
        loading = false;
        trigger?.removeAttribute('aria-busy');
      }
    },
    render,
    async handleImageAction(action, context) {
      try {
        await ensureLogs?.();
      } catch (error) {
        console.error('生成日志加载失败', error);
        onLoadError?.('生成日志加载失败，请稍后重试');
        return false;
      }
      if (!options.logs.some((item) => item.id === context.image?.logId)) return false;
      const completed = action === 'delete'
        ? await onDeleteImage(context.image)
        : await onImageAction(action, context);
      if (completed !== false) panel?.close();
      return action === 'delete' ? completed !== false : completed;
    },
  };
}
