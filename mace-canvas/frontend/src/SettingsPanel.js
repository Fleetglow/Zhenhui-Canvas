const SETTINGS = {
  loadRecent: ['mace-load-recent-project', true],
  preserveConnections: ['mace-copy-preserve-connections', true],
  showGenerationTime: ['mace-show-generation-time', true],
  wheelZoom: ['mace-wheel-zoom', true],
  xDelete: ['mace-x-delete', false],
  outputToPreview: ['mace-output-to-preview', false],
};

function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function defaultApiSettings() {
  return {
    activePlatformId: 'plato-ai',
    platforms: [
      { id: '63355', name: '63355', baseURL: 'https://', imageModels: [], textModels: [] },
      { id: 'plato-ai', name: '柏拉图AI', baseURL: 'https://', imageModels: ['gpt-image-2', 'gpt-image-gemini-3-flash'], textModels: ['gpt-5.5', 'deepseek-v3.2'] },
      { id: 'apikui', name: 'APIkui', baseURL: 'https://', imageModels: [], textModels: [] },
    ],
  };
}

export function readSetting(name) {
  const [key, fallback] = SETTINGS[name] || [];
  if (!key) return false;
  const stored = localStorage.getItem(key);
  return stored == null ? fallback : stored === '1';
}

function writeSetting(name, value) {
  localStorage.setItem(SETTINGS[name][0], value ? '1' : '0');
}

