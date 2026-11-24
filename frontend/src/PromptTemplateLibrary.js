import { STORAGE_KEYS } from './storageKeys.js';
import {
  DEFAULT_GROUP_ID,
  MAX_GROUP_NAME_LENGTH,
  MAX_TEMPLATE_NAME_LENGTH,
  addGroup,
  countTemplatesByGroup,
  createPromptTemplateState,
  deleteGroup,
  deleteTemplate,
  filterTemplates,
  renameGroup,
  reorderGroups,
  resolveSelectedTemplateId,
  restorePromptTemplateState,
  saveTemplate,
  validateTemplateInput,
} from './promptTemplateState.js';
import { escapeHtml, getConfirmationAnchor } from './utils.js';
import { errorHandler } from './ErrorHandler.js';
import { trapFocus } from './focusTrap.js';

const VIEW_MODE_STORAGE_KEY = STORAGE_KEYS.promptTemplateView;

export class PromptTemplateLibrary {
  constructor({ icons, onApplyPrompt, onPersistImage = null, onPersistState = null }) {
    this.icons = icons;
    this.onApplyPrompt = onApplyPrompt;
    this.onPersistImage = onPersistImage;
    this.onPersistState = onPersistState;
    try {
      this.storage = window.localStorage;
    } catch {
      this.storage = null;
    }
    this.state = createPromptTemplateState();
    this.ui = {
      groupId: 'all',
      query: '',
      viewMode: this.readViewMode(),
      selectedTemplateId: null,
      mode: 'detail',
      editingTemplateId: null,
      groupDialogOpen: false,
      editingGroupId: null,
      confirmation: null,
      notice: '',
      formErrors: {},
      templateDraft: null,
      imageLoading: false,
      imageError: '',
      imageDragging: false,
      imageViewerOpen: false,
    };
    this.target = null;
    this.returnFocus = null;
    this.imageViewerTrigger = null;
    this.draggedGroupId = null;
    this.pendingCategoryId = null;
    this.noticeTimer = null;
    this.persistQueue = Promise.resolve();
    this.root = document.createElement('div');
    this.root.className = 'prompt-template-modal-root';
    document.body.appendChild(this.root);
    this.root.addEventListener('click', (event) => this.handleClick(event));
    this.root.addEventListener('input', (event) => this.handleInput(event));
    this.root.addEventListener('change', (event) => this.handleChange(event));
    this.root.addEventListener('paste', (event) => this.handlePaste(event));
    this.root.addEventListener('error', (event) => this.handleImageError(event), true);
    this.root.addEventListener('submit', (event) => this.handleSubmit(event));
    this.root.addEventListener('pointerover', (event) => this.handleTooltipEnter(event));
    this.root.addEventListener('pointerout', (event) => this.handleTooltipLeave(event));
    this.root.addEventListener('focusin', (event) => this.handleTooltipEnter(event));
    this.root.addEventListener('focusout', (event) => this.handleTooltipLeave(event));
    this.root.addEventListener('dragstart', (event) => this.handleDragStart(event));
    this.root.addEventListener('dragenter', (event) => this.handleImageDragEnter(event));
    this.root.addEventListener('dragover', (event) => this.handleDragOver(event));
    this.root.addEventListener('dragleave', (event) => this.handleDragLeave(event));
    this.root.addEventListener('drop', (event) => this.handleDrop(event));
    this.root.addEventListener('dragend', () => this.handleDragEnd());
    this.root.addEventListener('scroll', (event) => this.handleCategoryScroll(event), true);
    this.root.addEventListener('wheel', (event) => this.handleCategoryWheel(event), { passive: false });
    document.addEventListener('keydown', (event) => this.handleKeydown(event));
    window.addEventListener('resize', () => this.updateCategoryScrollControls());
  }

  serializeState() {
    return JSON.parse(JSON.stringify(this.state));
  }

  persistState() {
    const snapshot = this.serializeState();
    // 链首的 `.catch(() => {})` 是**刻意的**：它只负责把上一环的拒绝「吃掉」，
    // 否则一次失败会让后续所有入队保存被短路、模板库再也存不进去。它不掩盖本次失败 ——
    // 本次失败由链尾的 catch 处理。
    // [M12/L13] 但链尾此前只有 console.warn：用户改了模板、看到界面正常，实际没存进去。
    // 补上可见反馈（保留日志，便于与后端日志对齐排查）。
    this.persistQueue = this.persistQueue
      .catch(() => {})
      .then(async () => {
        await this.onPersistState?.(snapshot);
        window.dispatchEvent(new CustomEvent('prompt-templates-changed', { detail: { state: snapshot } }));
        return true;
      })
      .catch((error) => {
        console.warn('模板库保存失败：', error);
        errorHandler.show('提示词模板保存失败，本次改动可能未被保存，请稍后重试', 6000);
        return false;
      });
  }

  restoreState(payload) {
    this.state = restorePromptTemplateState(payload);
    this.ui.selectedTemplateId = null;
    this.ui.groupId = 'all';
    this.syncSelection();
    if (this.root.classList.contains('is-open')) this.render();
  }

