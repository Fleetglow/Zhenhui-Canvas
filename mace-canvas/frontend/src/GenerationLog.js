function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clone(value) {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.round(Number(milliseconds) || 0) / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
}

function formatDate(value) {
  return new Date(value || Date.now()).toLocaleString('zh-CN', { hour12: false });
}

export class GenerationLog {
  constructor({ logs, icons, imageLightbox, onImageAction }) {
    this.logs = logs;
    this.icons = icons;
    this.imageLightbox = imageLightbox;
    this.onImageAction = onImageAction;
    this.returnFocus = null;
    this.sequence = 0;
    this.root = document.createElement('div');
    this.root.className = 'gl-root';
    document.body.appendChild(this.root);
    this.root.addEventListener('click', (event) => this.handleClick(event));
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.root.classList.contains('is-open')) this.close();
    });
  }

  icon(name) {
    const svg = this.icons[name]?.replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"');
    return svg ? `<span class="gl-icon" aria-hidden="true">${svg}</span>` : '';
  }

  add(record) {
    const entry = clone({
      id: `generation-log-${Date.now()}-${this.sequence++}`,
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
    });
    entry.outputs = (entry.outputs || []).filter((output) => output?.url);
    this.logs.unshift(entry);
    if (this.root.classList.contains('is-open')) this.render();
    return entry;
  }

  open(trigger = null) {
    this.returnFocus = trigger;
    this.render();
    this.root.classList.add('is-open');
    requestAnimationFrame(() => this.root.querySelector('.gl-close')?.focus());
  }

  close() {
    if (!this.root.classList.contains('is-open')) return;
    this.root.classList.remove('is-open');
    this.returnFocus?.focus?.();
    this.returnFocus = null;
  }

  render() {
    this.root.innerHTML = `
      <div class="gl-backdrop" data-action="close"></div>
      <section class="gl-dialog" role="dialog" aria-modal="true" aria-labelledby="gl-title">
        <header class="gl-header">
          <div>
            <h2 id="gl-title">生成日志</h2>
            <span>${this.logs.length} 条记录</span>
          </div>
          <button class="gl-icon-button gl-close" type="button" data-action="close" aria-label="关闭">${this.icon('template-close')}</button>
        </header>
        <div class="gl-grid">${this.logs.length ? this.logs.map((log) => this.renderCard(log)).join('') : '<div class="gl-empty">暂无生成记录</div>'}</div>
      </section>
    `;
  }

  renderCard(log) {
    const output = log.outputs?.[0];
    const media = output
      ? `<button class="gl-media" type="button" data-action="open-image" data-log-id="${escapeHtml(log.id)}" data-output-id="${escapeHtml(output.id)}"><img src="${escapeHtml(output.url)}" alt="生成结果">${log.outputs.length > 1 ? `<span class="gl-count">${log.outputs.length} 张</span>` : ''}</button>`
      : `<div class="gl-media gl-placeholder ${log.status === 'failed' ? 'is-failed' : ''}">${this.icon(log.status === 'failed' ? 'template-cancel' : 'template-image')}<span>${escapeHtml(log.error || '暂无结果')}</span></div>`;
    return `
      <article class="gl-card ${log.status === 'failed' ? 'is-failed' : ''}">
        ${media}
        <div class="gl-card-body">
          <div class="gl-meta">
            <div class="gl-tags">
              <span class="gl-status ${log.status === 'failed' ? 'is-failed' : 'is-success'}">${log.status === 'failed' ? '失败' : '成功'}</span>
              ${log.platform ? `<span>${escapeHtml(log.platform)}</span>` : ''}
              ${log.model ? `<span>${escapeHtml(log.model)}</span>` : ''}
              ${log.runMs ? `<span>${formatDuration(log.runMs)}</span>` : ''}
            </div>
            <button class="gl-delete" type="button" data-action="delete-log" data-log-id="${escapeHtml(log.id)}" aria-label="删除记录" title="删除记录">${this.icon('template-delete')}</button>
          </div>
          <time>${formatDate(log.createdAt)}</time>
          ${log.error ? `<p class="gl-error" title="${escapeHtml(log.error)}">${escapeHtml(log.error)}</p>` : ''}
          <p class="gl-prompt" title="${escapeHtml(log.prompt || '无提示词')}">${escapeHtml(log.prompt || '无提示词')}</p>
        </div>
      </article>
    `;
  }

  handleClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    if (action === 'close') return this.close();
    const log = this.logs.find((item) => item.id === target.dataset.logId);
    if (!log) return;
    if (action === 'delete-log') {
      if (!window.confirm('确定要删除这条生成记录吗？')) return;
      this.logs.splice(this.logs.indexOf(log), 1);
      this.render();
      return;
    }
    if (action === 'open-image') this.openImage(target.dataset.outputId, target);
  }

  openImage(outputId, trigger) {
    const images = this.logs.flatMap((item) => {
      const meta = {
        createdAt: item.createdAt,
        status: item.status,
        platform: item.platform,
        nodeType: item.nodeType,
        model: item.model,
        request: item.request,
        prompt: item.prompt,
        refs: item.refs,
        runMs: item.runMs,
        run: item.run,
      };
      return item.outputs.map((output) => ({
        ...output,
        logId: item.id,
        logOutputId: output.id,
        meta,
      }));
    });
    this.imageLightbox.open({
      nodeId: null,
      imageId: outputId,
      images,
      compare: false,
      trigger,
    });
  }

  async handleImageAction(action, context) {
    const log = this.logs.find((item) => item.id === context.image?.logId);
    if (!log) return false;
    if (action === 'delete') {
      log.outputs = log.outputs.filter((output) => String(output.id) !== String(context.image.logOutputId));
      if (!log.outputs.length) this.logs.splice(this.logs.indexOf(log), 1);
      this.render();
      return true;
    }
    const completed = await this.onImageAction(action, context);
    if (completed !== false) this.close();
    return completed;
  }
}
