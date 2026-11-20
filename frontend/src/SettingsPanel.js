import { escapeHtml, getConfirmationAnchor } from './utils.js';
import { applyGeneralSettings, loadGeneralSettings, readSetting, subscribeGeneralSettingsNotice, writeSetting } from './settingsStore.js';
import { trapFocus } from './focusTrap.js';

// 与 NodeManager.PARAM_ICONS.platform 相同；共享图标 registry 尚未收录此图标。
const PLATFORM_ICON = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.20443 6.84028C4.60149 6.83402 4.90959 7.00855 5.14096 7.1938C5.35155 7.36242 5.56751 7.60143 5.71517 7.74946L6.7806 8.81392L7.43978 9.48188C7.65394 9.69629 7.85804 9.89905 8.03939 10.0786C8.21439 10.2518 8.37491 10.4094 8.50228 10.5366L8.76791 10.811L8.76889 10.812C9.01198 11.09 9.18248 11.4475 9.15658 11.8588C9.13097 12.2635 8.92002 12.6292 8.58627 12.9438L8.58724 12.9448C8.44281 13.0898 8.22928 13.3351 7.79037 13.6909C6.92222 14.3937 4.86332 15.0795 3.03549 13.6713L1.68685 15.02C1.49162 15.215 1.17503 15.215 0.979823 15.02C0.784679 14.8247 0.784762 14.5082 0.979823 14.3129L2.33041 12.9624C1.72061 12.162 1.29555 11.0389 1.64486 9.56587C1.78976 8.93999 2.18401 8.28357 2.69467 7.7729C2.86985 7.59772 3.08607 7.36202 3.30013 7.19185C3.52518 7.01297 3.81887 6.84412 4.19174 6.84028H4.20443ZM4.20443 7.84028C4.14483 7.84034 4.06409 7.86308 3.92318 7.97505C3.76846 8.09803 3.62581 8.25582 3.4017 8.47993C2.99606 8.88559 2.71294 9.38306 2.61849 9.79341L2.61752 9.79634C2.30765 11.1031 2.77575 12.0114 3.36361 12.6381C4.7989 13.9951 6.49334 13.4535 7.16049 12.9135L7.41049 12.7016C7.62573 12.5091 7.74763 12.3709 7.87826 12.2397L7.8851 12.2319L7.89291 12.226C8.10848 12.0259 8.15327 11.8783 8.15853 11.7963C8.16366 11.7154 8.13538 11.6067 8.01596 11.4702C7.95547 11.402 7.70859 11.1571 7.33627 10.7885C6.97456 10.4305 6.51733 9.97665 6.06869 9.51606L5.014 8.46333C4.79715 8.24687 4.6731 8.0999 4.51596 7.97407C4.37931 7.86469 4.29275 7.83839 4.21713 7.84028H4.20443ZM14.3128 0.979931C14.508 0.784599 14.8245 0.784769 15.0199 0.979931C15.2151 1.17505 15.2158 1.49161 15.0208 1.68696L13.6693 3.03853C14.2802 3.84035 14.7106 4.97119 14.3626 6.44478L14.3636 6.44575C14.2187 7.07214 13.8242 7.73048 13.3128 8.24263C13.1379 8.41753 12.9206 8.65342 12.7064 8.82368C12.4812 9.00265 12.1872 9.17076 11.8138 9.17427L11.8148 9.17524C11.8116 9.17532 11.8082 9.17421 11.805 9.17427L11.8021 9.17524C11.4241 9.18154 11.136 9.0414 10.9056 8.86177C10.8375 8.80869 10.7695 8.74556 10.7025 8.6811L10.0169 9.35103C9.81931 9.54351 9.50267 9.53968 9.3099 9.34224C9.11711 9.14468 9.12124 8.82809 9.31869 8.6352L9.9974 7.97114L9.22592 7.19966C8.81161 6.77377 8.38783 6.3541 8.03842 6.00825L7.36264 6.68892C7.16804 6.88464 6.85146 6.88624 6.6556 6.69185C6.45977 6.49715 6.45896 6.17967 6.65365 5.98384L7.33334 5.29927C7.29255 5.25724 7.25726 5.2255 7.23568 5.20063C6.99313 4.92293 6.82324 4.56523 6.84896 4.15474C6.8748 3.74407 7.08995 3.37207 7.43197 3.05415C7.57547 2.90895 7.78937 2.66733 8.21615 2.32173C9.08137 1.62001 11.135 0.920103 12.9642 2.32856L14.3128 0.979931ZM12.637 3.36372C11.2028 2.00658 9.51485 2.55567 8.84603 3.0981C8.45975 3.41088 8.30255 3.59761 8.12631 3.77388L8.11947 3.78071L8.11264 3.78657C7.89668 3.98731 7.85119 4.13524 7.84603 4.21724C7.84224 4.2779 7.85818 4.35385 7.91635 4.44575L7.98959 4.54341L7.99154 4.54536C8.02807 4.58744 8.16153 4.71996 8.38998 4.9477C8.77461 5.32836 9.36362 5.90739 9.93783 6.49751L11.056 7.61567L11.4271 7.97407L11.4173 7.98286C11.4513 8.01492 11.4847 8.04454 11.5208 8.0727C11.6231 8.15243 11.6948 8.1776 11.7894 8.17524H11.8021C11.8616 8.17522 11.943 8.15285 12.0843 8.04048C12.2391 7.91742 12.3811 7.75931 12.6048 7.5356C13.0105 7.12927 13.2939 6.63183 13.389 6.22114V6.21821C13.6987 4.91123 13.2255 3.99129 12.637 3.36372Z" fill="#1C2024"/></svg>`;

function defaultApiSettings() {
  return {
    activePlatformId: 'plato-ai',
    platforms: [
      { id: '63355', name: '63355', baseURL: 'https://', protocol: 'openai', imageModels: [], textModels: [] },
      { id: 'plato-ai', name: '柏拉图AI', baseURL: 'https://', protocol: 'openai', imageModels: ['gpt-image-2', 'gpt-image-gemini-3-flash'], textModels: ['gpt-5.5', 'deepseek-v3.2'] },
      { id: 'apikui', name: 'APIkui', baseURL: 'https://', protocol: 'openai', imageModels: [], textModels: [] },
    ],
    translationPlatform: null,
  };
}

// 通用设置存储（SETTINGS / readSetting / writeSetting / applyGeneralSettings /
// loadGeneralSettings / connectGeneralSettingsSync）已剥离至 settingsStore.js（R7）。
// 本文件只保留设置面板的 UI 职责；需要存储 API 的模块请直接从 settingsStore.js 导入。