  readViewMode() {
    try {
      const value = this.storage?.getItem(VIEW_MODE_STORAGE_KEY);
      return value === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  }

  renderWorkspace() {
    if (this.ui.viewMode === 'grid') {
      if (!this.ui.selectedTemplateId && this.ui.mode === 'detail') return this.renderTemplateGrid();
      if (this.ui.selectedTemplateId && this.ui.mode === 'detail') return this.renderGridDetail();
      return this.renderGridForm();
    }
    return `
      <div class="prompt-template-workspace">
        ${this.renderTemplateList()}
        <main class="prompt-template-detail">${this.ui.mode === 'detail' ? this.renderDetailPane() : this.renderTemplateForm()}</main>
      </div>
    `;
  }

  renderTemplateGrid() {
    const templates = this.visibleTemplates();
    const addCard = this.ui.query ? '' : `
      <button type="button" class="prompt-template-grid-card is-new" data-action="new-template">
        <span class="prompt-template-grid-new-image">${this.icon('add')}</span>
        <strong>新增模板</strong>
      </button>
    `;
    const cards = templates.map((template) => `
      <div class="prompt-template-grid-card" role="button" tabindex="0" data-action="select-template" data-template-id="${escapeHtml(template.id)}">
        <span class="prompt-template-grid-image${template.image ? ' has-image' : ''}">
          ${template.image ? `<img src="${escapeHtml(template.image)}" alt="" />` : `<span class="prompt-template-grid-placeholder">${this.icon('image')}</span>`}
          <span class="prompt-template-grid-overlay">${this.icon('eye')}<span>查看详情</span></span>
        </span>
        <span class="prompt-template-grid-copy">
          <strong>${escapeHtml(template.name)}</strong>
          <span>${escapeHtml(template.content)}</span>
        </span>
        <span class="prompt-template-grid-actions">
          <button class="prompt-secondary-button" type="button" data-action="apply-template" data-mode="append" data-template-id="${escapeHtml(template.id)}">追加</button>
          <button class="prompt-primary-button primary-bubble-effect" type="button" data-action="apply-template" data-mode="replace" data-template-id="${escapeHtml(template.id)}">替换</button>
        </span>
      </div>
    `).join('');
    return `<div class="prompt-template-grid">${addCard}${cards || '<div class="prompt-template-empty-list">暂无匹配模板</div>'}</div>`;
  }

  renderGridDetail() {
    return `
      <div class="prompt-template-grid-page">
        <button type="button" class="prompt-template-back-button" data-action="back-to-grid">
          ${this.icon('back')} 返回
        </button>
        <div class="prompt-template-detail-card">${this.renderDetailPane()}</div>
      </div>
    `;
  }

  renderGridForm() {
    return `
      <div class="prompt-template-grid-page">
        <button type="button" class="prompt-template-back-button" data-action="cancel-template-form">
          ${this.icon('back')} 返回
        </button>
        <div class="prompt-template-form-card">${this.renderTemplateForm()}</div>
      </div>
    `;
  }

  setViewMode(mode) {
    this.ui.viewMode = mode === 'list' ? 'list' : 'grid';
    if (this.ui.viewMode === 'grid') {
      this.ui.selectedTemplateId = null;
    }
    try {
      this.storage?.setItem(VIEW_MODE_STORAGE_KEY, this.ui.viewMode);
    } catch {}
  }

  icon(name) {
    const svg = this.icons[`template-${name}`];
    const themedSvg = svg?.replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"');
    return themedSvg ? `<span class="prompt-template-icon" aria-hidden="true">${themedSvg}</span>` : '';
  }

  open({ target, trigger }) {
    this.target = target;
    this.returnFocus = trigger;
    this.ui.viewMode = this.readViewMode();
    this.ui.groupId = 'all';
    this.ui.query = '';
    this.ui.mode = 'detail';
    this.ui.groupDialogOpen = false;
    this.ui.confirmation = null;
    this.ui.notice = '';
    this.ui.templateDraft = null;
    this.pendingCategoryId = 'all';
    const viewMode = this.readViewMode();
    this.ui.selectedTemplateId = viewMode === 'list' ? (filterTemplates(this.state)[0]?.id || null) : null;
    this.render();
    this.root.classList.add('is-open');
    // [7.6 / WCAG 2.4.3 A] 让 aria-modal="true" 名副其实：背景 inert + Tab 圈在模态内。
    // 本类内部还有「模板大图预览」「分组管理」两个子对话框，但它们都在 this.root 之内，
    // 同一层陷阱即可覆盖。restoreFocus:false —— 本类已用 returnFocus 归还焦点。
    this.focusTrap = trapFocus(this.root, { restoreFocus: false });
    requestAnimationFrame(() => this.root.querySelector('[data-autofocus]')?.focus());
  }

  close({ restoreFocus = true } = {}) {
    clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.ui.imageViewerOpen = false;
    this.imageViewerTrigger = null;
    this.root.classList.remove('is-open');
    this.focusTrap?.release();
    this.focusTrap = null;
    this.root.replaceChildren();
    this.target = null;
    if (restoreFocus) this.returnFocus?.focus();
    this.returnFocus = null;
  }

  showNotice(message) {
    clearTimeout(this.noticeTimer);
    this.ui.notice = message;
    this.render();
    this.noticeTimer = setTimeout(() => {
      this.ui.notice = '';
      this.noticeTimer = null;
      this.render();
    }, 2000);
  }

  async copyTemplateContent(templateId = this.ui.selectedTemplateId) {
    const template = this.state.templates.find((item) => item.id === templateId);
    if (!template) {
      console.error('找不到模板:', templateId);
      return;
    }
    if (!template.content) {
      console.error('模板内容为空:', template);
      this.showNotice('模板内容为空');
      return;
    }
    
    let clipboardSuccess = false;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(template.content);
        clipboardSuccess = true;
      } catch (err) {
        console.warn('Clipboard API 失败，降级到 execCommand:', err);
      }
    }
    
