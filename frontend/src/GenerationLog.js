import { escapeHtml, getConfirmationAnchor } from './utils.js';
import { trapFocus } from './focusTrap.js';
import { appendGenerationLog, generationLogOutputField } from './generation-log-loader.js';
import { createZipArchive } from './zip-archive.js';
import { downloadDesktopImages } from './imageDownload.js';
import { thumbnailUrl } from './CanvasImageManager.js';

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
  constructor({ logs, icons, imageLightbox, onDeleteLog, onDeleteLogs, onDeleteUnusedLogs }) {
    this.logs = logs;
    this.icons = icons;
    this.imageLightbox = imageLightbox;
    this.onDeleteLog = onDeleteLog;
    this.onDeleteLogs = onDeleteLogs;
    this.onDeleteUnusedLogs = onDeleteUnusedLogs;
    this.cleanupStatus = '';
    this.cleaningLogs = false;
    this.batchMode = false;
    this.selectedLogIds = new Set();
    this.returnFocus = null;
    this.confirmation = null;
    this.sequence = 0;
    this.openVersion = 0;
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
    this.root.addEventListener('keydown', (event) => {
      if (this.cleaningLogs && event.key === 'Tab') event.preventDefault();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.root.classList.contains('is-open')) this.close();
    });
  }

  icon(name) {
    const svg = this.icons[name]?.replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"');
    return svg ? `<span class="gl-icon" aria-hidden="true">${svg}</span>` : '';
  }

  add(record) {
    const entry = appendGenerationLog(this.logs, record, this.sequence++);
    if (this.root.classList.contains('is-open')) this.render();
    return entry;
  }

  open(trigger = null) {
    this.returnFocus = trigger;
    this.render();
    this.root.classList.add('is-open');
    // [7.6 / WCAG 2.4.3 A] 让 aria-modal="true" 名副其实：背景 inert + Tab 圈在模态内。
    // restoreFocus:false —— 本类已用 returnFocus 归还焦点，避免两处争抢。
    this.focusTrap = trapFocus(this.root, { restoreFocus: false });
    requestAnimationFrame(() => this.root.querySelector('.gl-close')?.focus());
  }

  close() {
    if (this.cleaningLogs || !this.root.classList.contains('is-open')) return;
    ++this.openVersion;
    this.batchMode = false;
    this.confirmation = null;
    this.cleanupStatus = '';
    this.selectedLogIds.clear();
    this.root.classList.remove('is-open');
    this.focusTrap?.release();
    this.focusTrap = null;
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

  async deleteLogs(logs, onProgress) {
    if (this.deletingLogIds) return null;
    const ids = new Set(logs.map((log) => String(log.id)));
    const current = this.logs.filter((log) => ids.has(String(log.id)));
    if (!current.length) {
      this.render();
      return 0;
    }
    // 先隐藏记录，保存成功后才从画布数据中移除。
    this.deletingLogIds = ids;
    this.render();
    let count = current.length;
    try {
      if (this.onDeleteLogs) {
        const saved = await this.onDeleteLogs(current, onProgress && ((deletingCount, verifying) => {
          count = deletingCount;
          onProgress(deletingCount, verifying);
        }));
        if (saved === false) return null;
        if (saved === 'unconfirmed') {
          if (!onProgress) this.cleanupStatus = '清理结果待确认，请刷新页面后查看。';
          return saved;
        }
      } else {
        onProgress?.(current.length);
        const completed = await Promise.all(current.map((log) => this.onDeleteLog?.(log)));
        if (completed.includes(false)) return null;
        for (let index = this.logs.length - 1; index >= 0; index -= 1) {
          if (ids.has(String(this.logs[index].id))) this.logs.splice(index, 1);
        }
      }
      for (const log of current) this.selectedLogIds.delete(log.id);
      return count;
    } finally {
      this.deletingLogIds = null;
      this.render();
    }
  }

  visibleLogs() {
    return this.deletingLogIds ? this.logs.filter((log) => !this.deletingLogIds.has(String(log.id))) : this.logs;
  }

  toggleSelectAllLogs(selected) {
    this.selectedLogIds = selected ? new Set(this.visibleLogs().map((log) => log.id)) : new Set();
    this.render();
  }

  async downloadSelectedLogs() {
    const outputs = this.logs
      .filter((log) => this.selectedLogIds.has(log.id))
      .flatMap((log) => log[generationLogOutputField(log)] || []);
    if (!outputs.length) return window.alert('选中的记录没有可下载图片');
    try {
      if (window.zhenhuiDesktop) {
        await downloadDesktopImages(outputs, (_item, index) => `generation-${index + 1}`);
        return;
      }
      const files = {};
      await Promise.all(outputs.map(async (output, index) => {
        const response = await fetch(output.url);
        if (!response.ok) throw new Error(`下载图片失败：${response.status}`);
        const blob = await response.blob();
        const extension = blob.type.split('/')[1]?.split(';')[0]?.replace('jpeg', 'jpg') || 'png';
        files[`generation-${index + 1}.${extension}`] = new Uint8Array(await blob.arrayBuffer());
      }));
      const archive = await createZipArchive(files);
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
    if (this.cleaningLogs || !this.batchMode || event.button !== 0) return;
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

  requestLogDeletion(logs, trigger, failed = false) {
    if (this.deletingLogIds || !logs.length) return;
    this.confirmation = { logs, failed, anchor: getConfirmationAnchor(trigger, 280, 170) };
    this.render();
    if (failed) this.root.querySelector('[data-action="cancel-delete-confirmation"]')?.focus();
  }

  deleteSelectedLogs(trigger) {
    this.requestLogDeletion(this.logs.filter((log) => this.selectedLogIds.has(log.id)), trigger);
  }

  deleteFailedLogs(trigger) {
    if (this.deletingLogIds) return;
    const logs = this.logs.filter((log) => log.status === 'failed');
    this.cleanupStatus = '';
    if (!logs.length) {
      this.cleanupStatus = '没有需要清理的失败记录。';
      this.render();
      this.root.querySelector('[data-action="delete-failed-logs"]')?.focus();
      return;
    }
    this.requestLogDeletion(logs, trigger, true);
  }

  requestUnusedLogDeletion(trigger) {
    if (this.deletingLogIds || !this.onDeleteUnusedLogs) return;
    this.cleanupStatus = '';
    this.confirmation = { unused: true, anchor: getConfirmationAnchor(trigger, 280, 170) };
    this.render();
    this.root.querySelector('[data-action="cancel-delete-confirmation"]')?.focus();
  }

  async runCleanup({ unused, logs }) {
    const action = unused ? 'delete-unused-logs' : 'delete-failed-logs';
    this.cleaningLogs = true;
    const unit = unused ? '张图片' : '条失败记录';
    const progressText = (total, deleting) => `待清理 ${total} ${unit}，正在删除 ${deleting} ${unit}…`;
    this.cleanupStatus = unused ? '正在统计待清理的图片…' : progressText(logs.length, 0);
    this.render();
    try {
      const onProgress = (count, verifying) => {
        this.cleanupStatus = verifying ? '正在核对服务器上的清理结果…' : progressText(count, count);
        const status = this.root.querySelector('.gl-cleanup-status');
        if (status) status.textContent = this.cleanupStatus;
      };
      const result = unused ? await this.onDeleteUnusedLogs(onProgress) : await this.deleteLogs(logs, onProgress);
      if (result === 'unconfirmed') this.cleanupStatus = '清理结果待确认，请刷新页面后查看。';
      else if (result === null) this.cleanupStatus = '清理未完成，请稍后重试。';
      else if (unused) {
        const { count, assetCleanup } = result;
        this.cleanupStatus = count ? `已从生成日志清理 ${count} 张图片。` : '没有需要清理的图片。';
        if (count && assetCleanup) {
          this.cleanupStatus += `本地删除 ${assetCleanup.deleted} 张，保留 ${assetCleanup.retained} 张。`;
        }
        if (count) {
          const remainingIds = new Set(this.logs.map((log) => log.id));
          for (const id of this.selectedLogIds) if (!remainingIds.has(id)) this.selectedLogIds.delete(id);
        }
      } else {
        this.cleanupStatus = result ? `已清理 ${result} 条失败记录。` : '没有需要清理的失败记录。';
      }
    } catch (error) {
      console.warn('生成日志清理失败：', error);
      this.cleanupStatus = '清理未完成，请稍后重试。';
    } finally {
      this.cleaningLogs = false;
      this.render();
      this.root.querySelector(`[data-action="${action}"]`)?.focus();
    }
  }

  renderBatchActions() {
    if (!this.batchMode) return '';
    const selected = this.selectedLogIds.size;
    const visibleCount = this.visibleLogs().length;
    const allSelected = visibleCount > 0 && selected === visibleCount;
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
    // [R-25] 先把现有卡片按 id 收好，重建后复用内容未变的那些。
    // 原实现每次都整体重写 grid 的 innerHTML，100 条记录就是 100 张图片重新解码。
    const reusable = new Map();
    previousGrid?.querySelectorAll('.gl-card[data-log-id]').forEach((card) => {
      reusable.set(card.dataset.logId, card);
    });
    this.root.innerHTML = `
      <div class="gl-backdrop" data-action="close"></div>
      <section class="gl-dialog" role="dialog" aria-modal="true" aria-labelledby="gl-title">
        <header class="gl-header">
          <div class="gl-header-left">
            <div class="gl-heading">
              <h2 id="gl-title">生成日志</h2>
              <span>${this.visibleLogs().length} 条记录</span>
            </div>
            <div class="gl-header-actions">
              <button class="gl-text-button gl-batch-toggle" type="button" data-action="toggle-batch">${this.batchMode ? '完成' : '批量'}</button>
              <button class="gl-text-button gl-danger-button" type="button" data-action="delete-failed-logs" ${this.cleaningLogs || this.deletingLogIds ? 'disabled' : ''}>删除失败记录</button>
              ${this.onDeleteUnusedLogs ? `<button class="gl-text-button gl-danger-button" type="button" data-action="delete-unused-logs" ${this.cleaningLogs || this.deletingLogIds ? 'disabled' : ''}>删除未在画布中的记录</button>` : ''}
            </div>
          </div>
          <button class="gl-icon-button gl-close" type="button" data-action="close" aria-label="关闭" ${this.cleaningLogs ? 'disabled' : ''}>${this.icon('template-close')}</button>
        </header>
        <p class="gl-cleanup-status" role="status" tabindex="-1"${this.cleanupStatus ? '' : ' hidden'}>${this.cleanupStatus}</p>
        ${this.renderBatchActions()}
        <div class="gl-grid"></div>
      </section>
      ${this.renderDeleteConfirmation()}
    `;
    const grid = this.root.querySelector('.gl-grid');
    if (grid) {
      this.renderGrid(grid, reusable);
      grid.scrollTop = scrollTop;
      grid.scrollLeft = scrollLeft;
      grid.addEventListener('scroll', () => {
        if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 240) this.loadMoreLogs(grid);
      });
    }
    if (this.cleaningLogs) this.root.querySelector('.gl-cleanup-status')?.focus();
  }

  loadMoreLogs(grid) {
    if (this.renderLimit >= this.logs.length) return;
    this.renderLimit = Math.min(this.logs.length, this.renderLimit + 100);
    // [R-25] 走与 render 相同的复用路径：已有卡片不会被重建，只追加新增的那批
    const reusable = new Map();
    grid.querySelectorAll('.gl-card[data-log-id]').forEach((card) => reusable.set(card.dataset.logId, card));
    this.renderGrid(grid, reusable);
  }

  // [R-25] 卡片内容签名：只有这些内容变了才重建卡片，否则整块 DOM 复用。
  cardSignature(log) {
    const outputs = log[generationLogOutputField(log)] || [];
    const output = outputs[0];
    return JSON.stringify([
      log.status || '',
      outputs.length,
      output?.id || '',
      output?.url || '',
      log.error || '',
      log.actualPrompt ?? log.prompt ?? '',
      log.platform || '',
      log.model || '',
      log.runMs || 0,
      log.createdAt || 0,
      this.selectedLogIds.has(log.id) ? 1 : 0,
      this.batchMode ? 1 : 0,
    ]);
  }

  createCard(log) {
    const template = document.createElement('div');
    template.innerHTML = this.renderCard(log).trim();
    const card = template.firstElementChild;
    const image = card.querySelector('.gl-media img');
    const original = log[generationLogOutputField(log)]?.[0]?.url;
    if (image && original && image.getAttribute('src') !== original) {
      image.addEventListener('error', () => { image.src = original; }, { once: true });
    }
    return card;
  }

  // [R-25] 卡片级填充：内容未变的整块复用，消失的自然被丢弃，顺序由 appendChild 保证
  // （对已在文档中的节点调用 appendChild 等于移动，天然把顺序排对）。
  renderGrid(grid, reusable = new Map()) {
    const visible = this.visibleLogs();
    const desired = visible.slice(0, this.renderLimit);
    if (!desired.length) {
      grid.innerHTML = '<div class="gl-empty">暂无生成记录</div>';
      return;
    }
    grid.querySelector('.gl-empty')?.remove();
    desired.forEach((log) => {
      const id = String(log.id);
      const signature = this.cardSignature(log);
      let card = reusable.get(id);
      if (card && card.dataset.signature !== signature) card = null;
      if (!card) card = this.createCard(log);
      card.dataset.signature = signature;
      grid.appendChild(card);
    });
    let more = grid.querySelector('.gl-load-more');
    if (!more) {
      more = document.createElement('div');
      more.className = 'gl-load-more';
    }
    grid.appendChild(more); // 始终留在末尾
    more.hidden = this.renderLimit >= visible.length;
  }



  renderDeleteConfirmation() {
    const confirmation = this.confirmation;
    if (!confirmation) return '';
    const placementClass = confirmation.anchor.placement === 'above' ? ' is-above' : '';
    const count = confirmation.logs?.length || 1;
    return `<section class="prompt-delete-popover${placementClass}" style="left:${confirmation.anchor.left}px;top:${confirmation.anchor.top}px" role="alertdialog" aria-labelledby="generation-delete-title">
      <h3 id="generation-delete-title">${confirmation.unused ? '删除未在画布中的记录' : '彻底删除生成记录'}</h3>
      <p>${confirmation.unused
        ? '只清理当前画布未使用的生成图片。画布中的图片、参考图和可通过撤销或重做找回的图片会保留。清理后无法恢复。'
        : `将彻底删除 ${count} 条记录、本地图片和画布引用，删除后无法恢复。`}</p>
      <div class="prompt-confirm-actions">
        <button class="prompt-danger-button" type="button" data-action="confirm-delete-log">${confirmation.unused ? '确认清理' : '彻底删除'}</button>
        <button class="prompt-secondary-button" type="button" data-action="cancel-delete-confirmation">取消</button>
      </div>
    </section>`;
  }

  renderCard(log) {
    const outputs = log[generationLogOutputField(log)] || [];
    const output = outputs[0];
    const failed = log.status === 'failed';
    const media = output
      ? `<button class="gl-media" type="button" data-action="open-image" data-log-id="${escapeHtml(log.id)}" data-output-id="${escapeHtml(output.id)}"><img src="${escapeHtml(thumbnailUrl(output.url, 256) || output.url)}" loading="lazy" decoding="async" alt="生成结果">${outputs.length > 1 ? `<span class="gl-count">${outputs.length} 张</span>` : ''}</button>`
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
            <p class="gl-prompt" title="${escapeHtml(log.actualPrompt ?? log.prompt ?? '无提示词')}">${escapeHtml(log.actualPrompt ?? log.prompt ?? '无提示词')}</p>
          </div>
        </div>
      </article>
    `;
  }

  async handleClick(event) {
    if (this.cleaningLogs) return;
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
    if (action === 'delete-unused-logs') return this.requestUnusedLogDeletion(target);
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
      const confirmation = this.confirmation;
      this.confirmation = null;
      this.render();
      if (confirmation?.unused) this.root.querySelector('[data-action="delete-unused-logs"]')?.focus();
      if (confirmation?.failed) this.root.querySelector('[data-action="delete-failed-logs"]')?.focus();
      return;
    }
    if (action === 'confirm-delete-log') {
      const confirmation = this.confirmation;
      if (!confirmation) return;
      this.confirmation = null;
      if (confirmation.unused || confirmation.failed) return this.runCleanup(confirmation);
      return this.deleteLogs(confirmation.logs);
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
        platformId: item.platformId,
        nodeType: item.nodeType,
        model: item.model,
        request: item.request,
        prompt: item.prompt,
        actualPrompt: item.actualPrompt,
        refs: item.refs,
        runMs: item.runMs,
        run: item.run,
      };
      const outputs = item[generationLogOutputField(item)] || [];
      return outputs.map((output) => ({
        ...output,
        logId: item.id,
        logOutputId: output.id,
        meta,
      }));
    });
    const version = this.openVersion;
    const logId = trigger?.dataset.logId;
    const resolveTrigger = () => {
      if (version !== this.openVersion || !this.root.classList.contains('is-open')) return null;
      return this.root.querySelector(`[data-action="open-image"][data-log-id="${CSS.escape(logId)}"][data-output-id="${CSS.escape(outputId)}"]`);
    };
    this.imageLightbox.open({
      nodeId: null,
      imageId: outputId,
      images,
      compare: false,
      trigger,
      resolveTrigger: trigger ? resolveTrigger : undefined,
      returnFocusFallback: resolveTrigger,
    }, () => version === this.openVersion && this.root.classList.contains('is-open'));
  }
}
