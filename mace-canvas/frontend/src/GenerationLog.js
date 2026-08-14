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
  const totalSeconds = Math.max(0, Math.round(Number(milliseconds) || 0) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return minutes ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
}

function formatDate(value) {
  return new Date(value || Date.now()).toLocaleString('zh-CN', { hour12: false });
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  return copied;
}

export class GenerationLog {
  constructor({ logs, icons, imageLightbox, onImageAction, onDeleteImage, onDeleteLog }) {
    this.logs = logs;
    this.icons = icons;
    this.imageLightbox = imageLightbox;
    this.onImageAction = onImageAction;
    this.onDeleteImage = onDeleteImage;
    this.onDeleteLog = onDeleteLog;
    this.returnFocus = null;
    this.confirmation = null;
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
          <div class="gl-heading">
            <h2 id="gl-title">生成日志</h2>
            <span>${this.logs.length} 条记录</span>
          </div>
          <button class="gl-icon-button gl-close" type="button" data-action="close" aria-label="关闭">${this.icon('template-close')}</button>
        </header>
        <div class="gl-grid">${this.logs.length ? this.logs.map((log) => this.renderCard(log)).join('') : '<div class="gl-empty">暂无生成记录</div>'}</div>
      </section>
      ${this.renderDeleteConfirmation()}
    `;
  }

  getConfirmationAnchor(trigger, width = 280, estimatedHeight = 170) {
    const rect = trigger.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(window.innerWidth - width - margin, Math.max(margin, rect.right - width));
    const placement = rect.bottom + margin + estimatedHeight > window.innerHeight && rect.top > estimatedHeight ? 'above' : 'below';
    return { left, top: placement === 'above' ? rect.top - margin : rect.bottom + margin, placement };
  }

  renderDeleteConfirmation() {
    const confirmation = this.confirmation;
    if (!confirmation) return '';
    const placementClass = confirmation.anchor.placement === 'above' ? ' is-above' : '';
    return `<section class="prompt-delete-popover${placementClass}" style="left:${confirmation.anchor.left}px;top:${confirmation.anchor.top}px" role="alertdialog" aria-labelledby="generation-delete-title">
      <h3 id="generation-delete-title">彻底删除生成记录</h3>
      <p>将同时删除日志、本地图片和画布引用，删除后无法恢复。</p>
      <div class="prompt-confirm-actions">
        <button class="prompt-danger-button" type="button" data-action="confirm-delete-log">彻底删除</button>
        <button class="prompt-secondary-button" type="button" data-action="cancel-delete-confirmation">取消</button>
      </div>
    </section>`;
  }

  renderCard(log) {
    const output = log.outputs?.[0];
    const failed = log.status === 'failed';
    const media = output
      ? `<button class="gl-media" type="button" data-action="open-image" data-log-id="${escapeHtml(log.id)}" data-output-id="${escapeHtml(output.id)}"><img src="${escapeHtml(output.url)}" alt="生成结果">${log.outputs.length > 1 ? `<span class="gl-count">${log.outputs.length} 张</span>` : ''}</button>`
      : `<div class="gl-media gl-placeholder ${failed ? 'is-failed' : ''}"${failed ? ` data-action="copy-log-error" data-error="${escapeHtml(log.error || '')}" title="点击复制失败原因"` : ''}>${failed ? '' : this.icon('template-image')}<span class="gl-placeholder-text">${escapeHtml(log.error || '暂无结果')}</span>${failed ? '<span class="gl-copy-feedback" aria-live="polite"></span>' : ''}</div>`;
    return `
      <article class="gl-card ${failed ? 'is-failed' : ''}">
        ${media}
        <div class="gl-card-body">
          <div class="gl-meta">
            <div class="gl-tags">
              <span class="gl-chip gl-status ${failed ? 'is-failed' : 'is-success'}">${failed ? '失败' : '成功'}</span>
              ${log.platform ? `<span class="gl-chip">${escapeHtml(log.platform)}</span>` : ''}
              ${log.model ? `<span class="gl-chip">${escapeHtml(log.model)}</span>` : ''}
              ${log.runMs ? `<span class="gl-chip">${formatDuration(log.runMs)}</span>` : ''}
            </div>
            <button class="gl-delete" type="button" data-action="delete-log" data-log-id="${escapeHtml(log.id)}" aria-label="彻底删除" title="彻底删除">${this.icon('template-delete')}</button>
          </div>
          <div class="gl-footer">
            <div class="gl-subline"><time>${formatDate(log.createdAt)}</time><span>输出 ${log.outputs.length}</span></div>
            <p class="gl-error" title="${escapeHtml(log.error || '')}"${log.error ? '' : ' hidden'}>${escapeHtml(log.error || '')}</p>
            <p class="gl-prompt" title="${escapeHtml(log.prompt || '无提示词')}">${escapeHtml(log.prompt || '无提示词')}</p>
          </div>
        </div>
      </article>
    `;
  }

  async handleClick(event) {
    const target = event.target.closest('[data-action]');
    const insideConfirmation = event.target.closest('.prompt-delete-popover');
    if (this.confirmation && !insideConfirmation && target?.dataset.action !== 'delete-log') {
      this.confirmation = null;
      this.render();
      if (!target) return;
    }
    if (!target) return;
    const action = target.dataset.action;
    if (action === 'close') return this.close();
    if (action === 'copy-log-error') {
      const text = target.dataset.error || '';
      if (!text || !(await copyText(text))) return;
      const feedback = target.querySelector('.gl-copy-feedback');
      if (!feedback) return;
      feedback.textContent = '已复制';
      target.classList.add('is-copied');
      clearTimeout(target.copyFeedbackTimer);
      target.copyFeedbackTimer = setTimeout(() => {
        feedback.textContent = '';
        target.classList.remove('is-copied');
      }, 1200);
      return;
    }
    if (action === 'cancel-delete-confirmation') {
      this.confirmation = null;
      this.render();
      return;
    }
    if (action === 'confirm-delete-log') {
      const confirmedLog = this.confirmation?.log;
      if (!confirmedLog) return;
      const completed = await this.onDeleteLog?.(confirmedLog);
      if (completed === false) return;
      if (!this.onDeleteLog) this.logs.splice(this.logs.indexOf(confirmedLog), 1);
      this.confirmation = null;
      this.render();
      return;
    }
    const log = this.logs.find((item) => item.id === target.dataset.logId);
    if (!log) return;
    if (action === 'delete-log') {
      this.confirmation = { log, anchor: this.getConfirmationAnchor(target) };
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
      const completed = await this.onDeleteImage?.(context.image);
      if (completed === false) return false;
      if (!this.onDeleteImage) {
        log.outputs = log.outputs.filter((output) => String(output.id) !== String(context.image.logOutputId));
        if (!log.outputs.length) this.logs.splice(this.logs.indexOf(log), 1);
      }
      this.render();
      this.close();
      return true;
    }
    const completed = await this.onImageAction(action, context);
    if (completed !== false) this.close();
    return completed;
  }
}