    if (!clipboardSuccess) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = template.content;
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        textarea.style.top = '0';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        const success = document.execCommand('copy');
        document.body.removeChild(textarea);
        clipboardSuccess = success;
      } catch (err) {
        console.error('execCommand 复制失败:', err);
      }
    }
    
    if (clipboardSuccess) {
      this.showNotice('提示词已复制');
    } else {
      this.showNotice('复制失败，请重试');
    }
  }

  decodeImage(source) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = resolve;
      image.onerror = () => reject(new Error('decode'));
      image.src = source;
    });
  }

  async setTemplateImageFromFile(file) {
    if (!this.ui.templateDraft || this.ui.imageLoading || !file) return;
    this.ui.imageLoading = true;
    this.ui.imageError = '';
    this.render();
    let source;
    try {
      source = URL.createObjectURL(file);
      try {
        await this.decodeImage(source);
      } catch {
        this.ui.imageError = '无法识别该图片';
        return;
      }
      if (!this.onPersistImage) {
        this.ui.imageError = '图片保存失败，请重试';
        return;
      }
      const persisted = await this.onPersistImage(file, 'input', file.name || 'template-image');
      if (!persisted) {
        this.ui.imageError = '图片保存失败，请重试';
        return;
      }
      this.ui.templateDraft.image = persisted;
    } catch {
      this.ui.imageError = '图片读取失败，请重试';
    } finally {
      if (source) URL.revokeObjectURL(source);
      this.ui.imageLoading = false;
      this.render();
    }
  }

  async handleClipboardItems(items, files = []) {
    const directFile = [...(files || [])][0];
    const fileItem = [...(items || [])].find((candidate) => candidate.kind === 'file' || candidate.type?.startsWith('image/'));
    const file = directFile || fileItem?.getAsFile?.();
    if (!file) {
      this.ui.imageError = '剪贴板中没有可用图片';
      this.render();
      return;
    }
    await this.setTemplateImageFromFile(file);
  }

  async pasteTemplateImage() {
    const showFilePasteHint = () => {
      this.ui.imageError = '未读取到图片；从资源管理器复制文件后请按 Ctrl+V 粘贴';
      this.render();
    };
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((value) => value.startsWith('image/'))
          || item.types.find((value) => !value.startsWith('text/'));
        if (!type) continue;
        const blob = await item.getType(type);
        await this.setTemplateImageFromFile(new File([blob], 'clipboard-image', { type }));
        return;
      }
      showFilePasteHint();
    } catch {
      showFilePasteHint();
    }
  }

  handlePaste(event) {
    if (!this.root.querySelector('[data-role="template-form"]')) return;
    const items = [...(event.clipboardData?.items || [])];
    const files = [...(event.clipboardData?.files || [])];
    if (!files.length && !items.some((item) => item.kind === 'file' || item.type?.startsWith('image/'))) return;
    event.preventDefault();
    this.handleClipboardItems(items, files);
  }

  handleImageError(event) {
    if (event.target.matches?.('[data-role="template-full-image"]')) {
      this.closeImageViewer({ failed: true });
    }
  }

  visibleTemplates() {
    return filterTemplates(this.state, { groupId: this.ui.groupId, query: this.ui.query });
  }

  selectedTemplate() {
    return this.state.templates.find((template) => template.id === this.ui.selectedTemplateId) || null;
  }

  createTemplateDraft(template = null) {
    if (template) {
      return {
        name: template.name,
        groupId: template.groupId,
        content: template.content,
        image: template.image || '',
      };
    }
    return {
      name: '',
      groupId: this.ui.groupId === 'all' ? this.state.groups[0]?.id : this.ui.groupId,
      content: '',
      image: '',
    };
  }

  updateTemplateDraftField(name, value) {
    if (!this.ui.templateDraft || !['name', 'groupId', 'content', 'image'].includes(name)) return;
    this.ui.templateDraft[name] = value;
  }

  syncSelection() {
    if (this.ui.viewMode === 'list') {
      this.ui.selectedTemplateId = resolveSelectedTemplateId(this.visibleTemplates(), this.ui.selectedTemplateId);
    }
  }

  captureScrollPositions() {
    return {
      templateList: this.root.querySelector('.prompt-template-list')?.scrollTop ?? 0,
      templateGrid: this.root.querySelector('.prompt-template-grid')?.scrollTop ?? 0,
      groupList: this.root.querySelector('.prompt-group-list')?.scrollTop ?? 0,
      categoryScroll: this.root.querySelector('.prompt-template-categories')?.scrollLeft ?? 0,
    };
  }

  restoreScrollPositions({ templateList, templateGrid, groupList, categoryScroll }) {
    const templateListElement = this.root.querySelector('.prompt-template-list');
    const templateGridElement = this.root.querySelector('.prompt-template-grid');
    const groupListElement = this.root.querySelector('.prompt-group-list');
    const categoryListElement = this.root.querySelector('.prompt-template-categories');
    if (templateListElement) templateListElement.scrollTop = templateList;
    if (templateGridElement) templateGridElement.scrollTop = templateGrid;
    if (groupListElement) groupListElement.scrollTop = groupList;
    if (categoryListElement) categoryListElement.scrollLeft = categoryScroll;
  }

  render() {
    if (!this.root.classList.contains('is-open') && !this.target) return;
    const scrollPositions = this.captureScrollPositions();
    this.syncSelection();
    this.root.innerHTML = `
      <div class="prompt-template-backdrop" data-action="close-library"></div>
      ${this.renderMainDialog()}
      ${this.ui.groupDialogOpen ? this.renderGroupDialog() : ''}
      ${this.ui.confirmation ? this.renderDeleteConfirmation() : ''}
      ${this.ui.imageViewerOpen ? this.renderImageViewer() : ''}
      ${this.ui.notice ? `<div class="prompt-template-notice" role="status">${escapeHtml(this.ui.notice)}</div>` : ''}
      <div class="prompt-template-tooltip-layer" role="tooltip"></div>
    `;
    this.restoreScrollPositions(scrollPositions);
    requestAnimationFrame(() => {
      if (this.pendingCategoryId) {
        this.ensureCategoryVisible(this.pendingCategoryId);
        this.pendingCategoryId = null;
      }
      this.updateCategoryScrollControls();
    });
  }

  renderMainDialog() {
    const targetView = this.ui.viewMode === 'grid' ? '列表' : '网格';
    const viewIcon = this.ui.viewMode === 'grid' ? 'list-view' : 'grid-view';
    return `
      <section class="prompt-template-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-template-title">
        <header class="prompt-template-header">
          <h2 id="prompt-template-title">提示词模板库</h2>
          <button class="prompt-icon-button" type="button" data-action="close-library" aria-label="关闭提示词模板库" title="关闭">${this.icon('close')}</button>
        </header>
        <div class="prompt-template-body">
          <div class="prompt-template-category-row">
            <div class="prompt-category-scroller">
              <button class="prompt-category-scroll-button is-left" type="button" data-action="scroll-categories" data-direction="-1" aria-label="向左查看更多分组" disabled>${this.icon('chevron-down')}</button>
              <div class="prompt-template-categories">${this.renderCategoryBar()}</div>
              <button class="prompt-category-scroll-button is-right" type="button" data-action="scroll-categories" data-direction="1" aria-label="向右查看更多分组" disabled>${this.icon('chevron-down')}</button>
            </div>
            <button class="prompt-secondary-button prompt-manage-groups" type="button" data-action="open-groups">管理分组</button>
          </div>
          <div class="prompt-template-toolbar">
            <label class="prompt-template-search">
              ${this.icon('search')}
              <input data-role="template-search" value="${escapeHtml(this.ui.query)}" placeholder="搜索内容" aria-label="搜索模板" data-autofocus />
            </label>
            <button class="prompt-template-view-toggle" type="button" data-action="toggle-template-view" aria-label="切换到${targetView}视图" title="切换到${targetView}视图">${this.icon(viewIcon)}</button>
          </div>
          ${this.renderWorkspace()}
        </div>
      </section>
    `;
  }

  renderCategoryBar() {
    const counts = countTemplatesByGroup(this.state);
    const all = `<button type="button" class="prompt-category${this.ui.groupId === 'all' ? ' is-active' : ''}" data-action="select-category" data-group-id="all"><span class="prompt-category-name">全部</span><span class="prompt-category-count">${this.state.templates.length}</span></button>`;
    const groups = [...this.state.groups]
      .sort((a, b) => a.order - b.order)
      .map((group) => `<button type="button" class="prompt-category${this.ui.groupId === group.id ? ' is-active' : ''}" data-action="select-category" data-group-id="${escapeHtml(group.id)}"><span class="prompt-category-name">${escapeHtml(group.name)}</span><span class="prompt-category-count">${counts.get(group.id) || 0}</span></button>`)
      .join('');
    return all + groups;
  }

  updateCategoryScrollControls() {
    const categories = this.root.querySelector('.prompt-template-categories');
    const scroller = this.root.querySelector('.prompt-category-scroller');
    if (!categories || !scroller) return;
    const maxScroll = Math.max(0, categories.scrollWidth - categories.clientWidth);
    const canScrollLeft = categories.scrollLeft > 1;
    const canScrollRight = categories.scrollLeft < maxScroll - 1;
    scroller.classList.toggle('can-scroll-left', canScrollLeft);
    scroller.classList.toggle('can-scroll-right', canScrollRight);
    const leftButton = scroller.querySelector('.prompt-category-scroll-button.is-left');
    const rightButton = scroller.querySelector('.prompt-category-scroll-button.is-right');
    if (leftButton) leftButton.disabled = !canScrollLeft;
    if (rightButton) rightButton.disabled = !canScrollRight;
  }

  scrollCategories(direction) {
    const categories = this.root.querySelector('.prompt-template-categories');
    if (!categories) return;
    categories.scrollBy({ left: direction * categories.clientWidth * 0.7, behavior: 'smooth' });
  }

  ensureCategoryVisible(groupId) {
    const category = [...this.root.querySelectorAll('.prompt-category')]
      .find((item) => item.dataset.groupId === groupId);
    category?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }

  handleCategoryScroll(event) {
    if (event.target.matches?.('.prompt-template-categories')) this.updateCategoryScrollControls();
  }

  handleCategoryWheel(event) {
    const categories = event.target.closest?.('.prompt-template-categories');
    if (!categories || categories.scrollWidth <= categories.clientWidth) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    event.preventDefault();
    categories.scrollLeft += delta;
    this.updateCategoryScrollControls();
  }

  renderTemplateList() {
    const items = this.visibleTemplates().map((template) => {
      const group = this.state.groups.find((item) => item.id === template.groupId);
      return `
        <button type="button" class="prompt-template-list-item${template.id === this.ui.selectedTemplateId ? ' is-selected' : ''}" data-action="select-template" data-template-id="${escapeHtml(template.id)}">
          <strong>${escapeHtml(template.name)}</strong>
          <span>${escapeHtml(group?.name || '未分组')}</span>
        </button>
      `;
    }).join('');
    return `
      <aside class="prompt-template-list-pane">
        <button type="button" class="prompt-primary-button prompt-new-template" data-action="new-template">${this.icon('add')}<span>新增模板</span></button>
        <div class="prompt-template-list">${items || '<div class="prompt-template-empty-list">暂无匹配模板</div>'}</div>
      </aside>
    `;
  }

  renderDetailPane() {
    const template = this.selectedTemplate();
    if (!template) return '<div class="prompt-template-empty">选择一个模板查看内容，或创建新模板。</div>';
    const group = this.state.groups.find((item) => item.id === template.groupId);
    return `
      <article class="prompt-template-detail-card">
        <div class="prompt-template-detail-header">
          <div class="prompt-template-heading">
            <div class="prompt-template-title-line">
              <h3>${escapeHtml(template.name)}</h3>
            </div>
            <span class="prompt-template-tag">${escapeHtml(group?.name || '未分组')}</span>
          </div>
          <div class="prompt-template-top-actions">
            <button class="prompt-secondary-button" type="button" data-action="edit-template">${this.icon('edit')}编辑</button>
            <button class="prompt-secondary-button" type="button" data-action="delete-template">${this.icon('delete')}删除</button>
          </div>
        </div>
        <div class="prompt-template-detail-body">
          <div class="prompt-template-detail-content${template.image ? ' has-image' : ''}">
            ${template.image ? `
              <div class="prompt-template-image-column">
                <span class="prompt-template-label">图片</span>
                <button class="prompt-template-detail-image" type="button" data-action="open-template-image" aria-label="查看模板大图">
                  <img src="${escapeHtml(template.image)}" alt="${escapeHtml(template.name)} 模板图片" />
                  <span>查看大图</span>
                </button>
              </div>
            ` : ''}
            <div class="prompt-template-prompt-column">
              <span class="prompt-template-label">提示词</span>
              <p class="prompt-template-content-text" data-action="copy-template" role="button" tabindex="0">${escapeHtml(template.content)}</p>
            </div>
          </div>
        </div>
        <div class="prompt-template-content-actions">
          <button class="prompt-secondary-button prompt-tooltip" type="button" data-action="apply-template" data-mode="append" data-tooltip="追加到文本">${this.icon('append')}追加</button>
          <button class="prompt-primary-button primary-bubble-effect prompt-tooltip" type="button" data-action="apply-template" data-mode="replace" data-tooltip="替换文本内容">${this.icon('replace')}替换</button>
        </div>
      </article>
    `;
  }

  renderTemplateForm() {
    const editing = this.ui.mode === 'edit' ? this.selectedTemplate() : null;
    const values = this.ui.templateDraft || this.createTemplateDraft(editing);
    const error = (field) => this.ui.formErrors[field] ? `<span class="prompt-field-error">${escapeHtml(this.ui.formErrors[field])}</span>` : '';
    const loadingText = this.ui.imageLoading ? '正在读取' : null;
    const imagePreview = values.image
      ? `<span class="prompt-template-image-preview"><img src="${escapeHtml(values.image)}" alt="模板图片预览" /></span>`
      : `<span class="prompt-image-empty-icon" aria-hidden="true">+</span><span>上传图片</span>`;
    const group = this.state.groups.find((item) => item.id === values.groupId) || this.state.groups[0];
    const groupOptions = this.state.groups.map((item) => `<button class="prompt-template-group-option${item.id === group?.id ? ' is-selected' : ''}" type="button" data-action="select-template-group" data-group-id="${escapeHtml(item.id)}"><span>${escapeHtml(item.name)}</span><span class="prompt-template-group-dot${item.id === group?.id ? ' is-visible' : ''}"></span></button>`).join('');
    return `
      <form class="prompt-template-form" data-role="template-form">
        <div class="prompt-template-form-grid">
          <div class="prompt-template-fields">
            <label>模板名称<input name="name" value="${escapeHtml(values.name)}" maxlength="${MAX_TEMPLATE_NAME_LENGTH}" placeholder="请输入模板名称" />${error('name')}</label>
            <label>所属分组<div class="prompt-template-group-select"><input type="hidden" name="groupId" value="${escapeHtml(group?.id || '')}" /><button class="prompt-template-group-trigger" type="button" data-action="toggle-template-group" aria-expanded="false"><span>${escapeHtml(group?.name || '未分组')}</span><span class="prompt-template-group-chevron" aria-hidden="true"></span></button><div class="prompt-template-group-menu" hidden>${groupOptions}</div></div>${error('groupId')}</label>
          </div>
          <fieldset class="prompt-template-image-field${this.ui.imageDragging ? ' is-dragging' : ''}" data-role="template-image-dropzone">
            <legend>上传图片（选填）</legend>
            <div class="prompt-template-image-controls">
              ${this.ui.imageDragging ? '<span class="prompt-template-drop-hint">松开上传图片</span>' : ''}
              <div class="prompt-template-image-box-wrap">
                <button class="prompt-template-image-box" type="button" data-action="choose-template-image"${this.ui.imageLoading ? ' disabled' : ''}>${imagePreview}</button>
                ${values.image ? `<button class="prompt-image-remove" type="button" data-action="remove-template-image" aria-label="删除模板图片">${this.icon('close')}</button>` : ''}
              </div>
              <div class="prompt-template-image-actions">
                <button class="prompt-secondary-button" type="button" data-action="paste-template-image"${this.ui.imageLoading ? ' disabled' : ''}>${loadingText || '粘贴上传'}</button>
                <button class="prompt-secondary-button" type="button" data-action="choose-template-image"${this.ui.imageLoading ? ' disabled' : ''}>${loadingText || '文件上传'}</button>
              </div>
            </div>
            <input class="prompt-template-file-input" data-role="template-image-input" type="file" accept="image/*" />
            ${this.ui.imageError ? `<span class="prompt-field-error">${escapeHtml(this.ui.imageError)}</span>` : ''}
          </fieldset>
        </div>
        <label class="prompt-template-content-field">提示词内容<textarea name="content" placeholder="请输入提示词内容">${escapeHtml(values.content)}</textarea>${error('content')}</label>
        <div class="prompt-template-form-actions">
          <button class="prompt-secondary-button" type="button" data-action="cancel-template-form">取消</button>
          <button class="prompt-primary-button" type="submit">保存</button>
        </div>
      </form>
    `;
  }

  renderImageViewer() {
    const template = this.selectedTemplate();
    if (!template?.image) return '';
    return `
      <section class="prompt-template-image-viewer" role="dialog" aria-modal="true" aria-label="模板大图预览">
        <button class="prompt-template-image-viewer-backdrop" type="button" data-action="close-template-image" aria-label="关闭大图预览"></button>
        <div class="prompt-template-image-viewer-content">
          <img src="${escapeHtml(template.image)}" alt="${escapeHtml(template.name)} 模板大图" data-role="template-full-image" />
          <button class="prompt-icon-button prompt-template-image-viewer-close" type="button" data-action="close-template-image" aria-label="关闭大图预览">${this.icon('close')}</button>
        </div>
      </section>
    `;
  }

  openImageViewer(trigger) {
    if (!this.selectedTemplate()?.image) return;
    this.imageViewerTrigger = trigger;
    this.ui.imageViewerOpen = true;
    this.render();
    requestAnimationFrame(() => this.root.querySelector('.prompt-template-image-viewer-close')?.focus());
  }

  closeImageViewer({ failed = false } = {}) {
    this.ui.imageViewerOpen = false;
    this.render();
    const trigger = this.imageViewerTrigger;
    this.imageViewerTrigger = null;
    requestAnimationFrame(() => trigger?.focus());
    if (failed) this.showNotice('图片加载失败');
  }

  renderGroupDialog() {
    const counts = countTemplatesByGroup(this.state);
    const rows = [...this.state.groups].sort((a, b) => a.order - b.order).map((group) => {
      const editing = this.ui.editingGroupId === group.id;
      const renameFormId = `prompt-group-rename-${group.id}`;
      return `
        <div class="prompt-group-row" draggable="${group.isDefault ? 'false' : 'true'}" data-group-id="${escapeHtml(group.id)}">
          <div class="prompt-group-label">
            <span class="prompt-group-drag${group.isDefault ? ' is-disabled' : ''}" title="${group.isDefault ? '默认分组固定在首位' : '拖拽排序'}">${this.icon('sort')}</span>
            ${editing ? `<form id="${renameFormId}" data-role="rename-group-form" class="prompt-group-rename"><input name="name" value="${escapeHtml(group.name)}" maxlength="${MAX_GROUP_NAME_LENGTH}" aria-label="分组名称" /></form>` : `<span class="prompt-group-name">${escapeHtml(group.name)}</span>`}
            <span class="prompt-group-count">${counts.get(group.id) || 0}</span>
          </div>
          <div class="prompt-group-actions${editing ? ' prompt-group-edit-actions' : ''}">
            ${editing ? `
              <button class="prompt-inline-icon" type="submit" form="${renameFormId}" data-action="confirm-edit-group" aria-label="确认编辑分组" title="确认">${this.icon('check')}</button>
              <button class="prompt-inline-icon" type="button" data-action="cancel-edit-group" aria-label="取消编辑分组" title="取消">${this.icon('cancel')}</button>
              <button class="prompt-inline-icon" type="button" data-action="delete-group" data-group-id="${escapeHtml(group.id)}" aria-label="删除分组" title="删除" ${group.isDefault ? 'disabled' : ''}>${this.icon('delete')}</button>
            ` : `
              <button class="prompt-inline-icon" type="button" data-action="edit-group" data-group-id="${escapeHtml(group.id)}" aria-label="编辑分组" title="编辑" ${group.isDefault ? 'disabled' : ''}>${this.icon('edit')}</button>
              <button class="prompt-inline-icon" type="button" data-action="delete-group" data-group-id="${escapeHtml(group.id)}" aria-label="删除分组" title="删除" ${group.isDefault ? 'disabled' : ''}>${this.icon('delete')}</button>
            `}
          </div>
        </div>
      `;
    }).join('');
    return `
      <div class="prompt-layer-backdrop" data-action="close-groups"></div>
      <section class="prompt-group-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-group-title">
        <header class="prompt-template-header"><h2 id="prompt-group-title">管理分组</h2><button class="prompt-icon-button" type="button" data-action="close-groups" aria-label="关闭管理分组">${this.icon('close')}</button></header>
        <div class="prompt-group-body">
          <form class="prompt-add-group-form" data-role="add-group-form"><input name="name" maxlength="${MAX_GROUP_NAME_LENGTH}" placeholder="输入新分组名称" aria-label="新分组名称" /><button class="prompt-primary-button" type="submit">${this.icon('add')}新增分组</button></form>
          <div class="prompt-group-list">${rows}</div>
        </div>
        <footer class="prompt-group-footer"><button class="prompt-primary-button" type="button" data-action="close-groups">完成</button></footer>
      </section>
    `;
  }

  renderDeleteConfirmation() {
    const confirmation = this.ui.confirmation;
    if (!confirmation) return '';
    const style = `left:${confirmation.anchor.left}px;top:${confirmation.anchor.top}px`;
    const placementClass = confirmation.anchor.placement === 'above' ? ' is-above' : '';
    if (confirmation.type === 'delete-template') {
      const template = this.state.templates.find((item) => item.id === confirmation.templateId);
      return `
        <section class="prompt-delete-popover${placementClass}" style="${style}" role="alertdialog" aria-labelledby="prompt-confirm-title">
          <h3 id="prompt-confirm-title">删除“${escapeHtml(template?.name || '')}”模板</h3>
          <p>删除后无法恢复。</p>
          <div class="prompt-confirm-actions">
            <button class="prompt-danger-button" type="button" data-action="confirm-delete-template">删除模板</button>
            <button class="prompt-secondary-button" type="button" data-action="cancel-delete-confirmation">取消</button>
          </div>
        </section>
      `;
    }
    const group = this.state.groups.find((item) => item.id === confirmation.groupId);
    const targetGroup = this.state.groups.find((item) => item.id !== confirmation.groupId);
    const count = this.state.templates.filter((template) => template.groupId === confirmation.groupId).length;
    const strategy = confirmation.strategy || (count ? 'delete-templates' : 'delete-empty');
    return `
      <section class="prompt-delete-popover${count ? ' is-group-choice' : ''}${placementClass}" style="${style}" role="alertdialog" aria-labelledby="prompt-confirm-title">
        <h3 id="prompt-confirm-title">删除“${escapeHtml(group?.name || '')}”分组</h3>
        ${count ? `
          <fieldset class="prompt-delete-options">
            <label class="prompt-delete-option">
              <input class="prompt-radio-input" type="radio" name="delete-group-strategy" data-role="delete-group-strategy" value="delete-templates"${strategy === 'delete-templates' ? ' checked' : ''} />
              <span class="prompt-radio-control" aria-hidden="true"></span>
              <span>删除分组及模板</span>
            </label>
            <label class="prompt-delete-option">
              <input class="prompt-radio-input" type="radio" name="delete-group-strategy" data-role="delete-group-strategy" value="move-to-default"${strategy === 'move-to-default' ? ' checked' : ''} />
              <span class="prompt-radio-control" aria-hidden="true"></span>
              <span>仅删除分组，模板移动到“${escapeHtml(targetGroup?.name || '')}”分组</span>
            </label>
          </fieldset>
        ` : '<p>删除后无法恢复。</p>'}
        <div class="prompt-confirm-actions">
          <button class="prompt-danger-button" type="button" data-action="confirm-delete-group">删除</button>
          <button class="prompt-secondary-button" type="button" data-action="cancel-delete-confirmation">取消</button>
        </div>
      </section>
    `;
  }

  handleInput(event) {
    if (event.target.matches('[data-role="template-search"]')) {
      this.ui.query = event.target.value;
      this.ui.mode = 'detail';
      this.syncSelection();
      // [§5.7] 搜索时只更新模板列表，不重建整个 workspace（避免清空右侧正在编辑的表单）
      if (this.ui.viewMode === 'grid') {
        // 网格模式：替换整个网格（网格模式没有独立的表单区，可以全量替换）
        const workspace = this.root.querySelector('.prompt-template-workspace, .prompt-template-grid');
        if (!workspace) return;
        const gridScroll = workspace.matches('.prompt-template-grid') ? workspace.scrollTop : 0;
        workspace.outerHTML = this.renderWorkspace();
        this.root.querySelector('.prompt-template-grid')?.scrollTo(0, gridScroll);
      } else {
        // 列表模式：只替换左侧列表，保持右侧表单/详情区不变
        const list = this.root.querySelector('.prompt-template-list');
        if (!list) return;
        const listScroll = list.scrollTop;
        list.outerHTML = this.renderTemplateList();
        this.root.querySelector('.prompt-template-list')?.scrollTo(0, listScroll);
      }
      return;
    }
    if (event.target.closest?.('[data-role="template-form"]')) {
      this.updateTemplateDraftField(event.target.name, event.target.value);
    }
  }

  handleChange(event) {
    if (event.target.matches('[data-role="template-image-input"]')) {
      const [file] = event.target.files || [];
      event.target.value = '';
      if (file) this.setTemplateImageFromFile(file);
      return;
    }
    if (event.target.closest?.('[data-role="template-form"]')) {
      this.updateTemplateDraftField(event.target.name, event.target.value);
    }
    if (event.target.matches('[data-role="delete-group-strategy"]') && this.ui.confirmation?.type === 'delete-group') {
      this.ui.confirmation.strategy = event.target.value;
    }
  }

  handleTooltipEnter(event) {
    const trigger = event.target.closest?.('[data-tooltip]');
    if (trigger) this.showTooltip(trigger);
  }

  handleTooltipLeave(event) {
    const trigger = event.target.closest?.('[data-tooltip]');
    if (!trigger || trigger.contains(event.relatedTarget)) return;
    this.hideTooltip();
  }

  showTooltip(trigger) {
    const tooltip = this.root.querySelector('.prompt-template-tooltip-layer');
    if (!tooltip) return;
    const rect = trigger.getBoundingClientRect();
    tooltip.textContent = trigger.dataset.tooltip;
    tooltip.style.left = `${rect.left + rect.width / 2}px`;
    tooltip.style.top = `${rect.top - 8}px`;
    tooltip.classList.add('is-visible');
  }

  hideTooltip() {
    this.root.querySelector('.prompt-template-tooltip-layer')?.classList.remove('is-visible');
  }

  handleClick(event) {
    const button = event.target.closest('[data-action]');
    const insideConfirmation = event.target.closest('.prompt-delete-popover');
    const opensConfirmation = ['delete-template', 'delete-group'].includes(button?.dataset.action);
    if (this.ui.confirmation && !insideConfirmation && !opensConfirmation) {
      this.ui.confirmation = null;
      if (!button) return this.render();
    }
    const insideGroupSelect = event.target.closest('.prompt-template-group-select');
    if (!insideGroupSelect) {
      this.root.querySelectorAll('.prompt-template-group-menu:not([hidden])').forEach((menu) => {
        menu.hidden = true;
        menu.parentElement.querySelector('.prompt-template-group-trigger')?.setAttribute('aria-expanded', 'false');
      });
    }
    if (!button || button.disabled) return;
    const { action } = button.dataset;
    if (action === 'close-library') return this.close();
    if (action === 'toggle-template-view') {
      this.setViewMode(this.ui.viewMode === 'grid' ? 'list' : 'grid');
      return this.render();
    }
    if (action === 'back-to-grid') {
      this.ui.selectedTemplateId = null;
      return this.render();
    }
    if (action === 'scroll-categories') {
      this.scrollCategories(Number(button.dataset.direction));
      return;
    }
    if (action === 'select-category') {
      this.ui.groupId = button.dataset.groupId;
      this.pendingCategoryId = button.dataset.groupId;
      this.ui.mode = 'detail';
      this.ui.templateDraft = null;
    } else if (action === 'select-template') {
      this.ui.selectedTemplateId = button.dataset.templateId;
      this.ui.mode = 'detail';
      this.ui.templateDraft = null;
    } else if (action === 'new-template') {
      this.ui.mode = 'new';
      this.ui.editingTemplateId = null;
      this.ui.formErrors = {};
      this.ui.imageLoading = false;
      this.ui.imageError = '';
      this.ui.imageDragging = false;
      this.ui.templateDraft = this.createTemplateDraft();
    } else if (action === 'edit-template') {
      this.ui.mode = 'edit';
      this.ui.editingTemplateId = this.ui.selectedTemplateId;
      this.ui.formErrors = {};
      this.ui.imageLoading = false;
      this.ui.imageError = '';
      this.ui.imageDragging = false;
      this.ui.templateDraft = this.createTemplateDraft(this.selectedTemplate());
    } else if (action === 'cancel-template-form') {
      this.ui.mode = 'detail';
      this.ui.editingTemplateId = null;
      this.ui.formErrors = {};
      this.ui.templateDraft = null;
      this.ui.imageLoading = false;
      this.ui.imageError = '';
      this.ui.imageDragging = false;
    } else if (action === 'toggle-template-group') {
      const trigger = button;
      const menu = trigger.parentElement.querySelector('.prompt-template-group-menu');
      const open = menu.hidden;
      menu.hidden = !open;
      trigger.setAttribute('aria-expanded', String(open));
      return;
    } else if (action === 'select-template-group') {
      const select = button.closest('.prompt-template-group-select');
      const input = select.querySelector('input[name="groupId"]');
      const trigger = select.querySelector('.prompt-template-group-trigger');
      input.value = button.dataset.groupId;
      trigger.querySelector('span').textContent = button.querySelector('span').textContent;
      select.querySelectorAll('.prompt-template-group-option').forEach((option) => {
        const selected = option === button;
        option.classList.toggle('is-selected', selected);
        option.querySelector('.prompt-template-group-dot')?.classList.toggle('is-visible', selected);
      });
      select.querySelector('.prompt-template-group-menu').hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      return;
    } else if (action === 'choose-template-image') {
      this.root.querySelector('[data-role="template-image-input"]')?.click();
      return;
    } else if (action === 'remove-template-image') {
      if (this.ui.templateDraft) this.ui.templateDraft.image = '';
      this.ui.imageError = '';
    } else if (action === 'paste-template-image') {
      this.pasteTemplateImage();
      return;
    } else if (action === 'open-template-image') {
      this.openImageViewer(button);
      return;
    } else if (action === 'close-template-image') {
      this.closeImageViewer();
      return;
    } else if (action === 'copy-template') {
      event.stopPropagation();
      this.copyTemplateContent(button.dataset.templateId);
      return;
    } else if (action === 'delete-template') {
      this.requestDeleteTemplate(this.ui.selectedTemplateId, button);
    } else if (action === 'apply-template') {
      event.stopPropagation();
      this.applyTemplate(button.dataset.mode, button.dataset.templateId);
      return;
    } else if (action === 'open-groups') {
      this.ui.groupDialogOpen = true;
    } else if (action === 'close-groups') {
      this.ui.groupDialogOpen = false;
      this.ui.editingGroupId = null;
    } else if (action === 'edit-group') {
      this.ui.editingGroupId = button.dataset.groupId;
    } else if (action === 'confirm-edit-group') {
      return;
    } else if (action === 'cancel-edit-group') {
      this.ui.editingGroupId = null;
    } else if (action === 'delete-group') {
      this.requestDeleteGroup(button.dataset.groupId, button);
    } else if (action === 'cancel-delete-confirmation') {
      this.ui.confirmation = null;
    } else if (action === 'confirm-delete-template') {
      this.confirmDeleteTemplate();
      return;
    } else if (action === 'confirm-delete-group') {
      this.confirmDeleteGroup();
    }
    this.render();
  }

  handleSubmit(event) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    if (form.matches('[data-role="template-form"]')) {
      const input = {
        name: data.get('name'),
        groupId: data.get('groupId'),
        content: data.get('content'),
        image: this.ui.templateDraft?.image || '',
      };
      this.ui.templateDraft = { ...input };
      this.ui.formErrors = validateTemplateInput(input);
      if (Object.keys(this.ui.formErrors).length) return this.render();
      if (this.ui.mode === 'edit') input.id = this.ui.editingTemplateId;
      const saved = saveTemplate(this.state, input);
      this.persistState();
      this.ui.selectedTemplateId = saved.id;
      this.ui.mode = 'detail';
      this.showNotice(this.ui.editingTemplateId ? '模板已更新' : '模板已新增');
      this.ui.editingTemplateId = null;
      this.ui.templateDraft = null;
    } else if (form.matches('[data-role="add-group-form"]')) {
      try {
        const group = addGroup(this.state, data.get('name'));
        this.persistState();
        this.pendingCategoryId = group.id;
        this.showNotice('分组已新增');
      } catch (error) {
        this.showNotice(error.message);
      }
      return;
    } else if (form.matches('[data-role="rename-group-form"]')) {
      try {
        const row = form.closest('[data-group-id]');
        renameGroup(this.state, row.dataset.groupId, data.get('name'));
        this.persistState();
        this.ui.editingGroupId = null;
        this.showNotice('分组已更新');
      } catch (error) {
        this.showNotice(error.message);
      }
      return;
    }
    this.render();
  }

  applyTemplate(mode, templateId = this.ui.selectedTemplateId) {
    const template = this.state.templates.find((item) => item.id === templateId);
    const nodeId = this.target?.nodeId;
    if (!template || nodeId == null) {
      this.showNotice('目标文本节点不存在');
      return;
    }
    // 先解除模板库自身的 inert，目标编辑器才能接收原生编辑事务。
    this.focusTrap?.release();
    this.focusTrap = null;
    let applied = false;
    try {
      applied = this.onApplyPrompt({ nodeId, content: template.content, mode }) !== false;
    } catch (error) {
      console.warn('模板应用失败：', error);
    } finally {
      if (!applied) {
        this.showNotice('目标文本节点不存在');
        this.focusTrap = trapFocus(this.root, { restoreFocus: false });
      }
    }
    if (applied) this.close({ restoreFocus: false });
  }

  requestDeleteTemplate(templateId, trigger) {
    this.ui.confirmation = {
      type: 'delete-template',
      templateId,
      anchor: getConfirmationAnchor(trigger, 280, 190),
    };
  }

  confirmDeleteTemplate() {
    const templateId = this.ui.confirmation?.templateId;
    if (!templateId) return;
    deleteTemplate(this.state, templateId);
    this.persistState();
    this.ui.confirmation = null;
    this.showNotice('模板已删除');
  }

  requestDeleteGroup(groupId, trigger) {
    if (this.state.groups.length <= 1) return this.showNotice('至少保留一个分组');
    const count = this.state.templates.filter((template) => template.groupId === groupId).length;
    this.ui.confirmation = {
      type: 'delete-group',
      groupId,
      strategy: count ? 'delete-templates' : 'delete-empty',
      anchor: getConfirmationAnchor(trigger, count ? 360 : 280, count ? 220 : 190),
    };
  }

  confirmDeleteGroup(strategy = this.ui.confirmation?.strategy) {
    const groupId = this.ui.confirmation?.groupId;
    if (!groupId) return;
    try {
      deleteGroup(this.state, groupId, strategy === 'delete-empty' ? undefined : strategy);
    } catch (error) {
      return this.showNotice(error.message);
    }
    this.persistState();
    if (this.ui.groupId === groupId) this.ui.groupId = 'all';
    if (this.ui.editingGroupId === groupId) this.ui.editingGroupId = null;
    this.ui.confirmation = null;
    const notice = strategy === 'delete-templates'
      ? '分组及模板已删除'
      : strategy === 'move-to-default'
        ? '模板已移入其他分组'
        : '分组已删除';
    this.showNotice(notice);
  }

  handleDragStart(event) {
    const row = event.target.closest('[data-group-id]');
    if (!row) return;
    const group = this.state.groups.find((item) => item.id === row.dataset.groupId);
    if (group?.isDefault) return event.preventDefault();
    this.draggedGroupId = row.dataset.groupId;
    row.classList.add('is-dragging');
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer?.setData('text/plain', this.draggedGroupId);
  }

  clearGroupDropIndicator() {
    this.root.querySelectorAll('.prompt-group-row').forEach((row) => {
      row.classList.remove('is-drop-before', 'is-drop-after', 'is-drag-preview');
      row.style.transform = '';
    });
  }

  previewGroupDrop(event) {
    const list = this.root.querySelector('.prompt-group-list');
    const source = list?.querySelector('.prompt-group-row.is-dragging');
    if (!source || !list.contains(event.target)) return null;
    const rows = [...list.children];
    const sourceIndex = rows.indexOf(source);
    const baseTop = source.getBoundingClientRect().top - source.offsetTop;
    const before = rows.findIndex((row) => event.clientY < baseTop + row.offsetTop + row.offsetHeight / 2);
    const insertion = Math.max(1, before < 0 ? rows.length : before);
    const destination = insertion - Number(sourceIndex < insertion);
    const gap = rows[1].offsetTop - rows[0].offsetTop - rows[0].offsetHeight;
    const shift = source.offsetHeight + gap;
    rows.forEach((row, index) => {
      row.classList.toggle('is-drag-preview', index !== sourceIndex);
      row.classList.remove('is-drop-before', 'is-drop-after');
      row.style.transform = index > sourceIndex && index <= destination ? `translateY(-${shift}px)`
        : index >= destination && index < sourceIndex ? `translateY(${shift}px)` : '';
    });
    (rows[insertion] || rows.at(-1)).classList.add(insertion < rows.length ? 'is-drop-before' : 'is-drop-after');
    return destination;
  }

  handleDragEnd() {
    this.draggedGroupId = null;
    this.clearGroupDropIndicator();
    this.root.querySelectorAll('.prompt-group-row.is-dragging').forEach((row) => row.classList.remove('is-dragging'));
  }

  imageDropZone(event) {
    return event.target.closest?.('[data-role="template-image-dropzone"]')
      || (event.target.matches?.('[data-role="template-image-dropzone"]') ? event.target : null);
  }

  handleImageDragEnter(event) {
    if (!this.imageDropZone(event) || ![...(event.dataTransfer?.types || [])].includes('Files')) return;
    event.preventDefault();
    if (!this.ui.imageDragging) {
      this.ui.imageDragging = true;
      this.render();
    }
  }

  handleDragOver(event) {
    if (this.imageDropZone(event) && [...(event.dataTransfer?.types || [])].includes('Files')) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      return;
    }
    if (!this.draggedGroupId) return;
    if (this.previewGroupDrop(event) === null) return this.clearGroupDropIndicator();
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  handleImageDragLeave(event) {
    const zone = this.imageDropZone(event);
    if (!zone || zone.contains?.(event.relatedTarget)) return;
    this.ui.imageDragging = false;
    this.render();
  }

  handleDragLeave(event) {
    this.handleImageDragLeave(event);
    const list = this.root.querySelector?.('.prompt-group-list');
    if (this.draggedGroupId && list && !list.contains(event.relatedTarget)) this.clearGroupDropIndicator();
  }

  handleImageDrop(event) {
    if (!this.imageDropZone(event)) return false;
    event.preventDefault();
    this.ui.imageDragging = false;
    const [file] = event.dataTransfer?.files || [];
    if (file) this.setTemplateImageFromFile(file);
    else this.render();
    return true;
  }

  handleDrop(event) {
    if (this.handleImageDrop(event)) return;
    if (!this.draggedGroupId) return;
    const destination = this.previewGroupDrop(event);
    if (destination === null) return this.handleDragEnd();
    event.preventDefault();
    const ordered = [...this.state.groups].sort((a, b) => a.order - b.order).map((group) => group.id);
    const sourceIndex = ordered.indexOf(this.draggedGroupId);
    if (destination !== sourceIndex) {
      ordered.splice(sourceIndex, 1);
      ordered.splice(destination, 0, this.draggedGroupId);
      reorderGroups(this.state, ordered);
      this.persistState();
    }
    this.handleDragEnd();
    if (destination !== sourceIndex) this.render();
  }

  handleKeydown(event) {
    // [7.6 / WCAG 2.1.1 A + 4.1.2 A] 本组件有两处自建 `role="button" tabindex="0"` 的 div
    // （模板卡片 / 模板正文），此前只处理 Escape —— 键盘用户能聚焦、读屏会播报「按钮」，
    // 但按 Enter/Space 毫无反应，比不可聚焦更迷惑。这里把 Enter/Space 映射为 click，
    // 与原生按钮行为对齐。
    // 只认「焦点元素自身」就是该 role=button 的情况（用 getAttribute 而非 closest），
    // 避免卡片内部嵌套的原生按钮被祖先卡片抢走激活。
    if (event.key === 'Enter' || event.key === ' ') {
      const target = event.target;
      const isSelfRoleButton = target?.getAttribute?.('role') === 'button' && target.hasAttribute('tabindex');
      if (isSelfRoleButton && this.root.contains(target)) {
        event.preventDefault();
        target.click();
        return;
      }
    }
    if (event.key !== 'Escape' || !this.root.classList.contains('is-open')) return;
    if (this.ui.imageViewerOpen) {
      this.closeImageViewer();
      return;
    }
    if (this.ui.confirmation) {
      this.ui.confirmation = null;
      this.render();
    } else if (this.ui.groupDialogOpen) {
      this.ui.groupDialogOpen = false;
      this.render();
    } else {
      this.close();
    }
  }
}