export class SettingsPanel {
  constructor({ icons, onChange, onApiSettingsChange }) {
    this.icons = icons;
    this.onChange = onChange;
    this.onApiSettingsChange = onApiSettingsChange;
    this.page = 'general';
    this.sponsorOpen = false;
    this.apiTab = 'generate';
    this.apiSettings = defaultApiSettings();
    this.persistedPlatformIds = new Set();
    this.apiLoaded = false;
    this.apiNotice = '';
    this.apiNoticeType = '';
    this.apiNoticeTimer = null;
    // 通用设置保存失败/被对齐时的内联提示。放在面板内而不是依赖宿主 toast：
    // 首页（project-home.js）与画布页都会实例化本面板，但只有画布页有 toast 通道，
    // 靠宿主注入会让首页继续「静默失败 + 界面与数据背离」。
    this.generalNotice = '';
    this.apiVerifyResult = '';
    this.apiVerifyType = '';
    this.apiVerifying = '';
    this.apiVerifyController = null;
    this.apiModelVerifying = '';
    this.apiModelVerification = false;
    this.modelConnectionResults = new Map();
    this.apiSaveVersion = 0;
    this.apiSaveQueue = Promise.resolve();
    this.deleteConfirmation = null;
    this.storageConfirmation = null;
    this.storage = { dataDir: '', defaultDataDir: '' };
    this.storageNotice = '';
    this.storageBusy = false;
    this.storageAction = '';
    this.storageExportConfig = true;
    this.storageExportProject = true;
    this.storageImportConfig = true;
    this.storageImportProject = true;
    this.draggedPlatformId = null;
    this.draggedModel = null;
    this.editingModels = new Map();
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
      if (this.modelSelector) {
        this.closeModelSelector();
      } else if (this.sponsorOpen) {
        this.sponsorOpen = false;
        this.render();
      } else if (this.deleteConfirmation || this.storageConfirmation) {
        this.deleteConfirmation = null;
        this.storageConfirmation = null;
        this.render();
      } else {
        this.close();
      }
    });
    // 设置被对齐/断线时重渲染通用分页：只改界面状态、不动其他分页，并保留滚动位置，
    // 避免用户正在输入 API Key 时丢焦点与未提交内容。
    // 这条通道是「界面」用的，因此首页（没有 toast 宿主）也能看到提示。
    this.unsubscribeSettingsNotice = subscribeGeneralSettingsNotice(({ message } = {}) => {
      this.generalNotice = message || '';
      if (this.page === 'general' && this.root.classList.contains('is-open')) this.render({ preserveScroll: true });
    });
    this.render();
    loadGeneralSettings().then(() => this.render());
    this.loadApiSettings();
    this.loadStorage();
  }

  applyGeneralSettings(settings) {
    applyGeneralSettings(settings);
    Object.entries(settings || {}).forEach(([name, value]) => this.onChange?.(name, Boolean(value)));
    this.render();
  }

  icon(name) {
    const source = this.icons[name] || (name === 'platform' ? PLATFORM_ICON : '');
    if (!source) return '';
    const svg = name === 'logo' ? source : source
      .replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"')
      .replace(/(fill|stroke)="#(?:1C2024|FCFCFD)"/gi, '$1="currentColor"');
    return `<span class="settings-icon">${svg}</span>`;
  }

  activePlatform() {
    if (this.apiTab === 'translate') return this.apiSettings.translationPlatform || null;
    return this.apiSettings.platforms.find((platform) => platform.id === this.apiSettings.activePlatformId)
      || this.apiSettings.platforms[0]
      || null;
  }

  apiSettingsSnapshot() {
    const platforms = this.apiSettings.platforms
      .filter((platform) => this.persistedPlatformIds.has(platform.id))
      .map(({ id, name, imageModels, textModels, modelSettings, baseURL, hasApiKey, imageCapabilities }) => ({
        id,
        name,
        imageModels: (imageModels || []).filter((model) => /^https?:\/\//.test(modelSettings?.[model]?.baseURL || baseURL || '') && (modelSettings?.[model]?.hasApiKey || hasApiKey)),
        textModels: (textModels || []).filter((model) => /^https?:\/\//.test(modelSettings?.[model]?.baseURL || baseURL || '') && (modelSettings?.[model]?.hasApiKey || hasApiKey)),
        modelNames: Object.fromEntries(Object.entries(modelSettings || {}).map(([model, config]) => [model, config.name || model])),
        imageCapabilities: imageCapabilities || {},
      })).filter((platform) => platform.imageModels.length || platform.textModels.length);
    const translation = this.apiSettings.translationPlatform;
    return {
      activePlatformId: platforms.some((platform) => platform.id === this.apiSettings.activePlatformId)
        ? this.apiSettings.activePlatformId
        : platforms[0]?.id || "",
      platforms,
      translationConfigured: Boolean(translation?.textModels?.[0]?.trim() && (translation.modelSettings?.[translation.textModels[0]]?.hasApiKey || translation.hasApiKey) && /^https?:\/\//.test(translation.modelSettings?.[translation.textModels[0]]?.baseURL || translation.baseURL || '')),
    };
  }

  notifyApiSettingsChange(changed = false) {
    if (changed) {
      if (this.apiModelVerification) this.cancelApiVerification();
      this.apiSaveVersion += 1;
      this.refreshModelTestButtons();
    }
    this.onApiSettingsChange?.(this.apiSettingsSnapshot());
  }

  async loadStorage() {
    try {
      const response = await fetch('/api/storage');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.storage = await response.json();
      if (this.root.classList.contains('is-open') && this.page === 'data') this.render();
    } catch (error) {
      this.storageNotice = `数据目录读取失败：${error.message}`;
      if (this.root.classList.contains('is-open') && this.page === 'data') this.render();
    }
  }

  async chooseStorageDirectory() {
    this.storageBusy = true;
    this.storageAction = 'directory';
    this.storageNotice = '';
    this.render();
    try {
      const response = await fetch('/api/storage/choose-directory', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
      if (!data.cancelled) {
        this.storage = data;
        this.storageNotice = '数据目录已迁移，正在刷新';
        this.reloadProject();
      }
    } catch (error) {
      this.storageNotice = `更换目录失败：${error.message}`;
    } finally {
      this.storageBusy = false;
      this.storageAction = '';
      this.render();
    }
  }

  reloadProject() {
    window.location.reload();
  }

  async exportStorage() {
    const includeConfig = this.storageExportConfig;
    const includeProject = this.storageExportProject;
    if (!includeConfig && !includeProject) {
      this.storageNotice = '至少选择一项导出数据';
      this.render();
      return;
    }
    this.storageBusy = true;
    this.storageAction = 'export';
    this.storageNotice = '';
    this.render();
    try {
      const response = await fetch(`/api/storage/export?includeConfig=${includeConfig}&includeProject=${includeProject}`, { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
      this.storageNotice = data.cancelled ? '' : `数据已导出到：${data.path}${data.notice ? `。${data.notice}` : ''}`;
    } catch (error) {
      this.storageNotice = `导出失败：${error.message}`;
    } finally {
      this.storageBusy = false;
      this.storageAction = '';
      this.render();
    }
  }

  async importStorage(file) {
    const includeConfig = this.storageImportConfig;
    const includeProject = this.storageImportProject;
    if (!file || (!includeConfig && !includeProject)) {
      this.storageNotice = !file ? '请选择 ZIP 文件' : '至少选择一项导入数据';
      this.render();
      return;
    }
    this.storageBusy = true;
    this.storageAction = 'import';
    this.storageNotice = '';
    this.render();
    try {
      const response = await fetch(`/api/storage/import?includeConfig=${includeConfig}&includeProject=${includeProject}`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
      this.storage = data;
      const imported = data.imported || {};
      const parts = [];
      if (imported.config) parts.push('配置');
      if (imported.project) parts.push(`画布（${imported.projectCount || 0} 个）`);
      this.storageNotice = parts.length > 0 ? `已导入：${parts.join('、')}，正在刷新` : '数据已导入，正在刷新';
      if (data.notice) {
        // 密钥恢复提示必须送达（如跨机导入需重填 API Key）：延迟刷新给用户阅读时间
        this.storageNotice += `。${data.notice}`;
        this.render();
        setTimeout(() => this.reloadProject(), 6000);
      } else {
        this.reloadProject();
      }
    } catch (error) {
      this.storageNotice = `导入失败：${error.message}`;
      this.storageBusy = false;
      this.storageAction = '';
      this.render();
    }
  }
  async loadApiSettings() {
    const version = this.apiSaveVersion;
    try {
      const response = await fetch('/api/settings');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const settings = await response.json();
      if (version !== this.apiSaveVersion) return;
      settings.platforms = (settings.platforms || []).map((platform) => this.editablePlatform(platform));
      settings.translationPlatform = settings.translationPlatform ? this.editablePlatform(settings.translationPlatform) : null;
      this.cancelApiVerification();
      this.apiSettings = settings.platforms.length ? settings : defaultApiSettings();
      this.persistedPlatformIds = new Set(settings.platforms.map((platform) => platform.id));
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

  savablePlatform({ hasApiKey, apiKeyMask, modelSettings, ...platform }) {
    return {
      ...platform,
      modelSettings: Object.fromEntries(Object.entries(modelSettings || {}).map(([id, { hasApiKey, apiKeyMask, ...model }]) => [id, { ...model, baseURL: (model.baseURL || '').trim() }])),
    };
  }

  editablePlatform(platform) {
    return {
      ...platform, apiKey: '',
      modelSettings: Object.fromEntries(Object.entries(platform.modelSettings || {}).map(([id, model]) => [id, { ...model, apiKey: model.hasApiKey ? null : '' }])),
    };
  }

  isModelEditing(platform, model) {
    return [...this.editingModels.keys()].some((key) => {
      const [type, index] = key.split(':');
      return platform?.[type === 'image' ? 'imageModels' : 'textModels']?.[Number(index)] === model;
    });
  }

  cancelModelEdit(type, index) {
    const editKey = `${type}:${index}`;
    const edit = this.editingModels.get(editKey);
    const platform = this.activePlatform();
    if (!edit || !platform) return;
    const key = type === 'image' ? 'imageModels' : 'textModels';
    const currentId = platform[key][index];
    if (edit.originalId === null) platform[key].splice(index, 1);
    else platform[key][index] = edit.originalId;
    if (currentId !== edit.originalId && !platform.imageModels?.includes(currentId) && !platform.textModels?.includes(currentId)) {
      if (edit.modelSettings[currentId]) (platform.modelSettings ||= {})[currentId] = edit.modelSettings[currentId];
      else delete platform.modelSettings?.[currentId];
    }
    if (edit.originalId !== null) {
      if (edit.modelSettings[edit.originalId]) (platform.modelSettings ||= {})[edit.originalId] = edit.modelSettings[edit.originalId];
      else delete platform.modelSettings?.[edit.originalId];
    }
    this.editingModels.delete(editKey);
    if (edit.originalId === null) {
      for (const [key, value] of [...this.editingModels]) {
        const [otherType, otherIndex] = key.split(':');
        if (otherType === type && Number(otherIndex) > index) {
          this.editingModels.delete(key);
          this.editingModels.set(`${type}:${Number(otherIndex) - 1}`, value);
        }
      }
    }
  }

  cancelModelEdits() {
    for (const key of [...this.editingModels.keys()].reverse()) {
      const [type, index] = key.split(':');
      this.cancelModelEdit(type, Number(index));
    }
    this.notifyApiSettingsChange(true);
  }

  saveApiSettings() {
    if (this.apiModelVerification) this.cancelApiVerification();
    clearTimeout(this.apiNoticeTimer);
    this.apiNoticeTimer = null;
    const version = ++this.apiSaveVersion;
    const payload = {
      activePlatformId: this.apiSettings.activePlatformId,
      platforms: this.apiSettings.platforms.map((platform) => this.savablePlatform(platform)),
      translationPlatform: this.apiSettings.translationPlatform && this.savablePlatform(this.apiSettings.translationPlatform),
    };
    const save = async () => {
      let saved = false;
      try {
        const response = await fetch('/api/settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          // 保留后端 detail，向用户展示具体失败原因。
          const failure = await response.json().catch(() => ({}));
          const error = new Error(failure.detail || failure.error || `HTTP ${response.status}`);
          error.detail = failure.detail || '';
          throw error;
        }
        const settings = await response.json();
        if (payload.translationPlatform && !settings.translationPlatform) throw new Error('本地后端尚未重启，请重启服务后重新保存优化配置');
        for (const platform of [...payload.platforms, ...(payload.translationPlatform ? [payload.translationPlatform] : [])]) {
          const returned = platform.id ? settings.platforms?.find((item) => item.id === platform.id) : settings.translationPlatform;
          if ((returned?.connectionMode || 'system') !== (platform.connectionMode || 'system')) throw new Error('后端未保存连接方式，请更新并重启后端后再保存');
          if (Object.entries(platform.modelSettings || {}).some(([id, model]) => {
            const saved = returned?.modelSettings?.[id];
            return !saved || saved.name !== model.name || saved.baseURL !== model.baseURL || (model.apiKey && !saved.hasApiKey);
          })) throw new Error('后端未保存逐模型配置，请重启后端服务再保存');
        }
        if (version !== this.apiSaveVersion) return;
        if (this.apiModelVerification) this.cancelApiVerification();
        // 保存后公开密钥变回空串/null，不能继续命中旧密钥的检测结果。
        this.modelConnectionResults.clear();
        settings.platforms = (settings.platforms || []).map((platform) => this.editablePlatform(platform));
        settings.translationPlatform = settings.translationPlatform ? this.editablePlatform(settings.translationPlatform) : null;
        this.apiSettings = settings;
        this.persistedPlatformIds = new Set(settings.platforms.map((platform) => platform.id));
        this.apiNotice = '已保存';
        this.apiNoticeType = 'success';
        saved = true;
      } catch (error) {
        if (version !== this.apiSaveVersion) return;
        this.apiNotice = `保存失败：${error.message}`;
        this.apiNoticeType = 'error';
      }
      this.notifyApiSettingsChange();
      this.render({ preserveScroll: true });
      if (saved) {
        this.apiNoticeTimer = setTimeout(() => {
          if (this.apiNoticeType !== 'success') return;
          this.apiNotice = '';
          this.apiNoticeType = '';
          if (this.root.classList.contains('is-open') && this.page === 'api') this.render({ preserveScroll: true });
        }, 3000);
      }
    };
    this.apiSaveQueue = this.apiSaveQueue.then(save, save);
    return this.apiSaveQueue;
  }

  open(trigger) {
    this.returnFocus = trigger || document.activeElement;
    // 上一轮的告警不带进这一次会话视图：它描述的是当时那次写入，不是当前状态。
    this.generalNotice = '';
    this.root.classList.add('is-open');
    this.render();
    loadGeneralSettings().then(() => this.render());
    this.loadApiSettings();
    this.loadStorage();
    // [7.6 / WCAG 2.4.3 A] 让 aria-modal="true" 名副其实：背景 inert + Tab 圈在面板内。
    // 赞助弹窗渲染在 this.root 之内，同一层陷阱即可覆盖。
    // restoreFocus:false —— 本类已用 returnFocus 归还焦点。
    this.focusTrap = trapFocus(this.root, { restoreFocus: false });
    this.root.querySelector('.settings-close')?.focus();
  }

  close() {
    this.cancelApiVerification();
    if (this.editingModels.size) this.cancelModelEdits();
    this.sponsorOpen = false;
    this.deleteConfirmation = null;
    this.storageConfirmation = null;
    this.closeModelSelector();
    this.root.classList.remove('is-open');
    this.unmountLiquidToggles?.();
    this.unmountLiquidToggles = null;
    this.focusTrap?.release();
    this.focusTrap = null;
    this.returnFocus?.focus?.();
  }

  closeModelSelector() {
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
    this.modelSelector = null;
    document.querySelector('.model-selector-backdrop')?.remove();
  }

  async handleClick(event) {
    const target = event.target.closest('[data-action]');
    const insideConfirmation = event.target.closest('.settings-delete-popover, .settings-storage-popover');
    const opensConfirmation = ['delete-platform', 'choose-storage-directory', 'confirm-storage-action', 'cancel-storage-action'].includes(target?.dataset.action);
    if (this.deleteConfirmation && !insideConfirmation && !opensConfirmation) {
      this.deleteConfirmation = null;
      if (!target) {
        this.render();
        return;
      }
    }
    if (!target) return;

    const actions = {
      'close': () => this.close(),
      'backdrop': () => this.close(),
      'sponsor': () => { this.sponsorOpen = true; this.render(); },
      'close-sponsor': () => { this.sponsorOpen = false; this.render(); },
      'close-sponsor-backdrop': () => { if (event.target === target) { this.sponsorOpen = false; this.render(); } },
      'choose-storage-directory': () => { this.storageConfirmation = { action: 'directory' }; this.render(); },
      'confirm-storage-action': async () => {
        const action = this.storageConfirmation?.action;
        this.storageConfirmation = null;
        this.render();
        if (action === 'directory') await this.chooseStorageDirectory();
        if (action === 'import') await this.importStorage(this.storageFile);
      },
      'cancel-storage-action': () => { this.storageConfirmation = null; this.storageFile = null; this.render(); },
      'export-storage': () => this.exportStorage(),
      'import-storage': () => this.root.querySelector('[data-storage-import]')?.click(),
      'page': () => { this.cancelApiVerification(); this.page = target.dataset.page; this.generalNotice = ''; this.render(); },
      'api-tab': () => { this.cancelApiVerification(); this.cancelModelEdits(); this.apiTab = target.dataset.tab; this.render(); },
      'select-platform': () => {
        this.cancelApiVerification();
        this.cancelModelEdits();
        this.apiSettings.activePlatformId = target.dataset.platformId;
        this.apiNotice = '';
        this.apiVerifyResult = '';
        this.apiVerifyType = '';
        this.notifyApiSettingsChange(true);
        this.render({ preserveScroll: true });
      },
      'add-platform': () => {
        this.cancelApiVerification();
        this.cancelModelEdits();
        if (this.apiTab === 'translate') {
          this.apiSettings.translationPlatform ||= { name: '优化', baseURL: 'https://', apiKey: "", protocol: 'openai', textModels: [] };
          this.notifyApiSettingsChange(true);
          this.render({ preserveScroll: true });
          this.root.querySelector('[data-field="name"]')?.select();
        } else {
          const id = `platform-${Date.now()}`;
          this.apiSettings.platforms.push({ id, name: '新API', baseURL: 'https://', apiKey: '', protocol: 'openai', imageModels: [], textModels: [] });
          this.apiSettings.activePlatformId = id;
          this.apiNotice = '';
          this.apiVerifyResult = '';
          this.apiVerifyType = '';
          this.notifyApiSettingsChange(true);
          this.render();
          this.root.querySelector('[data-field="name"]')?.select();
        }
      },
      'delete-platform': () => {
        const platform = this.activePlatform();
        if (!platform) return;
        this.deleteConfirmation = { platformId: platform.id, anchor: getConfirmationAnchor(target) };
        this.render();
      },
      'cancel-delete-platform': () => { this.deleteConfirmation = null; this.render(); },
      'confirm-delete-platform': () => this.confirmDeletePlatform(),
      'save-platform': () => { this.editingModels.clear(); return this.saveApiSettings(); },
      'add-model': () => {
        const platform = this.activePlatform();
        const type = target.dataset.modelType;
        const key = type === 'image' ? 'imageModels' : 'textModels';
        if (!platform) return;
        platform[key].push('');
        this.editingModels.set(`${type}:${platform[key].length - 1}`, { originalId: null, modelSettings: structuredClone(platform.modelSettings || {}) });
        this.notifyApiSettingsChange(true);
        this.render({ preserveScroll: true });
        requestAnimationFrame(() => {
          const inputs = this.root.querySelectorAll(`input[data-model-input][data-model-type="${target.dataset.modelType}"]`);
          inputs[inputs.length - 1]?.focus();
        });
      },
      'edit-model': () => {
        if (this.apiModelVerification) this.cancelApiVerification();
        const type = target.dataset.modelType;
        const index = Number(target.dataset.modelIndex);
        const platform = this.activePlatform();
        const key = type === 'image' ? 'imageModels' : 'textModels';
        const editKey = `${type}:${index}`;
        if (this.editingModels.has(editKey)) this.editingModels.delete(editKey);
        else this.editingModels.set(editKey, { originalId: platform[key][index], modelSettings: structuredClone(platform.modelSettings || {}) });
        this.render({ preserveScroll: true });
      },
      'cancel-model-edit': () => {
        this.cancelModelEdit(target.dataset.modelType, Number(target.dataset.modelIndex));
        this.notifyApiSettingsChange(true);
        this.render({ preserveScroll: true });
      },
      'clear-model-key': () => {
        const platform = this.activePlatform();
        const key = target.dataset.modelType === 'image' ? 'imageModels' : 'textModels';
        const id = platform?.[key]?.[Number(target.dataset.modelIndex)];
        const config = platform?.modelSettings?.[id];
        if (!config) return;
        config.apiKey = '';
        config.hasApiKey = false;
        config.apiKeyMask = '';
        this.notifyApiSettingsChange(true);
        this.render({ preserveScroll: true });
      },
      'fetch-models': () => this.fetchModels(target),
      'test-connection': () => this.testConnection(),
      'test-model-connection': () => this.testModelConnection(target.dataset.modelType, Number(target.dataset.modelIndex)),
      'detect-protocol': () => this.detectProtocol(),
      'clear-models': () => {
        const platform = this.activePlatform();
        const key = target.dataset.modelType === 'image' ? 'imageModels' : 'textModels';
        if (!platform) return;
        const removed = platform[key];
        platform[key] = [];
        for (const name of removed) {
          if (!platform.imageModels?.includes(name) && !platform.textModels?.includes(name)) delete platform.modelSettings?.[name];
        }
        this.editingModels.clear();
        this.notifyApiSettingsChange(true);
        this.render();
      },
      'set-default-model': () => {
        const platform = this.activePlatform();
        const index = Number(target.dataset.modelIndex);
        if (!platform || !Number.isInteger(index) || index <= 0) return;
        platform.textModels.unshift(platform.textModels.splice(index, 1)[0]);
        this.editingModels.clear();
        this.notifyApiSettingsChange(true);
        this.render({ preserveScroll: true });
      },
      'delete-model': () => {
        const platform = this.activePlatform();
        const key = target.dataset.modelType === 'image' ? 'imageModels' : 'textModels';
        if (!platform) return;
        const [removed] = platform[key].splice(Number(target.dataset.modelIndex), 1);
        if (!platform.imageModels?.includes(removed) && !platform.textModels?.includes(removed)) delete platform.modelSettings?.[removed];
        this.editingModels.clear();
        this.notifyApiSettingsChange(true);
        this.render({ preserveScroll: true });
      }
    };

    const handler = actions[target.dataset.action];
    if (handler) {
      // [§3.2 复核结论] 这里是**意料外异常**的最后一道网，不是静默失败点，故刻意只记 console：
      // 面板内所有可能失败的异步动作（saveApiSettings / testConnection / detectProtocol /
      // fetchModels / confirmDeletePlatform）都已各自 try/catch 并写成面板内联提示
      // （apiNotice / apiVerifyResult），从不向外抛。且本面板有明确约定「不依赖宿主 toast」
      // —— 首页（project-home.js）也会实例化它，而首页没有 toast 通道。
      // 若在此接 errorHandler.show：首页静默失效，画布页则可能与内联提示重复。
      try { await handler(); } catch (err) { console.error("settings action 失败:", err); }
    }
  }

  handleChange(event) {
    if (event.target.dataset.storageImport !== undefined) {
      this.storageFile = event.target.files?.[0] || null;
      if (this.storageFile) {
        this.storageConfirmation = { action: 'import' };
        this.render();
      }
      return;
    }
    const storageOption = event.target.dataset.storageOption;
    if (storageOption) {
      this[storageOption] = event.target.checked;
      return;
    }
    const field = event.target.dataset.field;
    const platform = this.activePlatform();
    if (field && platform) {
      platform[field] = event.target.value;
      if (field === 'protocol' || field === 'connectionMode') {
        this.cancelApiVerification();
        this.render({ preserveScroll: true });
      }
      this.notifyApiSettingsChange(true);
      return;
    }
    const name = event.target.dataset.setting;
    if (!name) return;
    this.generalNotice = '';
    writeSetting(name, event.target.checked);
    this.onChange?.(name, event.target.checked);
  }

  handleInput(event) {
    const field = event.target.dataset.field;
    const platform = this.activePlatform();
    if (field && platform) {
      platform[field] = event.target.value;
      if (field === 'baseURL' || field === 'apiKey') {
        if (this.apiModelVerification) this.cancelApiVerification();
        this.apiVerifyResult = '';
        this.apiVerifyType = '';
        this.refreshModelTestButtons();
      }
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
    const modelField = event.target.dataset.modelField;
    if (modelField && platform) {
      const key = event.target.dataset.modelType === 'image' ? 'imageModels' : 'textModels';
      const id = platform[key]?.[Number(event.target.dataset.modelIndex)];
      if (id === undefined) return;
      platform.modelSettings ||= {};
      const config = platform.modelSettings[id] ||= { name: id, baseURL: '', apiKey: '' };
      config[modelField] = event.target.value;
      if (modelField === 'apiKey') config.hasApiKey = Boolean(event.target.value);
      this.notifyApiSettingsChange(true);
      return;
    }
    const modelInput = event.target.dataset.modelInput !== undefined;
    if (modelInput && platform) {
      const type = event.target.dataset.modelType;
      const index = parseInt(event.target.dataset.modelIndex, 10);
      const key = type === 'image' ? 'imageModels' : 'textModels';
      if (platform[key] && platform[key][index] !== undefined) {
        const oldId = platform[key][index];
        const newId = event.target.value;
        platform[key][index] = newId;
        if (oldId !== newId && platform.modelSettings?.[oldId] && !platform.imageModels?.includes(oldId) && !platform.textModels?.includes(oldId)) {
          const config = platform.modelSettings[oldId];
          if (config.apiKey === null) config.sourceId ||= oldId;
          if (config.name === oldId) config.name = newId;
          platform.modelSettings[newId] = config;
          delete platform.modelSettings[oldId];
        }
        this.notifyApiSettingsChange(true);
      }
    }
  }

  async confirmDeletePlatform() {
    const platformId = this.deleteConfirmation?.platformId;
    if (!platformId || this.apiSettings.platforms.length <= 1) return;
    this.cancelApiVerification();
    this.apiSettings.platforms = this.apiSettings.platforms.filter((item) => item.id !== platformId);
    this.apiSettings.activePlatformId = this.apiSettings.platforms[0]?.id || '';
    this.deleteConfirmation = null;
    this.notifyApiSettingsChange(true);
    this.render({ preserveScroll: true });
    await this.saveApiSettings();
  }

  async fetchModels(button) {
    const platform = this.activePlatform();
    if (!platform) return;
    
    button.disabled = true;
    const originalText = button.innerHTML;
    button.innerHTML = `${this.icon('settings-pull-models')}拉取中...`;
    
    try {
      const platformId = this.apiTab === 'translate' ? 'translation' : platform.id;
      const response = await fetch(`/api/settings/platforms/${encodeURIComponent(platformId)}/fetch-models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: platform.baseURL, apiKey: platform.apiKey || '', connectionMode: platform.connectionMode || 'system' }),
      });
      const data = await response.json();
      
      if (!response.ok) {
        // 后端错误响应契约（ERROR_MESSAGE_KEYS）里 detail 是首选可读信息，把它挂到 error 上，
        // 供 catch 区分「后端给了具体原因」与「纯通用失败」
        const error = new Error(data.detail || '拉取失败');
        error.detail = data.detail || '';
        throw error;
      }
      
      button.innerHTML = originalText;
      button.disabled = false;
      
      const imageModels = new Set(data.imageModels || []);
      const videoModels = new Set(data.videoModels || []);
      const fetchedNames = data.allModels || [...imageModels, ...(data.textModels || []), ...videoModels];
      const allModels = fetchedNames.map((name) => ({
        name,
        type: imageModels.has(name) ? 'image' : videoModels.has(name) ? 'video' : 'text',
      }));

      const seen = new Set(allModels.map(m => m.name));
      for (const name of platform.imageModels || []) {
        if (!seen.has(name)) {
          allModels.push({ name, type: 'image' });
          seen.add(name);
        }
      }
      for (const name of platform.textModels || []) {
        if (!seen.has(name)) {
          allModels.push({ name, type: 'text' });
          seen.add(name);
        }
      }
      
      // 总是显示弹窗
      this.showModelSelector(allModels);
      
    } catch (error) {
      console.error('拉取模型失败:', error);
      // 后端 detail 带具体失败原因时，复用既有 apiNotice 渲染位展示出来。
      if (error?.detail) {
        this.apiNotice = `拉取失败：${error.detail}`;
        this.apiNoticeType = 'error';
        button.disabled = false;
        this.render({ preserveScroll: true });
        return;
      }
      button.innerHTML = `${this.icon('settings-pull-models')}拉取失败`;
      setTimeout(() => {
        button.innerHTML = originalText;
        button.disabled = false;
      }, 2000);
    }
  }

  modelConnectionKey(type, model, platform = this.activePlatform()) {
    const config = platform?.modelSettings?.[model] || {};
    return JSON.stringify([this.apiTab, platform?.id, type, model, platform?.baseURL, platform?.apiKey, platform?.connectionMode || 'system', config.baseURL, config.apiKey, config.hasApiKey, config.sourceId]);
  }

  renderModelTestButton(name, type, index, platform) {
    const key = this.modelConnectionKey(type, name, platform);
    const result = this.modelConnectionResults.get(key);
    const testing = this.apiModelVerifying === key;
    const status = testing ? 'loading' : result?.status;
    const title = testing ? '检测中…' : result ? `${result.message}；点击重新检测` : '测试连接';
    const icon = status === 'loading'
      ? '<span class="settings-inline-spinner" aria-hidden="true"></span>'
      : result ? `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${status === 'success' ? '<path d="m3 8 3 3 7-7"/>' : '<path d="m4 4 8 8M12 4l-8 8"/>'}</svg>` : this.icon('platform');
    return `<button data-action="test-model-connection" data-model-type="${type}" data-model-index="${index}" ${status ? `data-status="${status}"` : ''} title="${escapeHtml(title)}" aria-label="${escapeHtml(`测试连接：${title}`)}" ${testing ? 'aria-busy="true"' : ''} ${this.apiVerifying || this.isModelEditing(platform, name) || !name.trim() ? 'disabled' : ''}>${icon}</button>`;
  }

  refreshModelTestButtons() {
    // 只更新检测按钮，保留配置输入框及焦点。
    const platform = this.activePlatform();
    this.root.querySelectorAll('[data-action="test-model-connection"]').forEach((button) => {
      const { modelType, modelIndex } = button.dataset;
      const model = platform?.[modelType === 'image' ? 'imageModels' : 'textModels']?.[Number(modelIndex)];
      if (model !== undefined) button.outerHTML = this.renderModelTestButton(model, modelType, Number(modelIndex), platform);
    });
  }

  cancelApiVerification() {
    // 输入时不重渲染，避免丢失焦点/草稿；仅取消当前检测，保留其他模型结果。
    if (this.apiModelVerification) {
      if (this.modelConnectionResults.get(this.apiModelVerifying)?.status === 'loading') this.modelConnectionResults.delete(this.apiModelVerifying);
      this.apiVerifying = '';
      this.apiModelVerifying = '';
      this.refreshModelTestButtons();
      this.root.querySelectorAll('[data-action="test-connection"], [data-action="detect-protocol"], [data-field="protocol"]').forEach((control) => { control.disabled = false; });
      this.root.querySelectorAll('.settings-verify-result').forEach((result) => result.remove());
    }
    this.apiModelVerification = false;
    this.apiModelVerifying = '';
    this.apiVerifyController?.abort();
    this.apiVerifyController = null;
    this.apiVerifying = '';
    this.apiVerifyResult = '';
    this.apiVerifyType = '';
  }

  async testModelConnection(type, index) {
    const platform = this.activePlatform();
    const model = platform?.[type === 'image' ? 'imageModels' : 'textModels']?.[index];
    // 编辑中禁用检测；共享 ID 的另一个类型行也不能绕过未完成编辑。
    const editing = this.isModelEditing(platform, model);
    if (!model?.trim() || editing || this.apiVerifying) return;
    this.cancelApiVerification();
    const controller = new AbortController();
    this.apiVerifyController = controller;
    this.apiVerifying = 'model';
    const resultKey = this.modelConnectionKey(type, model, platform);
    this.apiModelVerifying = resultKey;
    this.apiModelVerification = true;
    const config = platform.modelSettings?.[model] || {};
    const platformId = this.apiTab === 'translate' ? 'translation' : platform.id;
    const payload = {
      model, modelType: type,
      baseURL: platform.baseURL, apiKey: platform.apiKey || '', connectionMode: platform.connectionMode || 'system',
      modelBaseURL: config.baseURL || '', modelApiKey: config.apiKey ?? (config.hasApiKey ? null : ''),
      sourceId: config.sourceId || null,
    };
    this.modelConnectionResults.set(resultKey, { status: 'loading', message: '检测中…' });
    this.render({ preserveScroll: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 50000);
    try {
      const response = await fetch(`/api/settings/platforms/${encodeURIComponent(platformId)}/test-model-connection`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: controller.signal,
      });
      let data;
      try { data = await response.json(); } catch (error) {
        if (controller.signal.aborted) throw error;
        data = null;
      }
      if (this.apiVerifyController !== controller || controller.signal.aborted) return;
      if (!response.ok || !data?.ok || typeof data.message !== 'string') {
        this.modelConnectionResults.set(resultKey, { status: 'error', message: `检测失败，${typeof data?.detail === 'string' ? data.detail : `后端响应异常（HTTP ${response.status}）`}` });
      } else {
        this.modelConnectionResults.set(resultKey, { status: 'success', message: data.message });
      }
    } catch {
      if (this.apiVerifyController !== controller || (controller.signal.aborted && !timedOut)) return;
      // 不显示 fetch 异常原文：扩展/网络异常可能携带请求或凭据。
      this.modelConnectionResults.set(resultKey, { status: 'error', message: `检测失败，${timedOut ? '本地检测请求超时' : '无法完成本地检测请求，请检查后端连接'}` });
    } finally {
      clearTimeout(timer);
      if (this.apiVerifyController === controller) {
        this.apiVerifyController = null;
        this.apiVerifying = '';
        this.apiModelVerifying = '';
        this.render({ preserveScroll: true });
      }
    }
  }

  async testConnection() {
    const platform = this.activePlatform();
    if (!platform) return;
    this.cancelApiVerification();
    const controller = new AbortController();
    this.apiVerifyController = controller;
    this.apiVerifying = 'address';
    this.apiVerifyResult = '';
    this.render({ preserveScroll: true });
    try {
      const platformId = this.apiTab === 'translate' ? 'translation' : platform.id;
      const response = await fetch(`/api/settings/platforms/${encodeURIComponent(platformId)}/test-connection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: platform.baseURL, apiKey: platform.apiKey || '', connectionMode: platform.connectionMode || 'system' }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.detail || '地址验证失败');
      this.apiVerifyResult = `${data.message || '地址验证通过'}，发现 ${data.modelCount || 0} 个模型`;
      this.apiVerifyType = 'success';
    } catch (error) {
      if (controller.signal.aborted) return;
      this.apiVerifyResult = `地址验证失败：${error.message}`;
      this.apiVerifyType = 'error';
    } finally {
      if (this.apiVerifyController === controller) {
        this.apiVerifyController = null;
        this.apiVerifying = '';
        this.render({ preserveScroll: true });
      }
    }
  }

  async detectProtocol() {
    const platform = this.activePlatform();
    if (!platform) return;
    this.cancelApiVerification();
    const controller = new AbortController();
    this.apiVerifyController = controller;
    this.apiVerifying = 'protocol';
    this.apiVerifyResult = '';
    this.render({ preserveScroll: true });
    try {
      const platformId = this.apiTab === 'translate' ? 'translation' : platform.id;
      const response = await fetch(`/api/settings/platforms/${encodeURIComponent(platformId)}/detect-protocol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: platform.baseURL, apiKey: platform.apiKey || '', connectionMode: platform.connectionMode || 'system' }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.detail || '协议验证失败');
      const current = this.activePlatform();
      if (!current) {
        this.apiVerifyResult = '平台配置已变更';
        this.apiVerifyType = 'error';
        return;
      }
      current.protocol = data.protocol;
      this.notifyApiSettingsChange(true);
      this.apiVerifyResult = data.message || '协议验证通过';
      this.apiVerifyType = 'success';
    } catch (error) {
      if (controller.signal.aborted) return;
      this.apiVerifyResult = `协议验证失败：${error.message}`;
      this.apiVerifyType = 'error';
    } finally {
      if (this.apiVerifyController === controller) {
        this.apiVerifyController = null;
        this.apiVerifying = '';
        this.render({ preserveScroll: true });
      }
    }
  }

  showModelSelector(allModels) {
    const platform = this.activePlatform();
    if (!platform) return;
    const textOnly = this.apiTab === 'translate';
    const existingImageModels = new Set(textOnly ? [] : platform.imageModels || []);
    const existingTextModels = new Set(platform.textModels || []);
    const visibleModels = [];
    const modelCategories = {};

    for (const model of allModels) {
      const name = String(model.name || "").trim();
      if (!name || modelCategories[name]) continue;
      const category = existingImageModels.has(name)
        ? 'image'
        : existingTextModels.has(name)
          ? 'text'
          : model.type || 'text';
      if (category === 'video' || (textOnly && category !== 'text')) continue;
      modelCategories[name] = category;
      visibleModels.push({ name });
    }

    this.modelSelector = {
      allModels: visibleModels,
      searchQuery: "",
      filterType: 'all',
      selectedModels: new Set([...existingImageModels, ...existingTextModels]),
      modelCategories,
      textOnly,
    };
    this.renderModelSelector();
  }

  renderModelSelector({ preserveScroll = false } = {}) {
    if (!this.modelSelector) return;
    if (this._searchTimer) {
      clearTimeout(this._searchTimer);
      this._searchTimer = null;
    }
    const scrollTop = preserveScroll
      ? document.querySelector('.model-selector-body')?.scrollTop ?? 0
      : 0;
    
    const { allModels, searchQuery, filterType, selectedModels, modelCategories } = this.modelSelector;
    const filteredModels = this.getFilteredModels();
    const totals = {
      all: allModels.length,
      image: allModels.filter((model) => modelCategories[model.name] === 'image').length,
      text: allModels.filter((model) => modelCategories[model.name] === 'text').length,
    };
    const selected = {
      all: allModels.filter((model) => selectedModels.has(model.name)).length,
      image: allModels.filter((model) => modelCategories[model.name] === 'image' && selectedModels.has(model.name)).length,
      text: allModels.filter((model) => modelCategories[model.name] === 'text' && selectedModels.has(model.name)).length,
    };
    const allSelected = filteredModels.length > 0 && filteredModels.every(m => selectedModels.has(m.name));
    const someSelected = filteredModels.some(m => selectedModels.has(m.name));
    
    const modelItem = (model) => {
      const isChecked = selectedModels.has(model.name);
      return `<div class="model-selector-item${isChecked ? ' is-checked' : ''}" data-model-name="${escapeHtml(model.name)}">
        <div class="model-selector-checkbox">
          <svg viewBox="0 0 16 16" fill="none"><path d="M13.5 4.5L6 12L2.5 8.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <span class="model-selector-label">${escapeHtml(model.name)}</span>
      </div>`;
    };
    
    const html = `<div class="model-selector-backdrop" data-action="close-model-selector-backdrop">
      <div class="model-selector-dialog">
        <header class="model-selector-header">
          <div class="model-selector-title">
            <h2>从上游拉取的模型</h2>
            <p>共${allModels.length}个模型</p>
          </div>
          <button class="model-selector-close" data-action="close-model-selector" aria-label="关闭">
            <svg viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </header>
        <div class="model-selector-toolbar">
          <div class="model-selector-search">
            <svg viewBox="0 0 16 16" fill="none"><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.5"/><path d="M10 10l3.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
            <input type="text" placeholder="按名称搜索模型" data-action="search-models" value="${escapeHtml(searchQuery)}">
          </div>
          <div class="model-selector-filters">
            <button class="model-selector-filter${filterType === 'all' ? ' is-active' : ''}" data-action="filter-models" data-filter="all">全部 <span>${selected.all}/${totals.all}</span></button>
            <button class="model-selector-filter${filterType === 'image' ? ' is-active' : ''}" data-action="filter-models" data-filter="image">图像 <span>${selected.image}/${totals.image}</span></button>
            <button class="model-selector-filter${filterType === 'text' ? ' is-active' : ''}" data-action="filter-models" data-filter="text">文本 <span>${selected.text}/${totals.text}</span></button>
          </div>
        </div>
        <div class="model-selector-body">
          ${filteredModels.length > 0 ? `
            <div class="model-selector-item is-select-all${allSelected ? ' is-checked' : someSelected ? ' is-indeterminate' : ''}" data-action="toggle-all-models">
              <div class="model-selector-checkbox">
                <svg viewBox="0 0 16 16" fill="none"><path d="M13.5 4.5L6 12L2.5 8.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                <i></i>
              </div>
              <span class="model-selector-label">全选</span>
            </div>
            <div class="model-selector-list">${filteredModels.map(modelItem).join('')}</div>
          ` : '<div class="model-selector-empty">未找到匹配的模型</div>'}
        </div>
        <footer class="model-selector-footer">
          <span class="model-selector-status">已选择 ${selected.all} 个模型</span>
          <div class="model-selector-actions">
            <button class="model-selector-cancel" data-action="close-model-selector">取消</button>
            <button class="model-selector-apply" data-action="apply-models" ${selectedModels.size === 0 ? 'disabled' : ''}>应用到模型列表</button>
          </div>
        </footer>
      </div>
    </div>`;
    
    const oldDialog = document.querySelector('.model-selector-backdrop');
    if (oldDialog) oldDialog.remove();
    document.body.insertAdjacentHTML('beforeend', html);
    const backdrop = document.querySelector('.model-selector-backdrop');
    if (!backdrop) return;
    if (preserveScroll) backdrop.querySelector('.model-selector-body').scrollTop = scrollTop;

    let pointerStartedOnBackdrop = false;
    let pointerEndedOnBackdrop = false;
    backdrop.addEventListener('pointerdown', (e) => {
      pointerStartedOnBackdrop = e.target === backdrop;
      pointerEndedOnBackdrop = false;
    });
    backdrop.addEventListener('pointerup', (e) => {
      pointerEndedOnBackdrop = e.target === backdrop;
    });
    backdrop.addEventListener('pointercancel', () => {
      pointerStartedOnBackdrop = false;
      pointerEndedOnBackdrop = false;
    });
    backdrop.addEventListener('click', (e) => {
      const backdropClick = pointerStartedOnBackdrop && pointerEndedOnBackdrop && e.target === backdrop;
      pointerStartedOnBackdrop = false;
      pointerEndedOnBackdrop = false;
      const item = e.target.closest('[data-model-name]');
      if (item) {
        const modelName = item.dataset.modelName;
        if (selectedModels.has(modelName)) selectedModels.delete(modelName);
        else selectedModels.add(modelName);
        this.renderModelSelector({ preserveScroll: true });
        return;
      }

      const target = e.target.closest('[data-action]');
      if (!target) return;
      const action = target.dataset.action;
      
      if (action === 'close-model-selector' || (action === 'close-model-selector-backdrop' && backdropClick)) {
        this.closeModelSelector();
      } else if (action === 'toggle-all-models') {
        const filteredModels = this.getFilteredModels();
        const allSelected = filteredModels.every(m => selectedModels.has(m.name));
        if (allSelected) {
          filteredModels.forEach(m => selectedModels.delete(m.name));
        } else {
          filteredModels.forEach(m => selectedModels.add(m.name));
        }
        this.renderModelSelector({ preserveScroll: true });
      } else if (action === 'filter-models') {
        this.modelSelector.filterType = target.dataset.filter;
        this.renderModelSelector();
      } else if (action === 'apply-models') {
        this.applySelectedModels();
      }
    });
    
    const searchInput = backdrop.querySelector('[data-action="search-models"]');
    let isComposing = false;
    const applySearch = (input) => {
      if (!this.modelSelector || this.modelSelector.searchQuery === input.value) return;
      this.modelSelector.searchQuery = input.value;
      this.renderModelSelector();
      requestAnimationFrame(() => {
        const nextInput = document.querySelector('[data-action="search-models"]');
        nextInput?.focus();
        nextInput?.setSelectionRange(nextInput.value.length, nextInput.value.length);
      });
    };
    const debouncedSearch = (input) => {
      if (this._searchTimer) clearTimeout(this._searchTimer);
      this._searchTimer = setTimeout(() => {
        this._searchTimer = null;
        applySearch(input);
      }, 150);
    };
    searchInput?.addEventListener('compositionstart', () => { isComposing = true; });
    searchInput?.addEventListener('compositionend', (e) => {
      isComposing = false;
      applySearch(e.target);
    });
    searchInput?.addEventListener('input', (e) => {
      if (isComposing || e.isComposing) return;
      debouncedSearch(e.target);
    });
  }

  getFilteredModels() {
    const { allModels, searchQuery, filterType, modelCategories } = this.modelSelector;
    let filtered = allModels;
    
    if (filterType !== 'all') {
      filtered = filtered.filter(m => modelCategories[m.name] === filterType);
    }
    
    if (searchQuery) {
      const normalizeSearch = (value) => String(value).normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
      const query = normalizeSearch(searchQuery);
      filtered = filtered.filter((model) => normalizeSearch(model.name).includes(query));
    }
    
    return filtered;
  }

  async applySelectedModels() {
    const platform = this.activePlatform();
    if (!platform || !this.modelSelector) return;
    const { allModels, selectedModels, modelCategories, textOnly } = this.modelSelector;
    const modelsToAdd = allModels.filter((model) => selectedModels.has(model.name));
    for (const [category, key] of [['image', 'imageModels'], ['text', 'textModels']]) {
      if (textOnly && category === 'image') continue;
      const selected = modelsToAdd.filter((model) => modelCategories[model.name] === category).map((model) => model.name);
      platform[key] = [...platform[key].filter((name) => selected.includes(name)), ...selected.filter((name) => !platform[key].includes(name))];
    }
    platform.modelSettings ||= {};
    for (const model of modelsToAdd) platform.modelSettings[model.name] ||= { name: model.name, baseURL: '', apiKey: '' };
    for (const name of Object.keys(platform.modelSettings)) {
      if (!platform.imageModels?.includes(name) && !platform.textModels?.includes(name)) delete platform.modelSettings[name];
    }
    this.closeModelSelector();
    this.editingModels.clear();
    this.notifyApiSettingsChange(true);
    this.render({ preserveScroll: true });
  }

  handleDragStart(event) {
    const modelHandle = event.target.closest('.settings-model-drag');
    if (modelHandle) {
      this.draggedModel = {
        type: modelHandle.dataset.modelType,
        index: Number(modelHandle.dataset.modelIndex),
      };
      event.dataTransfer?.setData('text/plain', `model:${this.draggedModel.type}:${this.draggedModel.index}`);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      modelHandle.closest('.settings-model-item')?.classList.add('is-dragging');
      return;
    }
    const handle = event.target.closest('.settings-platform-drag');
    if (!handle) return;
    this.draggedPlatformId = handle.dataset.platformId;
    event.dataTransfer?.setData('text/plain', this.draggedPlatformId);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    handle.closest('.settings-platform-item')?.classList.add('is-dragging');
  }

  previewDrop(event) {
    const selector = this.draggedModel ? '.settings-model-item' : '.settings-platform-item';
    const source = this.root.querySelector(`${selector}.is-dragging`);
    const list = source?.parentElement;
    if (!list?.contains(event.target)) return null;
    const rows = [...list.children];
    const sourceIndex = rows.indexOf(source);
    const baseTop = source.getBoundingClientRect().top - source.offsetTop;
    const before = rows.findIndex((row) => event.clientY < baseTop + row.offsetTop + row.offsetHeight / 2);
    const insertion = before < 0 ? rows.length : before;
    const destination = insertion - Number(sourceIndex < insertion);
    const gap = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop - rows[0].offsetHeight : 0;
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

  handleDragOver(event) {
    if (!this.draggedModel && !this.draggedPlatformId) return;
    if (this.previewDrop(event) === null) return this.clearDragPreview();
    event.preventDefault();
  }

  async handleDrop(event) {
    if (this.draggedModel) {
      const destination = this.previewDrop(event);
      if (destination === null) return this.clearPlatformDrag();
      event.preventDefault();
      const key = this.draggedModel.type === 'image' ? 'imageModels' : 'textModels';
      const models = this.activePlatform()?.[key];
      const sourceIndex = this.draggedModel.index;
      if (!models || destination === sourceIndex) return this.clearPlatformDrag();
      const [model] = models.splice(sourceIndex, 1);
      models.splice(destination, 0, model);
      this.editingModels.clear();
      this.clearPlatformDrag();
      this.notifyApiSettingsChange(true);
      this.render({ preserveScroll: true });
      return;
    }
    const destination = this.previewDrop(event);
    if (destination === null) return this.clearPlatformDrag();
    event.preventDefault();
    const platforms = this.apiSettings.platforms;
    const sourceIndex = platforms.findIndex((item) => item.id === this.draggedPlatformId);
    if (sourceIndex < 0 || destination === sourceIndex) return this.clearPlatformDrag();
    const [platform] = platforms.splice(sourceIndex, 1);
    platforms.splice(destination, 0, platform);
    this.clearPlatformDrag();
    this.notifyApiSettingsChange(true);
    await this.saveApiSettings();
  }

  clearDragPreview() {
    this.root.querySelectorAll('.is-drag-preview, .is-drop-before, .is-drop-after').forEach((row) => {
      row.classList.remove('is-drag-preview', 'is-drop-before', 'is-drop-after');
      row.style.transform = '';
    });
  }

  clearPlatformDrag() {
    this.draggedPlatformId = null;
    this.draggedModel = null;
    this.clearDragPreview();
    this.root.querySelectorAll('.settings-platform-item.is-dragging, .settings-model-item.is-dragging')
      .forEach((item) => item.classList.remove('is-dragging'));
  }

  switchRow(name, title, description) {
    return `<label class="settings-option"><span><strong>${title}</strong><small>${description}</small></span><input type="checkbox" role="switch" data-setting="${name}" ${readSetting(name) ? 'checked' : ''}><span class="liq-well" aria-hidden="true"></span></label>`;
  }

  renderGeneral() {
    return `${this.generalNotice ? `<p class="settings-general-notice">${escapeHtml(this.generalNotice)}</p>` : ''}<div class="settings-general-groups">
      <section class="settings-general-group"><h2>基础设置</h2><div class="settings-general-grid">
        ${this.switchRow('loadRecent', '进入画布时恢复最近画布', '直接进入画布时恢复最近画布，应用首页始终进入灵感')}
        ${this.switchRow('preserveConnections', '复制节点时保持连线', '开启后，复制节点时会自动保持连线')}
        ${this.switchRow('outputToPreview', '输出至预览', '开启后，点击生成时会自动创建或复用“预览”节点')}
        ${this.switchRow('xDelete', 'X键删除节点', 'Blender玩家狂喜，选中节点后按X键可删除')}
      </div></section>
      <section class="settings-general-group"><h2>交互与显示</h2><div class="settings-general-grid">
        ${this.switchRow('showGenerationTime', '显示图片生成时间', '开启后，图片右上角常驻显示生成时间')}
        ${this.switchRow('wheelZoom', '鼠标滚轮缩放', '关闭后，滚轮改为上下滚动画布')}
        ${this.switchRow('nodeCardRadius', '节点卡片圆角', '开启后，节点卡片使用圆角样式')}
        ${this.switchRow('connectionFlow', '连线流动特效', '开启后，选中节点时相关连线会显示流动效果')}
        ${this.switchRow('nodeHoverMotion', '节点悬停放大', '开启后，悬停节点时会同时上浮并放大卡片')}
      </div></section>
    </div>`;
  }

  renderApi() {
    return this.apiTab === 'translate' ? this.renderTranslationApi() : this.renderGenerateApi();
  }

  renderApiTabs() {
    return `<div class="settings-tabs"><button class="${this.apiTab === 'generate' ? 'is-active' : ''}" data-action="api-tab" data-tab="generate">生成</button><button class="${this.apiTab === 'translate' ? 'is-active' : ''}" data-action="api-tab" data-tab="translate">优化</button></div>`;
  }

  renderModelRow(name, type, index, active, translation = false) {
    const config = active.modelSettings?.[name] || {};
    const editing = this.editingModels.has(`${type}:${index}`);
    const attrs = `data-model-type="${type}" data-model-index="${index}"`;
    const testButton = this.renderModelTestButton(name, type, index, active);
    return `<div class="settings-model-item${editing ? ' is-editing' : ''}" ${attrs}><i class="settings-model-drag" draggable="true" ${attrs} title="拖拽排序" aria-hidden="true">${this.icon('template-sort')}</i><span class="settings-model-label">${escapeHtml(config.name || name)}</span>${translation ? `<button class="settings-model-default${index === 0 ? ' is-default' : ''}" data-action="set-default-model" data-model-index="${index}" ${index === 0 ? 'disabled' : ''}>${index === 0 ? '默认' : '设为默认'}</button>` : ''}${editing ? `<button data-action="cancel-model-edit" ${attrs}>取消</button>` : ''}${testButton}<button data-action="edit-model" ${attrs} aria-label="${editing ? '完成编辑' : '编辑模型'}">${editing ? '完成' : this.icon('template-edit')}</button><button data-action="delete-model" ${attrs} aria-label="删除模型">${this.icon('template-delete')}</button>${editing ? `<div class="settings-model-fields"><label>模型 ID<input data-model-input ${attrs} value="${escapeHtml(name)}" placeholder="输入模型 ID"></label><label>显示名称<input data-model-field="name" ${attrs} value="${escapeHtml(config.name || name)}" placeholder="输入显示名称"></label><label>请求地址<input data-model-field="baseURL" ${attrs} value="${escapeHtml(config.baseURL || '')}" placeholder="留空使用全局请求地址"></label><label>API Key<div class="settings-model-key"><input data-model-field="apiKey" ${attrs} type="password" value="${escapeHtml(config.apiKey || '')}" placeholder="${escapeHtml(config.apiKeyMask || (config.hasApiKey ? '已保存（留空保持）' : '留空使用全局 API Key'))}" autocomplete="new-password">${config.hasApiKey ? `<button type="button" data-action="clear-model-key" ${attrs} aria-label="清除专属 API Key，改用全局 Key" title="清除专属 Key，改用全局 Key">${this.icon('template-delete')}</button>` : ''}</div></label></div>` : ''}</div>`;
  }

  renderConnectionMode(active) {
    return `<div class="settings-connection-mode"><span>连接方式</span><div class="settings-protocol-selector"><select data-field="connectionMode" aria-label="连接方式"><option value="system" ${active.connectionMode !== 'direct' ? 'selected' : ''}>跟随系统</option><option value="direct" ${active.connectionMode === 'direct' ? 'selected' : ''}>强制直连</option></select></div><button type="button" class="settings-connection-help" aria-label="连接方式说明" aria-describedby="settings-connection-tooltip">?<span id="settings-connection-tooltip" role="tooltip">跟随系统：使用当前系统或环境代理。<br>强制直连：忽略系统和环境代理。<br>仅影响当前平台，包含验证、模型拉取、生成及图片下载；验证立即使用当前选项，保存后用于后续任务，无需重启后端。<br>代理软件启用 TUN 或全局接管时，仍需在代理软件中配置直连规则。</span></button></div>`;
  }

  renderTranslationApi() {
    const active = this.activePlatform();
    if (!active) return `<div class="settings-api-page">${this.renderApiTabs()}<section class="settings-translation-empty settings-api-card"><strong>尚未配置优化 API</strong><small>添加一个专用平台，用于优化图片节点的提示词和文本节点的内容。</small><button class="settings-primary-button" data-action="add-platform">添加平台</button></section></div>`;
    const apiKeyPlaceholder = active.apiKeyMask || (active.hasApiKey ? '已保存' : '可不填写');
    const defaultError = !active.textModels?.[0]?.trim();
    const model = (name, index) => this.renderModelRow(name, 'text', index, active, true);
    return `<div class="settings-api-page">
      ${this.renderApiTabs()}
      <div class="settings-translation-content">
        <section class="settings-api-card settings-api-heading"><div><h2>${escapeHtml(active.name)}</h2><p>用于优化图片节点的提示词和文本节点的内容，不影响文本生成的模型配置。</p></div><div>${this.apiNotice ? `<span class="settings-api-notice is-${this.apiNoticeType || 'default'}">${escapeHtml(this.apiNotice)}</span>` : ''}<button class="settings-primary-button" data-action="save-platform">${this.icon('settings-data')}保存</button></div></section>
        <section class="settings-api-card settings-api-fields"><label><span>平台名称</span><input data-field="name" value="${escapeHtml(active.name)}"></label><label><span>请求地址</span><input data-field="baseURL" value="${escapeHtml(active.baseURL)}"></label><label><span>API Key</span><input data-field="apiKey" type="password" value="${escapeHtml(active.apiKey || '')}" placeholder="${escapeHtml(apiKeyPlaceholder)}" autocomplete="new-password"></label><div class="settings-verify-action-row"><button class="settings-outline-button" data-action="test-connection" ${this.apiVerifying ? 'disabled' : ''}>${this.apiVerifying === 'address' ? '验证中...' : '验证地址'}</button><button class="settings-outline-button" data-action="detect-protocol" ${this.apiVerifying ? 'disabled' : ''}>${this.apiVerifying === 'protocol' ? '验证中...' : '验证协议'}</button><div class="settings-protocol-selector"><select data-field="protocol" ${this.apiVerifying ? 'disabled' : ''}><option value="openai" ${(active.protocol || 'openai') === 'openai' ? 'selected' : ''}>OpenAI 直连</option><option value="apimart" ${active.protocol === 'apimart' ? 'selected' : ''}>APIMart 异步</option></select></div>${this.renderConnectionMode(active)}</div>${this.apiVerifyResult ? `<div class="settings-verify-result is-${this.apiVerifyType || 'default'}">${escapeHtml(this.apiVerifyResult)}</div>` : ''}</section>
        <section class="settings-api-card settings-model-fetch"><div><strong>文本模型</strong><small>从上游拉取后，只显示可配置的文本模型。</small></div><button class="settings-primary-button" data-action="fetch-models">${this.icon('settings-pull-models')}拉取模型</button></section>
        <section class="settings-api-card settings-model-card"><header><span>文本模型（首项为默认）</span><div class="settings-model-actions"><button class="settings-outline-button" data-action="add-model" data-model-type="text"><b>＋</b>手动添加</button></div></header><div>${(active.textModels || []).map(model).join('')}</div>${defaultError ? `<p class="settings-translation-error">默认模型不可用，请检查优化配置。</p>` : ''}</section>
      </div>
    </div>`;
  }

  renderGenerateApi() {
    const active = this.activePlatform();
    if (!active) return '<div class="settings-api-page"></div>';
    const platform = (item) => `<button class="settings-platform-item${item.id === active.id ? ' is-active' : ''}" data-action="select-platform" data-platform-id="${escapeHtml(item.id)}"><i class="settings-platform-drag" draggable="true" data-platform-id="${escapeHtml(item.id)}" title="拖拽排序" aria-hidden="true">${this.icon('template-sort')}</i><span>${escapeHtml(item.name)}</span></button>`;
    const model = (name, type, index) => this.renderModelRow(name, type, index, active);
    const modelCard = (title, type, models) => {
      const hasModels = models && models.length > 0;
      return `<section class="settings-api-card settings-model-card"><header><span>${title}</span><div class="settings-model-actions">${hasModels ? `<button class="settings-outline-button" data-action="clear-models" data-model-type="${type}">${this.icon('template-delete')}清空</button>` : ''}<button class="settings-outline-button" data-action="add-model" data-model-type="${type}"><b>＋</b>手动添加</button></div></header><div>${models.map((name, index) => model(name, type, index)).join('')}</div></section>`;
    };
    const apiKeyPlaceholder = active.apiKeyMask || (active.hasApiKey ? '已保存' : '可不填写');
    return `<div class="settings-api-page">
      <div class="settings-tabs"><button class="${this.apiTab === 'generate' ? 'is-active' : ''}" data-action="api-tab" data-tab="generate">生成</button><button class="${this.apiTab === 'translate' ? 'is-active' : ''}" data-action="api-tab" data-tab="translate">优化</button></div>
      <div class="settings-api-body">
        <aside class="settings-platforms">
          <header><span>平台列表</span><button data-action="add-platform" aria-label="新增平台">＋</button></header>
          <div>${this.apiSettings.platforms.map(platform).join('')}</div>
        </aside>
        <div class="settings-api-content">
          <section class="settings-api-card settings-api-heading">
            <div><h2>${escapeHtml(active.name)}</h2><p>配置基础信息、APIkey和可用模型</p></div>
            <div>${this.apiNotice ? `<span class="settings-api-notice is-${this.apiNoticeType || 'default'}">${escapeHtml(this.apiNotice)}</span>` : ''}<button class="settings-outline-button" data-action="delete-platform" ${this.apiSettings.platforms.length <= 1 ? 'disabled' : ''}>${this.icon('template-delete')}删除</button><button class="settings-primary-button" data-action="save-platform">${this.icon('settings-data')}保存</button></div>
          </section>
          <section class="settings-api-card settings-api-fields">
            <label><span>平台名称</span><input data-field="name" value="${escapeHtml(active.name)}"></label>
            <label><span>请求地址</span><input data-field="baseURL" value="${escapeHtml(active.baseURL)}"></label>
            <label><span>API Key</span><input data-field="apiKey" type="password" value="${escapeHtml(active.apiKey || '')}" placeholder="${escapeHtml(apiKeyPlaceholder)}" autocomplete="new-password"></label>
            <div class="settings-verify-action-row"><button class="settings-outline-button" data-action="test-connection" ${this.apiVerifying ? 'disabled' : ''}>${this.apiVerifying === 'address' ? '验证中...' : '验证地址'}</button><button class="settings-outline-button" data-action="detect-protocol" ${this.apiVerifying ? 'disabled' : ''}>${this.apiVerifying === 'protocol' ? '验证中...' : '验证协议'}</button><div class="settings-protocol-selector"><select data-field="protocol" ${this.apiVerifying ? 'disabled' : ''}><option value="openai" ${(active.protocol || 'openai') === 'openai' ? 'selected' : ''}>OpenAI 直连</option><option value="apimart" ${active.protocol === 'apimart' ? 'selected' : ''}>APIMart 异步</option></select></div>${this.renderConnectionMode(active)}</div>
            ${this.apiVerifyResult ? `<div class="settings-verify-result is-${this.apiVerifyType || 'default'}">${escapeHtml(this.apiVerifyResult)}</div>` : ''}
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
    const busy = this.storageBusy ? 'disabled' : '';
    const options = (prefix) => `<label class="settings-storage-option"><input type="checkbox" data-storage-option="${prefix}Config" ${this[`${prefix}Config`] ? 'checked' : ''}><span>配置</span></label><label class="settings-storage-option"><input type="checkbox" data-storage-option="${prefix}Project" ${this[`${prefix}Project`] ? 'checked' : ''}><span>全部画布和素材</span></label>`;
    return `<div class="settings-sections settings-storage-sections">
      <section class="settings-cache-card"><h3>数据目录</h3><input value="${escapeHtml(this.storage.dataDir || '正在读取...')}" disabled><div><button data-action="choose-storage-directory" ${busy}>${this.storageAction === 'directory' ? '处理中...' : '更换目录'}</button></div><p>更换目录会迁移全部数据；目标目录必须为空。</p></section>
      <section class="settings-storage-card"><h3>导出数据</h3><div class="settings-storage-options">${options('storageExport')}</div><div><button data-action="export-storage" ${busy}>${this.storageAction === 'export' ? '<i class="settings-inline-spinner"></i>导出中...' : '导出 ZIP'}</button></div><p>勾选配置时，ZIP 含 API Key 明文，请勿分享。</p></section>
      <section class="settings-storage-card"><h3>导入数据</h3><div class="settings-storage-options">${options('storageImport')}</div><div><input data-storage-import type="file" accept=".zip,application/zip" hidden><button data-action="import-storage" ${busy}>${this.storageAction === 'import' ? '<i class="settings-inline-spinner"></i>导入中...' : '从 ZIP 导入'}</button></div><p>导入会覆盖所选数据，并自动备份当前数据；仅支持当前版本导出的多画布数据包。</p></section>
      ${this.storageNotice ? `<p class="settings-storage-notice">${escapeHtml(this.storageNotice)}</p>` : ''}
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

  renderStorageConfirmation() {
    const action = this.storageConfirmation?.action;
    if (!action) return '';
    const isImport = action === 'import';
    return `<section class="settings-storage-popover" role="alertdialog" aria-labelledby="settings-storage-title"><h3 id="settings-storage-title">${isImport ? '导入数据' : '更换数据目录'}</h3><p>${isImport ? '导入会覆盖所选配置或全部画布和素材，并自动创建备份。' : '更换目录会迁移全部数据，原目录将保留。'}</p><div><button class="settings-primary-button" data-action="confirm-storage-action">继续</button><button class="settings-outline-button" data-action="cancel-storage-action">取消</button></div></section>`;
  }

  render({ preserveScroll = false } = {}) {
    const scrollTop = preserveScroll
      ? this.root.querySelector('.settings-main > main')?.scrollTop ?? 0
      : 0;
    const pages = { general: `<div class="settings-general-page">${this.renderGeneral()}</div>`, api: this.renderApi(), data: `<div class="settings-data-page">${this.renderData()}</div>`, about: this.renderAbout() };
    const nav = [['general', 'settings', '通用'], ['api', 'settings-api', 'API配置'], ['data', 'settings-data', '数据保存'], ['about', 'settings-about', '关于']]
      .map(([page, icon, label]) => `<button data-action="page" data-page="${page}" class="${this.page === page ? 'is-active' : ''}">${this.icon(icon)}<span>${label}</span></button>`).join('');
    const sponsor = this.sponsorOpen ? `<div class="settings-sponsor-backdrop" data-action="close-sponsor-backdrop"><div class="settings-sponsor-dialog" role="dialog" aria-modal="true" aria-label="赞助作者"><header><h2>赞助作者</h2><button class="settings-close" data-action="close-sponsor" aria-label="关闭">${this.icon('template-close')}</button></header><main><figure><img src="/settings-assets/支付宝.png" alt="支付宝二维码"><figcaption>支付宝</figcaption></figure><figure><img src="/settings-assets/微信.png" alt="微信二维码"><figcaption>微信</figcaption></figure></main><footer>感谢支持</footer></div></div>` : '';
    this.unmountLiquidToggles?.();
    this.unmountLiquidToggles = null;
    this.root.innerHTML = `<div class="settings-backdrop" data-action="backdrop"></div><div class="settings-panel" role="dialog" aria-modal="true" aria-label="设置"><header><h1>设置</h1><button class="settings-close" data-action="close" aria-label="关闭">${this.icon('template-close')}</button></header><div class="settings-main"><nav>${nav}</nav><main>${pages[this.page]}</main></div></div>${this.renderDeleteConfirmation()}${this.renderStorageConfirmation()}${sponsor}`;
    if (preserveScroll) this.root.querySelector('.settings-main > main').scrollTop = scrollTop;
    const general = this.root.querySelector('.settings-general-page');
    if (general && this.root.classList.contains('is-open')) {
      import('./LiquidToggle.tsx').then(({ mountLiquidToggles }) => {
        if (general.isConnected && this.root.classList.contains('is-open')) {
          this.unmountLiquidToggles = mountLiquidToggles(general);
        }
      }).catch((cause) => console.error('液态开关加载失败', cause));
    }
  }

  destroy() {
    this.unmountLiquidToggles?.();
    this.unmountLiquidToggles = null;
    this.unsubscribeSettingsNotice?.();
    this.unsubscribeSettingsNotice = null;
    this.root.remove();
  }
}
