import { zip } from 'fflate';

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
    this.batchMode = false;
    this.selectedLogIds = new Set();
    this.returnFocus = null;
    this.confirmation = null;
    this.sequence = 0;
    this.dragSelection = null;
    this.ignoreCardClick = false;
    this.renderLimit = 100;
    this.root = document.createElement('div');
    this.root.className = 'gl-root';
    document.body.appendChild(this.root);
    this.root.addEventListener('click', (event) => this.handleClick(event));
    this.root.addEventListener('pointerdown', (event) => this.handleSelectionPointerDown(event));
    this.root.addEventListener('pointermove', (event) => this.handleSelectionPointerMove(event));
    this.root.addEventListener('pointerup', (event) => this.handleSelectionPointerUp(event));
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
    this.batchMode = false;
    this.selectedLogIds.clear();
    this.root.classList.remove('is-open');
    this.returnFocus?.focus?.();
    this.returnFocus = null;
  }

  toggleBatchMode() {
    this.batchMode = !this.batchMode;
    this.selectedLogIds.clear();
    this.render();
  }

  toggleLogSelection(logId) {
    if (this.selectedLogIds.has(logId)) this.selectedLogIds.delete(logId);
    else this.selectedLogIds.add(logId);
    this.render();
  }

  async deleteLogs(logs) {
    if (!logs.length) return;
    for (const log of logs) {
      const completed = await this.onDeleteLog?.(log);
      if (completed === false) continue;
      if (!this.onDeleteLog) {
        const index = this.logs.indexOf(log);
        if (index >= 0) this.logs.splice(index, 1);
      }
    }
    this.selectedLogIds.clear();
    this.render();
  }

  toggleSelectAllLogs(selected) {
    this.selectedLogIds = selected ? new Set(this.logs.map((log) => log.id)) : new Set();
    this.render();
  }

  async downloadSelectedLogs() {
    const outputs = this.logs
      .filter((log) => this.selectedLogIds.has(log.id))
      .flatMap((log) => log.outputs || []);
    if (!outputs.length) return window.alert('选中的记录没有可下载图片');
    try {
      const files = {};
      await Promise.all(outputs.map(async (output, index) => {
        const response = await fetch(output.url);
        if (!response.ok) throw new Error(`下载图片失败：${response.status}`);
        const blob = await response.blob();
        const extension = blob.type.split('/')[1]?.split(';')[0]?.replace('jpeg', 'jpg') || 'png';
        files[`generation-${index + 1}.${extension}`] = new Uint8Array(await blob.arrayBuffer());
      }));
      const archive = await new Promise((resolve, reject) => zip(files, { level: 0 }, (error, data) => error ? reject(error) : resolve(data)));
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([archive], { type: 'application/zip' }));
      link.download = `generation-${Date.now()}.zip`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (error) {
      console.error('批量下载失败', error);
      window.alert(error.message || '批量下载失败');
    }
  }

  getSelectionCards() {
    return [...this.root.querySelectorAll('.gl-card')];
  }

  handleSelectionPointerDown(event) {
    if (!this.batchMode || event.button !== 0) return;
    if (event.target.closest('.gl-delete, .gl-select, .gl-batch-actions, .gl-header-actions')) return;
    const grid = event.target.closest('.gl-grid');
    const card = event.target.closest('.gl-card');
    if (!grid || !card) return;
    this.root.setPointerCapture?.(event.pointerId);
    this.dragSelection = {
      grid,
      startX: event.clientX,
      startY: event.clientY,
      additive: event.shiftKey,
      cardId: card.dataset.logId,
      base: new Set(this.selectedLogIds),
      dragging: false,
    };
  }

  handleSelectionPointerMove(event) {
    const selection = this.dragSelection;
    if (!selection) return;
    const distance = Math.hypot(event.clientX - selection.startX, event.clientY - selection.startY);
    if (!selection.dragging && distance < 4) return;
    selection.dragging = true;
    event.preventDefault();
    let rect = selection.grid.querySelector('.gl-select-rect');
    if (!rect) {
      rect = document.createElement('div');
      rect.className = 'gl-select-rect';
      selection.grid.appendChild(rect);
    }
    const gridRect = selection.grid.getBoundingClientRect();
    const left = Math.min(selection.startX, event.clientX) - gridRect.left + selection.grid.scrollLeft;
    const top = Math.min(selection.startY, event.clientY) - gridRect.top + selection.grid.scrollTop;
    rect.style.left = `${left}px`;
    rect.style.top = `${top}px`;
    rect.style.width = `${Math.abs(event.clientX - selection.startX)}px`;
    rect.style.height = `${Math.abs(event.clientY - selection.startY)}px`;
  }

  handleSelectionPointerUp(event) {
    const selection = this.dragSelection;
    if (!selection) return;
    this.root.releasePointerCapture?.(event.pointerId);
    this.dragSelection = null;
    const rect = selection.grid.querySelector('.gl-select-rect');
    if (!selection.dragging) {
      rect?.remove();
      this.ignoreCardClick = true;
      this.toggleLogSelection(selection.cardId);
      return;
    }
    const selectRect = {
      left: Math.min(selection.startX, event.clientX),
      right: Math.max(selection.startX, event.clientX),
      top: Math.min(selection.startY, event.clientY),
      bottom: Math.max(selection.startY, event.clientY),
    };
    const hitIds = new Set(this.getSelectionCards().filter((card) => {
      const cardRect = card.getBoundingClientRect();
      return cardRect.right > selectRect.left && cardRect.left < selectRect.right
        && cardRect.bottom > selectRect.top && cardRect.top < selectRect.bottom;
    }).map((card) => card.dataset.logId).filter(Boolean));
    this.ignoreCardClick = true;
    this.selectedLogIds = selection.additive
      ? new Set([...selection.base, ...hitIds])
      : new Set([...selection.base].filter((id) => !hitIds.has(id)).concat([...hitIds].filter((id) => !selection.base.has(id))));
    rect?.remove();
    this.render();
  }

  requestLogDeletion(logs, trigger) {
    if (!logs.length) return;
    this.confirmation = { logs, anchor: this.getConfirmationAnchor(trigger) };
    this.render();
  }

  deleteSelectedLogs(trigger) {
    this.requestLogDeletion(this.logs.filter((log) => this.selectedLogIds.has(log.id)), trigger);
  }

  deleteFailedLogs(trigger) {
    this.requestLogDeletion(this.logs.filter((log) => log.status === 'failed'), trigger);
  }

  renderBatchActions() {
    if (!this.batchMode) return '';
    const selected = this.selectedLogIds.size;
    const allSelected = this.logs.length > 0 && selected === this.logs.length;
    return `<div class="gl-batch-actions">
      <label class="gl-select-all"><input type="checkbox" data-action="toggle-select-all" ${allSelected ? 'checked' : ''}><span>全选</span></label>
      <span>已选 ${selected} 条</span>
      <button class="gl-danger-button" type="button" data-action="delete-selected-logs" ${selected ? '' : 'disabled'}>${this.icon('template-delete')}<span>删除选中</span></button>
      <button class="gl-text-button gl-batch-download-button" type="button" data-action="download-selected-logs" ${selected ? '' : 'disabled'}>${this.icon('preview-download')}<span>下载选中</span></button>
    </div>`;
  }
  render() {
    const previousGrid = this.root.querySelector('.gl-grid');
    const scrollTop = previousGrid?.scrollTop || 0;
    const scrollLeft = previousGrid?.scrollLeft || 0;
    this.root.innerHTML = `
      <div class="gl-backdrop" data-action="close"></div>
      <section class="gl-dialog" role="dialog" aria-modal="true" aria-labelledby="gl-title">
        <header class="gl-header">
          <div class="gl-header-left">
            <div class="gl-heading">
              <h2 id="gl-title">生成日志</h2>
              <span>${this.logs.length} 条记录</span>
            </div>
            <div class="gl-header-actions">
              <button class="gl-text-button gl-batch-toggle" type="button" data-action="toggle-batch">${this.batchMode ? '完成' : '批量'}</button>
              <button class="gl-text-button gl-danger-button" type="button" data-action="delete-failed-logs">删除失败记录</button>
            </div>
          </div>
          <button class="gl-icon-button gl-close" type="button" data-action="close" aria-label="关闭">${this.icon('template-close')}</button>
        </header>
        ${this.renderBatchActions()}
        <div class="gl-grid">${this.logs.length ? `${this.logs.slice(0, this.renderLimit).map((log) => this.renderCard(log)).join('')}<div class="gl-load-more"${this.renderLimit < this.logs.length ? '' : ' hidden'}></div>` : '<div class="gl-empty">暂无生成记录</div>'}</div>
      </section>
      ${this.renderDeleteConfirmation()}
    `;
    const grid = this.root.querySelector('.gl-grid');
    if (grid) {
      grid.scrollTop = scrollTop;
      grid.scrollLeft = scrollLeft;
      grid.addEventListener('scroll', () => {
        if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 240) this.loadMoreLogs(grid);
      });
    }
  }

  loadMoreLogs(grid) {
    if (this.renderLimit >= this.logs.length) return;
    const start = this.renderLimit;
    this.renderLimit = Math.min(this.logs.length, start + 100);
    grid.querySelector('.gl-load-more')?.remove();
    grid.insertAdjacentHTML('beforeend', `${this.logs.slice(start, this.renderLimit).map((log) => this.renderCard(log)).join('')}<div class="gl-load-more"${this.renderLimit < this.logs.length ? '' : ' hidden'}></div>`);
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
    const count = confirmation.logs?.length || 1;
    return `<section class="prompt-delete-popover${placementClass}" style="left:${confirmation.anchor.left}px;top:${confirmation.anchor.top}px" role="alertdialog" aria-labelledby="generation-delete-title">
      <h3 id="generation-delete-title">彻底删除生成记录</h3>
      <p>将彻底删除 ${count} 条记录、本地图片和画布引用，删除后无法恢复。</p>
      <div class="prompt-confirm-actions">
        <button class="prompt-danger-button" type="button" data-action="confirm-delete-log">彻底删除</button>
        <button class="prompt-secondary-button" type="button" data-action="cancel-delete-confirmation">取消</button>
      </div>
    </section>`;
  }

  renderCard(log) {
    // 兼容旧数据：Agent 早期使用了 images 字段
    const outputs = log.outputs || log.images || [];
    const output = outputs[0];
    const failed = log.status === 'failed';
    const media = output
      ? `<button class="gl-media" type="button" data-action="open-image" data-log-id="${escapeHtml(log.id)}" data-output-id="${escapeHtml(output.id)}"><img src="${escapeHtml(output.url)}" alt="生成结果">${outputs.length > 1 ? `<span class="gl-count">${outputs.length} 张</span>` : ''}</button>`
      : `<div class="gl-media gl-placeholder ${failed ? 'is-failed' : ''}"${failed ? ` data-action="copy-log-error" data-error="${escapeHtml(log.error || '')}" title="点击复制失败原因"` : ''}>${failed ? '' : this.icon('template-image')}<span class="gl-placeholder-text">${escapeHtml(log.error || '暂无结果')}</span>${failed ? '<span class="gl-copy-feedback" aria-live="polite"></span>' : ''}</div>`;
    return `
      <article class="gl-card ${failed ? 'is-failed' : ''}${this.selectedLogIds.has(log.id) ? ' is-selected' : ''}" data-log-id="${escapeHtml(log.id)}">
        ${this.batchMode ? `<label class="gl-select"><input type="checkbox" data-action="toggle-log" data-log-id="${escapeHtml(log.id)}" ${this.selectedLogIds.has(log.id) ? 'checked' : ''}><span>选择</span></label>` : ''}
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
            <div class="gl-subline"><time>${formatDate(log.createdAt)}</time><span>输出 ${outputs.length}</span></div>
            <p class="gl-error" title="${escapeHtml(log.error || '')}"${log.error ? '' : ' hidden'}>${escapeHtml(log.error || '')}</p>
            <p class="gl-prompt" title="${escapeHtml(log.prompt || '无提示词')}">${escapeHtml(log.prompt || '无提示词')}</p>
          </div>
        </div>
      </article>
    `;
  }

  async handleClick(event) {
    const target = event.target.closest('[data-action]');
    const card = event.target.closest('.gl-card');
    if (this.batchMode && card && !['toggle-log', 'delete-log'].includes(target?.dataset.action)) {
      if (this.ignoreCardClick) {
        this.ignoreCardClick = false;
        return;
      }
      return this.toggleLogSelection(card.dataset.logId);
    }
    if (this.batchMode && card && this.ignoreCardClick) {
      this.ignoreCardClick = false;
      return;
    }
    if (!target) {
      if (this.batchMode && card) return this.toggleLogSelection(card.dataset.logId);
      return;
    }
    const insideConfirmation = event.target.closest('.prompt-delete-popover');
    if (this.confirmation && !insideConfirmation && target?.dataset.action !== 'delete-log') {
      this.confirmation = null;
      this.render();
      if (!target) return;
    }
    if (!target) return;
    const action = target.dataset.action;
    if (action === 'toggle-batch') return this.toggleBatchMode();
    if (action === 'toggle-select-all') return this.toggleSelectAllLogs(target.checked);
    if (action === 'toggle-log') return this.toggleLogSelection(target.dataset.logId);
    if (action === 'delete-selected-logs') return this.deleteSelectedLogs(target);
    if (action === 'download-selected-logs') return this.downloadSelectedLogs();
    if (action === 'delete-failed-logs') return this.deleteFailedLogs(target);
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
      const logs = this.confirmation?.logs || [];
      if (!logs.length) return;
      await this.deleteLogs(logs);
      this.confirmation = null;
      this.render();
      return;
    }
    const log = this.logs.find((item) => item.id === target.dataset.logId);
    if (!log) return;
    if (action === 'delete-log') {
      this.requestLogDeletion([log], target);
      return;
    }
    if (action === 'open-image') {
      if (this.batchMode) return this.toggleLogSelection(log.id);
      return this.openImage(target.dataset.outputId, target);
    }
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
      // 兼容旧数据：Agent 早期使用了 images 字段
      const outputs = item.outputs || item.images || [];
      return outputs.map((output) => ({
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