export class SettingsPanel {
  constructor({ icons, onChange, onApiSettingsChange }) {
    this.icons = icons;
    this.onChange = onChange;
    this.onApiSettingsChange = onApiSettingsChange;
    this.page = 'general';
    this.sponsorOpen = false;
    this.apiTab = 'generate';
    this.apiSettings = defaultApiSettings();
    this.apiLoaded = false;
    this.apiNotice = '';
    this.apiSaveVersion = 0;
    this.apiSaveQueue = Promise.resolve();
    this.deleteConfirmation = null;
    this.draggedPlatformId = null;
    this.root = document.createElement('div');
    this.root.className = 'settings-root';
    document.body.appendChild(this.root);
    this.root.addEventListener('click', (event) => this.handleClick(event));
    this.root.addEventListener('change', (event) => this.handleChange(event));
    this.root.addEventListener('input', (event) => this.handleInput(event));
    this.root.addEventListener('dragstart', (event) => this.handleDragStart(event));
    this.root.addEventListener('dragover', (event) => this.handleDragOver(event));
    this.root.addEventListener('drop', (event) => this.handleDrop(event));
    this.root.addEventListener('dragend', () => this.clearPlatformDrag());
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.root.classList.contains('is-open')) return;
      if (this.sponsorOpen) {
        this.sponsorOpen = false;
        this.render();
      } else if (this.deleteConfirmation) {
        this.deleteConfirmation = null;
        this.render();
      } else {
        this.close();
      }
    });
    this.render();
    this.loadApiSettings();
  }

  icon(name) {
    const source = this.icons[name];
    if (!source) return '';
    const svg = name === 'logo' ? source : source
      .replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"')
      .replace(/(fill|stroke)="#(?:1C2024|FCFCFD)"/gi, '$1="currentColor"');
    return `<span class="settings-icon">${svg}</span>`;
  }

  activePlatform() {
    return this.apiSettings.platforms.find((platform) => platform.id === this.apiSettings.activePlatformId)
      || this.apiSettings.platforms[0]
      || null;
  }

  apiSettingsSnapshot() {
    return {
      activePlatformId: this.apiSettings.activePlatformId,
      platforms: this.apiSettings.platforms.map(({ id, name, imageModels, textModels }) => ({
        id,
        name,
        imageModels: [...(imageModels || [])],
        textModels: [...(textModels || [])],
      })),
    };
  }

  notifyApiSettingsChange(changed = false) {
    if (changed) this.apiSaveVersion += 1;
    this.onApiSettingsChange?.(this.apiSettingsSnapshot());
  }

  async loadApiSettings() {
    const version = this.apiSaveVersion;
    try {
      const response = await fetch('/api/settings');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const settings = await response.json();
      if (version !== this.apiSaveVersion) return;
      settings.platforms = (settings.platforms || []).map((platform) => ({ ...platform, apiKey: '' }));
      this.apiSettings = settings.platforms.length ? settings : defaultApiSettings();
      this.apiLoaded = true;
      this.apiNotice = '';
      this.notifyApiSettingsChange();
      if (this.root.classList.contains('is-open') && this.page === 'api') this.render();
    } catch (error) {
      if (version !== this.apiSaveVersion) return;
      this.apiNotice = `配置读取失败：${error.message}`;
      if (this.root.classList.contains('is-open') && this.page === 'api') this.render();
    }
  }

  saveApiSettings() {
    const version = ++this.apiSaveVersion;
    const payload = {
      activePlatformId: this.apiSettings.activePlatformId,
      platforms: this.apiSettings.platforms.map(({ hasApiKey, apiKeyMask, ...platform }) => platform),
    };
    const save = async () => {
      try {
        const response = await fetch('/api/settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const settings = await response.json();
        if (version !== this.apiSaveVersion) return;
        settings.platforms = (settings.platforms || []).map((platform) => ({ ...platform, apiKey: '' }));
        this.apiSettings = settings;
        this.apiNotice = '已保存';
      } catch (error) {
        if (version !== this.apiSaveVersion) return;
        this.apiNotice = `保存失败：${error.message}`;
      }
      this.notifyApiSettingsChange();
      this.render();
    };
    this.apiSaveQueue = this.apiSaveQueue.then(save, save);
    return this.apiSaveQueue;
  }

  open(trigger) {
    this.returnFocus = trigger || document.activeElement;
    this.render();
    this.root.classList.add('is-open');
    this.root.querySelector('.settings-close')?.focus();
  }

  close() {
    this.sponsorOpen = false;
    this.deleteConfirmation = null;
    this.root.classList.remove('is-open');
    this.returnFocus?.focus?.();
  }

  async handleClick(event) {
    const target = event.target.closest('[data-action]');
    const insideConfirmation = event.target.closest('.settings-delete-popover');
    const opensConfirmation = target?.dataset.action === 'delete-platform';
    if (this.deleteConfirmation && !insideConfirmation && !opensConfirmation) {
      this.deleteConfirmation = null;
      if (!target) {
        this.render();
        return;
      }
    }
    if (!target) return;
    if (target.dataset.action === 'close' || target.dataset.action === 'backdrop') this.close();
    if (target.dataset.action === 'sponsor') {
      this.sponsorOpen = true;
      this.render();
    }
    if (target.dataset.action === 'close-sponsor') {
      this.sponsorOpen = false;
      this.render();
    }
    if (target.dataset.action === 'close-sponsor-backdrop' && event.target === target) {
      this.sponsorOpen = false;
      this.render();
    }
    if (target.dataset.action === 'page') {
      this.page = target.dataset.page;
      this.render();
    }
    if (target.dataset.action === 'api-tab') {
      this.apiTab = target.dataset.tab;
      this.render();
    }
    if (target.dataset.action === 'select-platform') {
      this.apiSettings.activePlatformId = target.dataset.platformId;
      this.apiNotice = '';
      this.notifyApiSettingsChange(true);
      this.render();
    }
    if (target.dataset.action === 'add-platform') {
      const id = `platform-${Date.now()}`;
      this.apiSettings.platforms.push({ id, name: '新API', baseURL: 'https://', apiKey: '', imageModels: [], textModels: [] });
      this.apiSettings.activePlatformId = id;
      this.apiNotice = '';
      this.notifyApiSettingsChange(true);
      this.render();
      this.root.querySelector('[data-field="name"]')?.select();
    }
    if (target.dataset.action === 'delete-platform') {
      const platform = this.activePlatform();
      if (!platform) return;
      this.deleteConfirmation = { platformId: platform.id, anchor: this.getConfirmationAnchor(target) };
      this.render();
      return;
    }
    if (target.dataset.action === 'cancel-delete-platform') {
      this.deleteConfirmation = null;
      this.render();
      return;
    }
    if (target.dataset.action === 'confirm-delete-platform') {
      await this.confirmDeletePlatform();
      return;
    }
    if (target.dataset.action === 'save-platform') await this.saveApiSettings();
    if (target.dataset.action === 'add-model') {
      const platform = this.activePlatform();
      const key = target.dataset.modelType === 'image' ? 'imageModels' : 'textModels';
      if (!platform) return;
      platform[key].push('');
      this.notifyApiSettingsChange(true);
      this.render();
      // 聚焦到新添加的输入框
      requestAnimationFrame(() => {
        const inputs = this.root.querySelectorAll(`input[data-model-input][data-model-type="${target.dataset.modelType}"]`);
        inputs[inputs.length - 1]?.focus();
      });
    }
    if (target.dataset.action === 'fetch-models') {
      await this.fetchModels(target);
      return;
    }
    if (target.dataset.action === 'clear-models') {
      const platform = this.activePlatform();
      const key = target.dataset.modelType === 'image' ? 'imageModels' : 'textModels';
      if (!platform) return;
      platform[key] = [];
      this.notifyApiSettingsChange(true);
      this.render();
    }
    if (target.dataset.action === 'delete-model') {
      const platform = this.activePlatform();
      const key = target.dataset.modelType === 'image' ? 'imageModels' : 'textModels';
      if (!platform) return;
      platform[key].splice(Number(target.dataset.modelIndex), 1);
      this.notifyApiSettingsChange(true);
      this.render();
    }
  }

  handleChange(event) {
    const name = event.target.dataset.setting;
    if (!name) return;
    writeSetting(name, event.target.checked);
    this.onChange?.(name, event.target.checked);
  }

  handleInput(event) {
    const field = event.target.dataset.field;
    const platform = this.activePlatform();
    if (field && platform) {
      platform[field] = event.target.value;
      if (field === 'name') {
        const title = this.root.querySelector('.settings-api-heading h2');
        const active = this.root.querySelector('.settings-platform-item.is-active span');
        if (title) title.textContent = event.target.value || '新API';
        if (active) active.textContent = event.target.value || '新API';
        this.notifyApiSettingsChange(true);
      } else {
        this.apiSaveVersion += 1;
      }
      return;
    }
    const modelInput = event.target.dataset.modelInput !== undefined;
    if (modelInput && platform) {
      const type = event.target.dataset.modelType;
      const index = parseInt(event.target.dataset.modelIndex, 10);
      const key = type === 'image' ? 'imageModels' : 'textModels';
      if (platform[key] && platform[key][index] !== undefined) {
        platform[key][index] = event.target.value;
        this.apiSaveVersion += 1;
      }
    }
  }

  getConfirmationAnchor(trigger, width = 280, estimatedHeight = 156) {
    const rect = trigger.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(window.innerWidth - width - margin, Math.max(margin, rect.right - width));
    const placement = rect.bottom + margin + estimatedHeight > window.innerHeight && rect.top > estimatedHeight
      ? 'above'
      : 'below';
    return { left, top: placement === 'above' ? rect.top - margin : rect.bottom + margin, placement };
  }

  async confirmDeletePlatform() {
    const platformId = this.deleteConfirmation?.platformId;
    if (!platformId || this.apiSettings.platforms.length <= 1) return;
    this.apiSettings.platforms = this.apiSettings.platforms.filter((item) => item.id !== platformId);
    this.apiSettings.activePlatformId = this.apiSettings.platforms[0]?.id || '';
    this.deleteConfirmation = null;
    this.notifyApiSettingsChange(true);
    await this.saveApiSettings();
  }

  async fetchModels(button) {
    const platform = this.activePlatform();
    if (!platform) return;
    
    button.disabled = true;
    const originalText = button.innerHTML;
    button.innerHTML = `${this.icon('settings-pull-models')}拉取中...`;
    
    try {
      const response = await fetch(`/api/settings/platforms/${encodeURIComponent(platform.id)}/fetch-models`);
      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.detail || '拉取失败');
      }
      
      button.innerHTML = originalText;
      button.disabled = false;
      
      // 获取所有拉取到的模型（不管是否已存在）
      const allModels = [
        ...(data.imageModels || []).map(name => ({ name, type: 'image' })),
        ...(data.textModels || []).map(name => ({ name, type: 'text' }))
      ];
      
      // 总是显示弹窗
      this.showModelSelector(allModels);
      
    } catch (error) {
      console.error('拉取模型失败:', error);
      button.innerHTML = `${this.icon('settings-pull-models')}拉取失败`;
      setTimeout(() => {
        button.innerHTML = originalText;
        button.disabled = false;
      }, 2000);
    }
  }

  showModelSelector(allModels) {
    const platform = this.activePlatform();
    if (!platform) return;
    
    // 初始化弹窗状态
    this.modelSelector = {
      allModels,
      searchQuery: '',
      filterType: 'all', // 'all', 'image', 'text'
      selectedModels: new Set(),
    };
    
    // 标记已存在的模型
    const existingImageModels = new Set(platform.imageModels || []);
    const existingTextModels = new Set(platform.textModels || []);
    
    this.modelSelector.allModels.forEach(model => {
      const isExisting = model.type === 'image' 
        ? existingImageModels.has(model.name)
        : existingTextModels.has(model.name);
      model.isExisting = isExisting;
    });
    
    // 渲染弹窗
    this.renderModelSelector();
  }

  renderModelSelector() {
    if (!this.modelSelector) return;
    
    const { allModels, searchQuery, filterType, selectedModels } = this.modelSelector;
    
    // 过滤模型
    let filteredModels = allModels;
    
    // 按类型筛选
    if (filterType !== 'all') {
      filteredModels = filteredModels.filter(m => m.type === filterType);
    }
    
    // 按搜索关键词筛选
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      filteredModels = filteredModels.filter(m => m.name.toLowerCase().includes(query));
    }
    
    // 检查是否全选
    const allSelected = filteredModels.length > 0 && filteredModels.every(m => selectedModels.has(m.name));
    
    // 构建弹窗HTML
    const modelItem = (model) => {
      const isChecked = selectedModels.has(model.name);
      const label = model.isExisting ? `${model.name} (已添加)` : model.name;
      return `<div class="model-selector-item${isChecked ? ' is-checked' : ''}" data-model-name="${escapeHtml(model.name)}">
        <div class="model-selector-checkbox">
          <svg viewBox="0 0 16 16" fill="none"><path d="M13.5 4.5L6 12L2.5 8.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <span class="model-selector-label">${escapeHtml(label)}</span>
      </div>`;
    };
    
    const html = `<div class="model-selector-backdrop" data-action="close-model-selector-backdrop">
      <div class="model-selector-dialog">
        <header class="model-selector-header">
          <div class="model-selector-title">
            <h2>从上游拉取的模型</h2>
            <p>共 ${allModels.length} 个模型</p>
          </div>
          <button class="model-selector-close" data-action="close-model-selector" aria-label="关闭">
            <svg viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </header>
        <div class="model-selector-toolbar">
          <div class="model-selector-search">
            <svg viewBox="0 0 16 16" fill="none"><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.5"/><path d="M10 10l3.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
            <input type="text" placeholder="搜索模型..." data-action="search-models" value="${escapeHtml(searchQuery)}">
          </div>
          <div class="model-selector-filters">
            <button class="model-selector-filter${filterType === 'all' ? ' is-active' : ''}" data-action="filter-models" data-filter="all">全部</button>
            <button class="model-selector-filter${filterType === 'image' ? ' is-active' : ''}" data-action="filter-models" data-filter="image">图像</button>
            <button class="model-selector-filter${filterType === 'text' ? ' is-active' : ''}" data-action="filter-models" data-filter="text">文本</button>
          </div>
        </div>
        <div class="model-selector-body">
          <div class="model-selector-list">
            ${filteredModels.length > 0 ? `
              <div class="model-selector-item is-select-all${allSelected ? ' is-checked' : ''}" data-action="toggle-all-models">
                <div class="model-selector-checkbox">
                  <svg viewBox="0 0 16 16" fill="none"><path d="M13.5 4.5L6 12L2.5 8.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </div>
                <span class="model-selector-label">全选</span>
              </div>
              ${filteredModels.map(modelItem).join('')}
            ` : '<div class="model-selector-empty">未找到匹配的模型</div>'}
          </div>
        </div>
        <footer class="model-selector-footer">
          <span class="model-selector-status">已选择 ${selectedModels.size} 个模型</span>
          <div class="model-selector-actions">
            <button class="model-selector-cancel" data-action="close-model-selector">取消</button>
            <button class="model-selector-apply" data-action="apply-models" ${selectedModels.size === 0 ? 'disabled' : ''}>应用到模型列表</button>
          </div>
        </footer>
      </div>
    </div>`;
    
    // 移除旧弹窗
    const oldDialog = document.querySelector('.model-selector-backdrop');
    if (oldDialog) oldDialog.remove();
    
    // 插入新弹窗
    document.body.insertAdjacentHTML('beforeend', html);
    
    // 绑定事件
    const backdrop = document.querySelector('.model-selector-backdrop');
    if (!backdrop) return;
    
    backdrop.addEventListener('click', (e) => {
      const target = e.target.closest('[data-action]');
      if (!target) {
        // 点击模型项
        const item = e.target.closest('.model-selector-item:not(.is-select-all)');
        if (item) {
          const modelName = item.dataset.modelName;
          if (selectedModels.has(modelName)) {
            selectedModels.delete(modelName);
          } else {
            selectedModels.add(modelName);
          }
          this.renderModelSelector();
        }
        return;
      }
      
      const action = target.dataset.action;
      
      if (action === 'close-model-selector' || (action === 'close-model-selector-backdrop' && e.target === target)) {
        this.modelSelector = null;
        backdrop.remove();
      } else if (action === 'toggle-all-models') {
        const filteredModels = this.getFilteredModels();
        const allSelected = filteredModels.every(m => selectedModels.has(m.name));
        if (allSelected) {
          filteredModels.forEach(m => selectedModels.delete(m.name));
        } else {
          filteredModels.forEach(m => selectedModels.add(m.name));
        }
        this.renderModelSelector();
      } else if (action === 'filter-models') {
        this.modelSelector.filterType = target.dataset.filter;
        this.renderModelSelector();
      } else if (action === 'apply-models') {
        this.applySelectedModels();
      }
    });
    
    backdrop.querySelector('[data-action="search-models"]')?.addEventListener('input', (e) => {
      this.modelSelector.searchQuery = e.target.value;
      this.renderModelSelector();
    });
  }

  getFilteredModels() {
    const { allModels, searchQuery, filterType } = this.modelSelector;
    let filtered = allModels;
    
    if (filterType !== 'all') {
      filtered = filtered.filter(m => m.type === filterType);
    }
    
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(m => m.name.toLowerCase().includes(query));
    }
    
    return filtered;
  }

  async applySelectedModels() {
    const platform = this.activePlatform();
    if (!platform || !this.modelSelector) return;
    
    const { allModels, selectedModels } = this.modelSelector;
    
    // 将选中的模型添加到平台配置
    const modelsToAdd = allModels.filter(m => selectedModels.has(m.name));
    
    for (const model of modelsToAdd) {
      const key = model.type === 'image' ? 'imageModels' : 'textModels';
      platform[key] = platform[key] || [];
      if (!platform[key].includes(model.name)) {
        platform[key].push(model.name);
      }
    }
    
    // 关闭弹窗
    this.modelSelector = null;
    document.querySelector('.model-selector-backdrop')?.remove();
    
    // 保存并刷新
    this.notifyApiSettingsChange(true);
    await this.saveApiSettings();
  }

  handleDragStart(event) {
    const handle = event.target.closest('.settings-platform-drag');
    if (!handle) return;
    this.draggedPlatformId = handle.dataset.platformId;
    event.dataTransfer?.setData('text/plain', this.draggedPlatformId);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    handle.closest('.settings-platform-item')?.classList.add('is-dragging');
  }

  handleDragOver(event) {
    const row = event.target.closest('.settings-platform-item');
    if (!row || !this.draggedPlatformId || row.dataset.platformId === this.draggedPlatformId) return;
    event.preventDefault();
    this.root.querySelectorAll('.settings-platform-item.is-drop-target').forEach((item) => item.classList.remove('is-drop-target'));
    row.classList.add('is-drop-target');
  }

  async handleDrop(event) {
    const row = event.target.closest('.settings-platform-item');
    if (!row || !this.draggedPlatformId || row.dataset.platformId === this.draggedPlatformId) return this.clearPlatformDrag();
    event.preventDefault();
    const platforms = this.apiSettings.platforms;
    const sourceIndex = platforms.findIndex((item) => item.id === this.draggedPlatformId);
    const targetIndex = platforms.findIndex((item) => item.id === row.dataset.platformId);
    if (sourceIndex < 0 || targetIndex < 0) return this.clearPlatformDrag();
    const [platform] = platforms.splice(sourceIndex, 1);
    platforms.splice(targetIndex, 0, platform);
    this.clearPlatformDrag();
    this.notifyApiSettingsChange(true);
    await this.saveApiSettings();
  }

  clearPlatformDrag() {
    this.draggedPlatformId = null;
    this.root.querySelectorAll('.settings-platform-item.is-dragging, .settings-platform-item.is-drop-target')
      .forEach((item) => item.classList.remove('is-dragging', 'is-drop-target'));
  }

  switchRow(name, title, description) {
    return `<label class="settings-option"><span><strong>${title}</strong><small>${description}</small></span><input type="checkbox" data-setting="${name}" ${readSetting(name) ? 'checked' : ''}><i></i></label>`;
  }

  renderGeneral() {
    return `<div class="settings-general-grid">
      ${this.switchRow('loadRecent', '启动时加载最近画布', '启动应用后，会加载并打开最近打开的画布')}
      ${this.switchRow('preserveConnections', '复制节点时保持连线', '开启后，复制节点时会自动保持连线')}
      ${this.switchRow('showGenerationTime', '显示图片生成时间', '开启后，图片右上角常驻显示生成时间')}
      ${this.switchRow('wheelZoom', '鼠标滚轮缩放', '关闭后，滚轮改为上下滚动画布')}
      ${this.switchRow('xDelete', 'X键删除节点', 'Blender玩家狂喜，选中节点后按X键可删除')}
      ${this.switchRow('outputToPreview', '输出至预览', '开启后，点击生成时会自动创建或复用“预览”节点')}
    </div>`;
  }

  renderApi() {
    const active = this.activePlatform();
    if (!active) return '<div class="settings-api-page"></div>';
    const platform = (item) => `<button class="settings-platform-item${item.id === active.id ? ' is-active' : ''}" data-action="select-platform" data-platform-id="${escapeHtml(item.id)}"><i class="settings-platform-drag" draggable="true" data-platform-id="${escapeHtml(item.id)}" title="拖拽排序" aria-hidden="true"></i><span>${escapeHtml(item.name)}</span></button>`;
    const model = (name, type, index) => `<div class="settings-model-item"><input data-model-input data-model-type="${type}" data-model-index="${index}" value="${escapeHtml(name)}" placeholder="输入模型 ID"><button data-action="delete-model" data-model-type="${type}" data-model-index="${index}" aria-label="删除模型">${this.icon('template-delete')}</button></div>`;
    const modelCard = (title, type, models) => {
      const hasModels = models && models.length > 0;
      return `<section class="settings-api-card settings-model-card"><header><span>${title}</span><div class="settings-model-actions">${hasModels ? `<button class="settings-outline-button" data-action="clear-models" data-model-type="${type}">清空</button>` : ''}<button class="settings-outline-button" data-action="add-model" data-model-type="${type}"><b>＋</b>手动添加</button></div></header><div>${models.map((name, index) => model(name, type, index)).join('')}</div></section>`;
    };
    const apiKeyPlaceholder = active.apiKeyMask || (active.hasApiKey ? '已保存' : '请输入 API Key');
    return `<div class="settings-api-page">
      <div class="settings-tabs"><button class="${this.apiTab === 'generate' ? 'is-active' : ''}" data-action="api-tab" data-tab="generate">生成</button><button class="${this.apiTab === 'translate' ? 'is-active' : ''}" data-action="api-tab" data-tab="translate">翻译优化</button></div>
      <div class="settings-api-body">
        <aside class="settings-platforms">
          <header><span>平台列表</span><button data-action="add-platform" aria-label="新增平台">＋</button></header>
          <div>${this.apiSettings.platforms.map(platform).join('')}</div>
        </aside>
        <div class="settings-api-content">
          <section class="settings-api-card settings-api-heading">
            <div><h2>${escapeHtml(active.name)}</h2><p>配置基础信息、APIkey和可用模型${this.apiNotice ? ` · ${escapeHtml(this.apiNotice)}` : ''}</p></div>
            <div><button class="settings-outline-button" data-action="delete-platform" ${this.apiSettings.platforms.length <= 1 ? 'disabled' : ''}>${this.icon('template-delete')}删除</button><button class="settings-primary-button" data-action="save-platform">${this.icon('settings-data')}保存</button></div>
          </section>
          <section class="settings-api-card settings-api-fields">
            <label><span>平台名称</span><input data-field="name" value="${escapeHtml(active.name)}"></label>
            <label><span>请求地址</span><input data-field="baseURL" value="${escapeHtml(active.baseURL)}"></label>
            <label><span>API Key</span><input data-field="apiKey" type="password" value="${escapeHtml(active.apiKey || '')}" placeholder="${escapeHtml(apiKeyPlaceholder)}" autocomplete="new-password"></label>
          </section>
          <section class="settings-api-card settings-model-fetch">
            <div><strong>模型列表</strong><small>从上游自动拉取可用模型</small></div>
            <button class="settings-primary-button" data-action="fetch-models">${this.icon('settings-pull-models')}拉取模型</button>
          </section>
          ${modelCard('生图模型', 'image', active.imageModels || [])}
          ${modelCard('文本模型', 'text', active.textModels || [])}
        </div>
      </div>
    </div>`;
  }

  renderData() {
    return `<div class="settings-sections">
      <section class="settings-cache-card"><h3>资源缓存目录</h3><input value="C:\\Users\\Administrator\\AppData\\Roaming\\ZhenHui Canvas" disabled><div><button disabled>更换目录</button><button disabled>打开文件夹</button></div></section>
      <section><h3>导入导出</h3><div><button disabled>导出所有数据</button><button disabled>从ZIP导入数据</button></div></section>
      <section><h3>清除数据</h3><div><button class="is-danger" disabled>清除所有数据</button></div></section>
    </div>`;
  }

  renderAbout() {
    return `<div class="settings-about-page"><div class="settings-about">
      <span class="settings-logo">${this.icons.logo || ''}</span>
      <h2>甄绘画布 0.1.0</h2>
      <p class="settings-about-author">@Fleetglow</p>
      <p class="settings-about-description">本项目的成长离不开每一位用户的使用、反馈、贡献与支持，感谢一路有你。</p>
      <div class="settings-about-actions"><button class="settings-icon-button settings-update-button" disabled>${this.icon('generation-log')}<span>检查更新</span></button><button class="settings-icon-button settings-github-button" disabled>${this.icon('settings-github')}<span>GitHub</span></button><button class="settings-icon-button settings-sponsor-button" data-action="sponsor">${this.icon('settings-sponsor')}<span>赞助作者</span></button></div>
    </div></div>`;
  }

  renderDeleteConfirmation() {
    const confirmation = this.deleteConfirmation;
    if (!confirmation) return '';
    const platform = this.apiSettings.platforms.find((item) => item.id === confirmation.platformId);
    const placementClass = confirmation.anchor.placement === 'above' ? ' is-above' : '';
    return `<section class="settings-delete-popover${placementClass}" style="left:${confirmation.anchor.left}px;top:${confirmation.anchor.top}px" role="alertdialog" aria-labelledby="settings-delete-title">
      <h3 id="settings-delete-title">删除“${escapeHtml(platform?.name || '')}”平台</h3>
      <p>删除后无法恢复。</p>
      <div><button class="settings-danger-button" data-action="confirm-delete-platform">删除平台</button><button class="settings-outline-button" data-action="cancel-delete-platform">取消</button></div>
    </section>`;
  }

  render() {
    const pages = { general: `<div class="settings-general-page">${this.renderGeneral()}</div>`, api: this.renderApi(), data: `<div class="settings-data-page">${this.renderData()}</div>`, about: this.renderAbout() };
    const nav = [['general', 'settings', '通用'], ['api', 'settings-api', 'API配置'], ['data', 'settings-data', '数据保存'], ['about', 'settings-about', '关于']]
      .map(([page, icon, label]) => `<button data-action="page" data-page="${page}" class="${this.page === page ? 'is-active' : ''}">${this.icon(icon)}<span>${label}</span></button>`).join('');
    const sponsor = this.sponsorOpen ? `<div class="settings-sponsor-backdrop" data-action="close-sponsor-backdrop"><div class="settings-sponsor-dialog" role="dialog" aria-modal="true" aria-label="赞助作者"><header><h2>赞助作者</h2><button class="settings-close" data-action="close-sponsor" aria-label="关闭">${this.icon('template-close')}</button></header><main><figure><img src="/settings-assets/支付宝.png" alt="支付宝二维码"><figcaption>支付宝</figcaption></figure><figure><img src="/settings-assets/微信.png" alt="微信二维码"><figcaption>微信</figcaption></figure></main><footer>感谢支持</footer></div></div>` : '';
    this.root.innerHTML = `<div class="settings-backdrop" data-action="backdrop"></div><div class="settings-panel" role="dialog" aria-modal="true" aria-label="设置"><header><h1>设置</h1><button class="settings-close" data-action="close" aria-label="关闭">${this.icon('template-close')}</button></header><div class="settings-main"><nav>${nav}</nav><main>${pages[this.page]}</main></div></div>${this.renderDeleteConfirmation()}${sponsor}`;
  }
}
