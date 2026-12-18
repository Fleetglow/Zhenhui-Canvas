import { escapeHtml, getConfirmationAnchor } from './utils.js';
import { loadGeneralSettings, readSetting, subscribeGeneralSettingsNotice, writeSetting } from './settingsStore.js';
import { apiSettingsSnapshot, fetchApiSettings } from './api-settings-runtime.js';
import { modelDisplayName } from './PlatformResolver.js';
import { generationCountMenu, generationParamOption, generationResolutionMenu } from './generation-param-menu.js';
import { trapFocus } from './focusTrap.js';
import diskIcon from './assets/settings-disk.svg?raw';
import storageIcon from './assets/settings-storage.svg?raw';
import sortIcon from './assets/settings-sort.svg?raw';
import testConnectionIcon from './assets/settings-test-connection.svg?raw';
import chevronDownIcon from './assets/settings-chevron-down.svg?raw';
import chevronRightIcon from './assets/settings-chevron-right.svg?raw';
import moveUpIcon from './assets/settings-move-up.svg?raw';
import moveDownIcon from './assets/settings-move-down.svg?raw';
import cloudDownloadIcon from './assets/settings-cloud-download.svg?raw';

const SETTINGS_ICONS = {
  'settings-disk': diskIcon,
  'settings-storage': storageIcon,
  'settings-sort': sortIcon,
  'settings-test-connection': testConnectionIcon,
  'settings-chevron-down': chevronDownIcon,
  'settings-chevron-right': chevronRightIcon,
  'settings-move-up': moveUpIcon,
  'settings-move-down': moveDownIcon,
  'settings-cloud-download': cloudDownloadIcon,
};

const PREFERENCE_SAVE_DELAY = 450;
const connectionAddress = (value) => (value || '').trim().replace(/\/+$/, '');
// 与服务端判空规则一致，纯不可见字符不算重新填写密钥。
const hasTypedKey = (value) => /[^\p{C}\p{Z}\s]/u.test(value || '');

function mergeModelPreferences(base, changes) {
  const merged = { ...base, ...changes };
  for (const kind of ['image', 'text']) {
    if (changes[kind]) merged[kind] = { ...base[kind], ...changes[kind] };
  }
  return merged;
}

function defaultApiSettings() {
  return {
    activePlatformId: 'plato-ai',
    platforms: [
      { id: '63355', name: '63355', baseURL: 'https://', protocol: 'openai', imageModels: [], textModels: [] },
      { id: 'plato-ai', name: '柏拉图AI', baseURL: 'https://', protocol: 'openai', imageModels: ['gpt-image-2', 'gpt-image-gemini-3-flash'], textModels: ['gpt-5.5', 'deepseek-v3.2'] },
      { id: 'apikui', name: 'APIkui', baseURL: 'https://', protocol: 'openai', imageModels: [], textModels: [] },
    ],
    modelPreferences: {
      priority: [],
      image: { rememberSelection: true, platformId: '', modelId: '', quality: '自动', resolution: '1K', ratio: '3:4', count: 1, background: 'opaque' },
      text: { rememberSelection: true, platformId: '', modelId: '' },
    },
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
    this.preferenceTab = 'priority';
    this.apiSettings = defaultApiSettings();
    this.savedApiSettings = null;
    this.selectedPlatformId = '';
    this.collapsedGroups = new Set();
    this.dirtyPlatform = false;
    this.apiSaving = false;
    this.pendingModelPreferences = {};
    this.preferenceSaveTimer = null;
    this.preferenceNotice = '';
    this.fetchController = null;
    this.keyAddresses = new WeakMap();
    this.apiLoaded = false;
    this.apiLoading = false;
    this.apiLoadError = '';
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
    this.modelConnectionResults = new Map();
    this.supplierConfirmation = null;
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
    this.draggedPriority = null;
    this.root = document.createElement('div');
    this.root.className = 'settings-root';
    document.body.appendChild(this.root);
    this.root.addEventListener('click', (event) => this.handleClick(event));
    this.root.addEventListener('scroll', (event) => {
      if (this.preferenceTrigger && event.target.matches('.settings-main > main')
        && this.preferenceTrigger.getBoundingClientRect().top !== this.preferenceTriggerTop) this.closePreferenceMenu();
    }, true);
    this.handlePreferenceResize = () => this.closePreferenceMenu();
    this.handlePreferencePageHide = () => {
      if (this.preferenceSaveTimer !== null) void this.flushModelPreferences(true);
    };
    window.addEventListener('resize', this.handlePreferenceResize);
    window.addEventListener('pagehide', this.handlePreferencePageHide);
    this.root.addEventListener('focusout', (event) => {
      const dropdown = event.target.closest('.settings-startup-dropdown[open]');
      if (dropdown && event.relatedTarget && !dropdown.contains(event.relatedTarget)) dropdown.open = false;
      if (this.preferenceMenu?.contains(event.target) && event.relatedTarget
        && event.relatedTarget !== this.preferenceTrigger && !this.preferenceMenu.contains(event.relatedTarget)) {
        this.closePreferenceMenu();
      }
    });
    this.root.addEventListener('change', (event) => this.handleChange(event));
    this.root.addEventListener('keydown', (event) => {
      const handle = event.target.closest('.settings-priority-drag');
      if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const index = Number(handle.dataset.priorityIndex);
      void this.movePriorityModel(index, index + (event.key === 'ArrowUp' ? -1 : 1));
    });
    this.root.addEventListener('input', (event) => this.handleInput(event));
    this.root.addEventListener('dragstart', (event) => this.handleDragStart(event));
    this.root.addEventListener('dragover', (event) => this.handleDragOver(event));
    this.root.addEventListener('drop', (event) => this.handleDrop(event));
    this.root.addEventListener('dragend', () => this.clearPlatformDrag());
    this.handleEscape = (event) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !this.root.classList.contains('is-open') || this.root.closest('[inert]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      const dropdown = this.root.querySelector('.settings-startup-dropdown[open]');
      if (dropdown) {
        dropdown.open = false;
        dropdown.querySelector('summary').focus();
      } else if (this.closePreferenceMenu(true)) {
        return;
      } else if (this.supplierEditor) {
        this.closeSupplierEditor();
      } else if (this.modelSelector) {
        this.closeModelSelector();
      } else if (this.sponsorOpen) {
        this.sponsorOpen = false;
        this.render();
      } else if (this.supplierConfirmation) {
        this.dismissSupplierConfirmation();
      } else if (this.storageConfirmation) {
        this.storageConfirmation = null;
        this.storageFile = null;
        this.render();
      } else if (this.fetchController || this.apiVerifyController) {
        this.cancelFetch();
        this.cancelApiVerification();
        this.render({ preserveScroll: true });
      } else {
        this.close();
      }
    };
    document.addEventListener('keydown', this.handleEscape, true);
    // 设置被对齐/断线时重渲染通用分页：只改界面状态、不动其他分页，并保留滚动位置，
    // 避免用户正在输入 API Key 时丢焦点与未提交内容。
    // 这条通道是「界面」用的，因此首页（没有 toast 宿主）也能看到提示。
    this.unsubscribeSettingsNotice = subscribeGeneralSettingsNotice(({ message } = {}) => {
      this.generalNotice = message || '';
      if (this.page === 'general' && this.root.classList.contains('is-open')) this.render({ preserveScroll: true });
    });
  }

  icon(name) {
    const source = SETTINGS_ICONS[name]
      || this.icons[name];
    if (!source) return '';
    const svg = name === 'logo' ? source : source
      .replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"')
      .replace(/(fill|stroke)="#(?:1C2024|FCFCFD)"/gi, '$1="currentColor"');
    return `<span class="settings-icon">${svg}</span>`;
  }

  activePlatform() {
    return this.apiSettings.platforms.find((platform) => platform.id === this.selectedPlatformId) || null;
  }

  activeGroup(id) {
    const platform = this.activePlatform();
    return platform?.groups.find((group) => group.id === id);
  }

  markPlatformDirty() {
    this.dirtyPlatform = true;
    this.apiNotice = '有未保存的更改';
    this.apiNoticeType = '';
    clearTimeout(this.apiNoticeTimer);
    this.cancelFetch();
    this.cancelApiVerification();
    this.modelConnectionResults.clear();
    const notice = this.root.querySelector('.settings-api-notice');
    if (notice) {
      notice.className = 'settings-api-notice';
      notice.textContent = this.apiNotice;
    }
    const save = this.root.querySelector('[data-action="save-platform"]');
    if (save) save.disabled = this.apiSaving;
  }

  acceptApiSettings(settings) {
    this.savedApiSettings = settings;
    this.apiSettings = {
      ...settings,
      platforms: settings.platforms.map((platform) => this.editablePlatform(platform)),
      modelPreferences: mergeModelPreferences(
        mergeModelPreferences(settings.modelPreferences || defaultApiSettings().modelPreferences, this.writingModelPreferences || {}),
        this.pendingModelPreferences,
      ),
    };
    if (!this.apiSettings.platforms.some(({ id }) => id === this.selectedPlatformId)) {
      this.selectedPlatformId = settings.activePlatformId || this.apiSettings.platforms[0]?.id || '';
    }
    this.onApiSettingsChange?.(apiSettingsSnapshot(settings));
  }

  leavePlatform({ discard = false } = {}) {
    if (this.apiSaving) return false;
    if (this.dirtyPlatform && !discard && !window.confirm('当前平台有未保存的更改。要放弃更改吗？')) return false;
    if (this.dirtyPlatform && this.savedApiSettings) this.acceptApiSettings(this.savedApiSettings);
    this.dirtyPlatform = false;
    this.apiNotice = '';
    clearTimeout(this.apiNoticeTimer);
    this.cancelFetch();
    this.cancelApiVerification();
    this.modelConnectionResults.clear();
    return true;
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
    if (this.apiLoading) return;
    this.apiLoading = true;
    this.apiLoadError = '';
    const renderApi = () => {
      if (!this.root.classList.contains('is-open') || !['api', 'preference'].includes(this.page)) return;
      const restoreFocus = this.root.contains(document.activeElement);
      this.render({ preserveScroll: true });
      if (restoreFocus && !this.root.contains(document.activeElement)) {
        (this.root.querySelector('[data-action="retry-api-load"]') || this.root.querySelector('.settings-close'))?.focus();
      }
    };
    renderApi();
    try {
      if (this.preferenceRequest || (this.preferenceSaveTimer !== null && !this.preferenceSaveFailed)) {
        await this.flushModelPreferences(true);
      }
      const settings = await fetchApiSettings();
      this.acceptApiSettings(settings);
      this.apiLoaded = true;
      this.apiNotice = '';
    } catch (error) {
      this.apiLoadError = `配置读取失败：${error.message}`;
    } finally {
      this.apiLoading = false;
      renderApi();
    }
  }

  savablePlatform({ hasApiKey, hasSavedApiKey, apiKeyMask, modelSettings, groups, imageCapabilities, configuredModels, ...platform }) {
    return {
      ...platform,
      ...(groups && { groups: groups.map(({ hasApiKey, hasSavedApiKey, apiKeyMask, ...group }) => group) }),
      modelSettings: Object.fromEntries(Object.entries(modelSettings || {}).map(([id, { hasApiKey, hasSavedApiKey, apiKeyMask, ...model }]) => [id, model])),
    };
  }

  editablePlatform(platform) {
    const redact = (item) => ({ ...item, apiKey: (item.hasSavedApiKey ?? item.hasApiKey) ? null : '' });
    const draft = {
      ...structuredClone(platform), apiKey: '',
      ...(platform.id && { groups: (platform.groups || [{ id: 'default', name: '默认分组', baseURL: '', imageModels: platform.imageModels || [], textModels: platform.textModels || [] }]).map((group) => redact(structuredClone(group))) }),
      modelSettings: Object.assign(Object.create(null), Object.fromEntries(Object.entries(platform.modelSettings || {}).map(([id, model]) => [id, redact(model)]))),
    };
    this.keyAddresses.set(draft, connectionAddress(draft.baseURL));
    for (const group of draft.groups || []) {
      const address = group.baseURL || draft.baseURL;
      this.keyAddresses.set(group, connectionAddress(address));
      for (const id of [...group.imageModels, ...group.textModels]) {
        const model = draft.modelSettings[id];
        if (model) this.keyAddresses.set(model, connectionAddress(model.baseURL || address));
      }
    }
    return draft;
  }

  async saveApiSettings(update) {
    if (!this.apiLoaded || this.apiLoading || this.apiLoadError || this.apiSaving) return;
    const active = this.activePlatform();
    if (!update && (!active || !this.checkSupplierConnection(active, { allGroups: true }))) return;
    const payload = update || { platform: this.savablePlatform(active) };
    const keepDraft = Boolean(update?.order && this.dirtyPlatform);
    const restoreSaveFocus = document.activeElement?.matches('[data-action="save-platform"]');
    this.cancelFetch();
    this.cancelApiVerification();
    clearTimeout(this.apiNoticeTimer);
    this.apiSaving = true;
    this.apiNotice = '正在保存…';
    this.apiNoticeType = '';
    this.render({ preserveScroll: true });
    try {
      if (this.preferenceRequest || Object.keys(this.pendingModelPreferences).length) await this.flushModelPreferences(true);
      const response = await fetch('/api/settings/platforms', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const settings = await response.json();
      if (!response.ok) throw new Error(typeof settings.detail === 'string' ? settings.detail : `HTTP ${response.status}`);
      this.acceptApiSettings(settings);
      if (keepDraft) {
        const index = this.apiSettings.platforms.findIndex(({ id }) => id === active.id);
        if (index >= 0) this.apiSettings.platforms[index] = active;
        else this.apiSettings.platforms.push(active);
        this.selectedPlatformId = active.id;
      }
      this.dirtyPlatform = keepDraft;
      this.modelConnectionResults.clear();
      this.apiNotice = keepDraft ? '顺序已保存，平台仍有未保存的更改' : '已保存';
      this.apiNoticeType = 'success';
      if (!keepDraft) {
        this.apiNoticeTimer = setTimeout(() => {
          this.apiNotice = '';
          const notice = this.root.querySelector('.settings-api-notice');
          if (notice) notice.textContent = '';
        }, 3000);
      }
      return true;
    } catch (error) {
      this.apiNotice = `保存失败：${error.message}`;
      this.apiNoticeType = 'error';
      return false;
    } finally {
      this.apiSaving = false;
      this.render({ preserveScroll: true });
      if (restoreSaveFocus && this.root.classList.contains('is-open')) {
        const button = this.root.querySelector('[data-action="save-platform"]:not(:disabled)')
          || this.root.querySelector('.settings-platform-item.is-active');
        button?.focus({ preventScroll: true });
      }
    }
  }

  open(trigger) {
    this.returnFocus = trigger || document.activeElement;
    // 上一轮的告警不带进这一次会话视图：它描述的是当时那次写入，不是当前状态。
    this.generalNotice = '';
    this.root.classList.add('is-open');
    this.render();
    loadGeneralSettings().then(() => {
      if (this.root.classList.contains('is-open') && this.page === 'general') this.render({ preserveScroll: true });
    });
    this.loadApiSettings();
    if (this.page === 'data') this.loadStorage();
  }

  close(force = false) {
    if (!force && !this.leavePlatform()) return;
    this.closePreferenceMenu();
    if (this.preferenceRequest || Object.keys(this.pendingModelPreferences).length) {
      void this.flushModelPreferences(true);
    }
    this.cancelApiVerification();
    this.cancelFetch();
    this.closeSupplierEditor();
    this.sponsorOpen = false;
    this.supplierConfirmation = null;
    this.storageConfirmation = null;
    this.storageFile = null;
    this.closeModelSelector();
    this.root.classList.remove('is-open');
    this.unmountLiquidToggles?.();
    this.unmountLiquidToggles = null;
    this.focusTrap?.release();
    this.focusTrap = null;
    this.focusTrapTarget = null;
    this.returnFocus?.focus?.();
  }

  closeModelSelector() {
    const groupId = this.modelSelector?.groupId;
    this.modelSelector = null;
    const backdrop = this.root.querySelector('.model-selector-backdrop');
    backdrop?.remove();
    if (backdrop) {
      this.syncFocusTrap();
      this.groupControl('fetch-models', groupId)?.focus({ preventScroll: true });
    }
  }

  async handleClick(event) {
    if (this.apiSaving || this.modelSelector || event.target.closest('.model-selector-backdrop')) return;
    if (this.supplierEditor && !event.target.closest('.settings-supplier-editor')) return;
    const preferenceMenu = event.target.closest('.settings-preference-menu');
    if (preferenceMenu) {
      const option = event.target.closest('.generation-param-option[data-key]');
      if (option) this.selectPreferenceOption(option);
      return;
    }
    const dropdown = this.root.querySelector('.settings-startup-dropdown[open]');
    if (dropdown && !dropdown.contains(event.target)) dropdown.open = false;
    const target = event.target.closest('[data-action]');
    if (target?.dataset.action !== 'toggle-preference-menu') this.closePreferenceMenu();
    if (this.supplierConfirmation && !event.target.closest('.settings-supplier-popover')) {
      this.dismissSupplierConfirmation();
      return;
    }
    if (!target) return;

    const actions = {
      'close': () => this.close(),
      'startup-page': () => {
        const select = target.closest('details').querySelector('[data-startup-page]');
        select.value = target.dataset.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        this.render({ preserveScroll: true });
        this.root.querySelector('.settings-startup-dropdown summary')?.focus({ preventScroll: true });
      },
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
      'page': () => {
        if (target.dataset.page === this.page || !this.leavePlatform()) return;
        if (this.page === 'preference' && this.preferenceSaveTimer !== null) void this.flushModelPreferences(true);
        this.page = target.dataset.page;
        this.generalNotice = '';
        this.render();
        this.root.querySelector('[data-page="' + this.page + '"]')?.focus({ preventScroll: true });
        if (this.page === 'data') this.loadStorage();
      },
      'retry-api-load': () => this.loadApiSettings(),
      'select-platform': () => {
        const { platformId } = target.dataset;
        if (platformId === this.selectedPlatformId) return;
        if (this.dirtyPlatform) {
          this.openSupplierConfirmation(target, { switchToPlatformId: platformId });
          return;
        }
        this.switchPlatform(platformId);
      },
      'add-platform': () => {
        if (!this.leavePlatform()) return;
        const id = `platform-${crypto.randomUUID()}`;
        this.apiSettings.platforms.push(this.editablePlatform({ id, name: '新API', baseURL: 'https://', protocol: 'openai' }));
        this.selectedPlatformId = id;
        this.markPlatformDirty();
        this.render();
        this.root.querySelector('[data-field="name"]')?.select();
      },
      'delete-platform': () => {
        const platform = this.activePlatform();
        if (!platform) return;
        if (!this.savedApiSettings.platforms.some(({ id }) => id === platform.id)) {
          if (this.leavePlatform()) this.render({ preserveScroll: true });
          return;
        }
        this.openSupplierConfirmation(target, { platformId: platform.id });
      },
      'cancel-supplier-action': () => this.dismissSupplierConfirmation(),
      'confirm-supplier-action': () => this.confirmSupplierAction(),
      'save-and-switch-platform': async () => {
        const platformId = this.supplierConfirmation?.switchToPlatformId;
        if (platformId === undefined) return;
        this.dismissSupplierConfirmation();
        if (await this.saveApiSettings()) this.switchPlatform(platformId);
      },
      'save-platform': () => this.saveApiSettings(),
      'preference-tab': () => {
        this.preferenceTab = target.dataset.tab;
        this.render({ preserveScroll: true });
        this.root.querySelector(`[data-action="preference-tab"][data-tab="${CSS.escape(this.preferenceTab)}"]`)?.focus({ preventScroll: true });
      },
      'toggle-preference-menu': () => this.togglePreferenceMenu(target),
      'add-priority-model': () => this.addPriorityModel(),
      'retry-model-preferences': () => this.flushModelPreferences(true),
      'remove-priority-model': () => this.removePriorityModel(Number(target.dataset.index)),
      'add-group': () => this.openGroupEditor(target),
      'close-supplier-editor': () => this.closeSupplierEditor(),
      'clear-editor-api-key': () => {
        const label = target.closest('[data-editor-api-key]');
        const input = label?.querySelector('[data-editor-field="apiKey"]');
        if (!input) return;
        input.value = '';
        input.dataset.clearKey = 'true';
        delete input.dataset.keyFilled;
        input.placeholder = input.dataset.fallback;
        input.setCustomValidity('');
        label.closest('form').querySelector('[data-editor-field="baseURL"]').setCustomValidity('');
        target.hidden = true;
        input.focus({ preventScroll: true });
      },
      'edit-group': () => this.openGroupEditor(target, this.activeGroup(target.dataset.groupId)),
      'toggle-group': () => {
        const id = target.dataset.groupId;
        if (this.collapsedGroups.has(id)) this.collapsedGroups.delete(id);
        else this.collapsedGroups.add(id);
        this.render({ preserveScroll: true });
        this.groupControl('toggle-group', id)?.focus({ preventScroll: true });
      },
      'move-group': () => {
        const groups = this.activePlatform().groups;
        const index = groups.findIndex(({ id }) => id === target.dataset.groupId);
        const next = index + Number(target.dataset.direction);
        if (index < 0 || !groups[next]) return;
        [groups[index], groups[next]] = [groups[next], groups[index]];
        this.markPlatformDirty();
        this.render({ preserveScroll: true });
      },
      'delete-group': () => this.openSupplierConfirmation(target, { groupId: target.dataset.groupId }),
      'add-model': () => this.openModelEditor(target),
      'edit-model': () => this.openModelEditor(target, Number(target.dataset.modelIndex)),
      'fetch-models': () => this.fetchModels(target.dataset.groupId),
      'test-connection': () => this.testConnection(target.dataset.groupId),
      'test-model-connection': () => this.testModelConnection(target.dataset.modelType, Number(target.dataset.modelIndex), target.dataset.groupId),
      'detect-protocol': () => this.detectProtocol(),
      'set-default-model': () => {
        const models = this.activePlatform()?.textModels;
        const index = Number(target.dataset.modelIndex);
        if (!models?.[index] || index <= 0) return;
        models.unshift(models.splice(index, 1)[0]);
        this.markPlatformDirty();
        this.render({ preserveScroll: true });
      },
      'clear-models': () => this.openClearModelsConfirmation(target),
      'delete-model': () => {
        const { groupId, modelType, modelIndex } = target.dataset;
        const models = this.activeGroup(groupId)?.[this.modelListKey(modelType)];
        if (!models?.[modelIndex]) return;
        const [modelId] = models.splice(Number(modelIndex), 1);
        this.removeUnusedModel(modelId);
        this.markPlatformDirty();
        this.render({ preserveScroll: true });
      },
    };

    const handler = actions[target.dataset.action];
    if (handler) {
      // [§3.2 复核结论] 这里是**意料外异常**的最后一道网，不是静默失败点，故刻意只记 console：
      // 面板内所有可能失败的异步动作（saveApiSettings / testConnection / detectProtocol /
      // fetchModels）都已各自 try/catch 并写成面板内联提示
      // （apiNotice / apiVerifyResult），从不向外抛。且本面板有明确约定「不依赖宿主 toast」
      // —— 首页（project-home.js）也会实例化它，而首页没有 toast 通道。
      // 若在此接 errorHandler.show：首页静默失效，画布页则可能与内联提示重复。
      try { await handler(); } catch (err) { console.error("settings action 失败:", err); }
    }
  }

  handleChange(event) {
    const rememberGroup = event.target.dataset.preferenceRemember;
    if (rememberGroup) {
      this.updateNodePreference(rememberGroup, 'rememberSelection', event.target.checked, `[data-preference-remember="${rememberGroup}"]`);
      return;
    }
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
    if (field === 'protocol' || field === 'connectionMode') {
      if (this.apiSaving) return;
      this.activePlatform()[field] = event.target.value;
      this.markPlatformDirty();
      this.render({ preserveScroll: true });
      return;
    }
    const name = event.target.dataset.setting;
    const settingName = name || (event.target.hasAttribute('data-startup-page') ? 'startupPage' : '');
    if (!settingName) return;
    const value = name ? event.target.checked : event.target.value;
    this.generalNotice = '';
    writeSetting(settingName, value);
    this.onChange?.(settingName, readSetting(settingName));
    if (settingName === 'reduceMotion') {
      this.render({ preserveScroll: true });
      this.root.querySelector('[data-setting="reduceMotion"]')?.focus({ preventScroll: true });
    }
  }

  handleInput(event) {
    const field = event.target.dataset.field;
    const platform = this.activePlatform();
    if (this.apiSaving || !platform || !['name', 'baseURL', 'apiKey'].includes(field)) return;
    const refresh = this.fetchController || this.apiVerifying || this.apiVerifyResult || this.modelConnectionResults.size;
    platform[field] = event.target.value;
    if (field === 'apiKey' && hasTypedKey(platform.apiKey)) this.keyAddresses.set(platform, connectionAddress(platform.baseURL));
    this.markPlatformDirty();
    if (refresh) {
      const { selectionStart, selectionEnd } = event.target;
      this.render({ preserveScroll: true });
      const input = this.root.querySelector(`[data-field="${field}"]`);
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(selectionStart, selectionEnd);
      return;
    }
    if (field === 'name') {
      const title = this.root.querySelector('.settings-api-heading h2');
      const active = this.root.querySelector('.settings-platform-item.is-active span');
      if (title) title.textContent = platform.name || '新API';
      if (active) active.textContent = platform.name || '新API';
    }
  }

  modelListKey(type) {
    return type === 'image' ? 'imageModels' : 'textModels';
  }

  groupsFor(platform = this.activePlatform()) {
    return platform?.groups || (platform ? [platform] : []);
  }

  removeUnusedModel(id) {
    if (!this.groupsFor().some((group) => group.imageModels?.includes(id) || group.textModels?.includes(id))) {
      delete this.activePlatform().modelSettings[id];
    }
  }

  groupControl(action, id) {
    return [...this.root.querySelectorAll(`[data-action="${action}"]`)].find((button) => button.dataset.groupId === id);
  }

  switchPlatform(platformId) {
    if (!this.leavePlatform({ discard: true })) return;
    this.selectedPlatformId = platformId;
    this.render({ preserveScroll: true });
    this.root.querySelector('.settings-platform-item.is-active')?.focus({ preventScroll: true });
  }

  openSupplierConfirmation(button, action) {
    this.cancelFetch();
    const anchor = getConfirmationAnchor(button, Math.min(280, window.innerWidth - 16));
    this.supplierConfirmation = { ...action, anchor };
    this.render({ preserveScroll: true });
  }

  openClearModelsConfirmation(button) {
    const { groupId, modelType } = button.dataset;
    const models = this.activeGroup(groupId)?.[this.modelListKey(modelType)];
    if (!models?.length) return;
    this.openSupplierConfirmation(button, { groupId, modelType });
  }

  dismissSupplierConfirmation() {
    const confirmation = this.supplierConfirmation;
    if (!confirmation) return;
    this.supplierConfirmation = null;
    this.render({ preserveScroll: true });
    const { switchToPlatformId, groupId, modelType } = confirmation;
    if (switchToPlatformId !== undefined) {
      this.root.querySelector(`[data-action="select-platform"][data-platform-id="${CSS.escape(switchToPlatformId)}"]`)?.focus({ preventScroll: true });
      return;
    }
    const action = modelType ? 'clear-models' : groupId !== undefined ? 'delete-group' : 'delete-platform';
    const buttons = this.root.querySelectorAll(`button[data-action="${action}"]`);
    [...buttons].find(({ dataset }) => dataset.groupId === groupId && dataset.modelType === modelType)?.focus({ preventScroll: true });
  }

  async confirmSupplierAction() {
    const { switchToPlatformId, platformId, groupId, modelType } = this.supplierConfirmation || {};
    this.supplierConfirmation = null;
    if (switchToPlatformId !== undefined) {
      this.switchPlatform(switchToPlatformId);
    } else if (modelType) {
      const models = this.activeGroup(groupId)?.[this.modelListKey(modelType)];
      if (models?.length) {
        for (const id of models.splice(0)) this.removeUnusedModel(id);
        this.markPlatformDirty();
      }
      this.render({ preserveScroll: true });
      const addButtons = this.root.querySelectorAll('[data-action="add-model"]');
      [...addButtons].find(({ dataset }) => dataset.groupId === groupId && dataset.modelType === modelType)?.focus({ preventScroll: true });
    } else if (groupId !== undefined) {
      const platform = this.activePlatform();
      const group = this.activeGroup(groupId);
      if (group && platform.groups.length > 1) {
        platform.groups = platform.groups.filter(({ id }) => id !== groupId);
        for (const id of [...group.imageModels, ...group.textModels]) this.removeUnusedModel(id);
        this.collapsedGroups.delete(groupId);
        this.markPlatformDirty();
      }
      this.render({ preserveScroll: true });
    } else if (platformId) {
      await this.saveApiSettings({ deleteId: platformId });
    }
  }

  checkSupplierConnection(platform, { group, modelId, allGroups = false } = {}) {
    const saved = this.savedApiSettings?.platforms.find(({ id }) => id === platform.id);
    const platformAddress = connectionAddress(platform.baseURL);
    const typedPlatformKey = hasTypedKey(platform.apiKey);
    const savedPlatformKey = saved?.hasSavedApiKey ?? saved?.hasApiKey;
    const changedKeyAddress = (item, address) => (item.apiKey === null || hasTypedKey(item.apiKey))
      && this.keyAddresses.get(item) !== connectionAddress(address);
    const reject = (label, allowClear = false) => {
      this.apiNotice = `${label}的请求地址需要对应的 API Key，请重新填写${allowClear ? '或清除原密钥' : ''}`;
      this.apiNoticeType = 'error';
      this.render({ preserveScroll: true });
      return false;
    };
    if (typedPlatformKey ? changedKeyAddress(platform, platformAddress)
      : savedPlatformKey && connectionAddress(saved.baseURL) !== platformAddress) return reject('平台');

    const groups = allGroups ? platform.groups : group ? [group] : [];
    for (const item of groups) {
      const address = item.baseURL || platform.baseURL;
      if (changedKeyAddress(item, address)) return reject(`分组「${item.name}」`, true);
      const ids = allGroups ? [...item.imageModels, ...item.textModels] : modelId ? [modelId] : [];
      for (const id of ids) {
        const model = platform.modelSettings[id];
        if (!model) continue;
        if (changedKeyAddress(model, model.baseURL || address)) return reject(`模型「${id}」`, true);
        const modelAddress = connectionAddress(model.baseURL);
        if (model.apiKey || model.apiKey === null || !modelAddress || modelAddress === platformAddress
          || modelAddress === connectionAddress(address)) continue;
        const sourceId = model.sourceId || id;
        const savedModel = saved?.modelSettings?.[sourceId];
        const savedGroup = saved?.groups?.find((group) => group.imageModels?.includes(sourceId) || group.textModels?.includes(sourceId));
        const usesPlatformKey = !item.baseURL && item.apiKey === '' && (typedPlatformKey || savedPlatformKey);
        // 保留旧模型已保存的连接。独立地址只有在原先也继承平台密钥时才能继续继承。
        if (modelAddress !== connectionAddress(savedModel?.baseURL) || (usesPlatformKey && (
          typedPlatformKey || savedModel?.hasSavedApiKey || savedModel?.hasApiKey || savedGroup?.baseURL
          || savedGroup?.hasSavedApiKey || savedGroup?.hasApiKey
        ))) return reject(`模型「${id}」`);
      }
    }
    return true;
  }

  cancelFetch() {
    this.fetchController?.abort();
    this.fetchController = null;
    this.fetchingGroupId = undefined;
  }

  connectionDraft(platform, group) {
    return {
      baseURL: platform.baseURL, apiKey: platform.apiKey || '', connectionMode: platform.connectionMode || 'system',
      ...(group && group !== platform && { groupId: group.id, groupBaseURL: group.baseURL, groupApiKey: group.apiKey }),
    };
  }

  async fetchModels(groupId) {
    const platform = this.activePlatform();
    const group = this.activeGroup(groupId);
    if (!platform || !group || this.supplierEditor || this.modelSelector || this.supplierConfirmation) return;
    if (this.fetchController && this.fetchingGroupId === groupId) {
      this.cancelFetch();
      this.render({ preserveScroll: true });
      return;
    }
    if (!this.checkSupplierConnection(platform, { group })) return;
    this.cancelFetch();
    this.cancelApiVerification();
    const controller = new AbortController();
    this.fetchController = controller;
    this.fetchingGroupId = groupId;
    this.render({ preserveScroll: true });
    try {
      const response = await fetch('/api/settings/platforms/' + encodeURIComponent(platform.id) + '/fetch-models', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify(this.connectionDraft(platform, group)),
      });
      const data = await response.json();
      if (this.fetchController !== controller) return;
      if (this.supplierEditor || this.supplierConfirmation || this.modelSelector) return;
      if (!response.ok) throw new Error(data.detail || '无法获取模型列表');
      this.showModelSelector([...(data.imageModels || []).map((name) => ({ name, type: 'image' })), ...(data.textModels || []).map((name) => ({ name, type: 'text' }))], groupId);
    } catch (error) {
      if (this.fetchController !== controller) return;
      this.apiNotice = '获取模型失败：' + error.message;
      this.apiNoticeType = 'error';
    } finally {
      if (this.fetchController === controller) {
        this.cancelFetch();
        this.render({ preserveScroll: true });
      }
    }
  }

  modelConnectionKey(type, model, platform, group) {
    return JSON.stringify([platform.id, group.id, type, model]);
  }

  renderModelTestButton(name, type, index, platform, group) {
    const key = this.modelConnectionKey(type, name, platform, group);
    const result = this.modelConnectionResults.get(key);
    const testing = this.apiModelVerifying === key;
    const title = escapeHtml(testing ? '取消模型测试' : result?.message || '测试连接');
    const icon = testing ? '<span class="settings-inline-spinner" aria-hidden="true"></span>'
      : result ? (result.status === 'success' ? '✓' : '×') : this.icon('settings-test-connection');
    return `<button type="button" data-action="test-model-connection" data-group-id="${escapeHtml(group.id)}" data-model-type="${type}" data-model-index="${index}" title="${title}" aria-label="${title}" data-status="${result?.status || ''}" ${testing ? 'aria-busy="true"' : ''} ${this.apiVerifying && !testing ? 'disabled' : ''}>${icon}</button>`;
  }

  cancelApiVerification() {
    // 取消后由调用方刷新按钮，可按需恢复输入焦点。
    this.apiModelVerifying = '';
    this.apiVerifyController?.abort();
    this.apiVerifyController = null;
    this.apiVerifying = '';
    this.apiVerifyResult = '';
    this.apiVerifyType = '';
    this.apiVerifyGroupId = undefined;
  }

  async testModelConnection(type, index, groupId) {
    const platform = this.activePlatform();
    const group = this.activeGroup(groupId);
    const model = group?.[this.modelListKey(type)]?.[index];
    if (!model) return;
    const key = this.modelConnectionKey(type, model, platform, group);
    if (this.apiModelVerifying === key) {
      this.cancelApiVerification();
      this.render({ preserveScroll: true });
      return;
    }
    if (this.apiVerifying || !this.checkSupplierConnection(platform, { group, modelId: model })) return;
    this.cancelFetch();
    this.cancelApiVerification();
    const controller = new AbortController();
    this.apiVerifyController = controller;
    this.apiVerifying = 'model';
    const config = platform.modelSettings[model] || {};
    this.apiModelVerifying = key;
    this.render({ preserveScroll: true });
    try {
      const response = await fetch('/api/settings/platforms/' + encodeURIComponent(platform.id) + '/test-model-connection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ model, modelType: type, ...this.connectionDraft(platform, group), modelBaseURL: config.baseURL || '', modelApiKey: config.apiKey === null ? null : config.apiKey || '', sourceId: config.sourceId || model }),
      });
      const data = await response.json();
      if (this.apiVerifyController !== controller) return;
      this.modelConnectionResults.set(this.apiModelVerifying, { status: response.ok && data.ok ? 'success' : 'error', message: data.message || data.detail || '连接检测失败' });
    } catch {
      if (this.apiVerifyController !== controller) return;
      this.modelConnectionResults.set(this.apiModelVerifying, { status: 'error', message: '无法完成本地检测请求' });
    } finally {
      if (this.apiVerifyController === controller) { this.apiVerifyController = null; this.apiVerifying = ''; this.apiModelVerifying = ''; this.render({ preserveScroll: true }); }
    }
  }

  async testConnection(groupId) {
    const platform = this.activePlatform();
    const group = this.activeGroup(groupId);
    if (!platform || (groupId !== undefined && !group)) return;
    if (this.apiVerifying === 'address' && this.apiVerifyGroupId === groupId) {
      this.cancelApiVerification();
      this.render({ preserveScroll: true });
      return;
    }
    if (!this.checkSupplierConnection(platform, { group })) return;
    this.cancelFetch();
    this.cancelApiVerification();
    const controller = new AbortController();
    this.apiVerifyController = controller;
    this.apiVerifying = 'address';
    this.apiVerifyGroupId = groupId;
    this.render({ preserveScroll: true });
    try {
      const platformId = platform.id;
      const response = await fetch(`/api/settings/platforms/${encodeURIComponent(platformId)}/test-connection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.connectionDraft(platform, group)),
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
    if (this.apiVerifying === 'protocol') {
      this.cancelApiVerification();
      this.render({ preserveScroll: true });
      return;
    }
    if (!this.checkSupplierConnection(platform)) return;
    this.cancelFetch();
    this.cancelApiVerification();
    const controller = new AbortController();
    this.apiVerifyController = controller;
    this.apiVerifying = 'protocol';
    this.apiVerifyResult = '';
    this.render({ preserveScroll: true });
    try {
      const platformId = platform.id;
      const response = await fetch(`/api/settings/platforms/${encodeURIComponent(platformId)}/detect-protocol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.connectionDraft(platform)),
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
      this.dirtyPlatform = true;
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

  showModelSelector(allModels, groupId) {
    const platform = this.activePlatform();
    if (!platform) return;
    const existing = new Map();
    for (const group of this.groupsFor()) for (const [type, key] of [['image', 'imageModels'], ['text', 'textModels']]) {
      for (const name of group[key] || []) existing.set(name, type);
    }
    const visibleModels = [];
    const modelCategories = Object.create(null);

    for (const model of allModels) {
      const name = String(model.name || "").trim();
      if (!name || modelCategories[name]) continue;
      const category = existing.get(name) || model.type || 'text';
      if (category === 'video') continue;
      modelCategories[name] = category;
      visibleModels.push({ name, existing: existing.has(name) });
    }

    this.modelSelector = {
      allModels: visibleModels,
      searchQuery: "",
      filterType: 'all',
      selectedModels: new Set(),
      existing,
      groupId,
      modelCategories,
    };
    this.renderModelSelector();
  }

  renderModelSelector({ preserveScroll = false } = {}) {
    if (!this.modelSelector) return;
    const oldDialog = this.root.querySelector('.model-selector-backdrop');
    const focused = oldDialog?.contains(document.activeElement) ? document.activeElement : null;
    const scrollTop = preserveScroll ? oldDialog?.querySelector('.model-selector-body').scrollTop ?? 0 : 0;

    const { allModels, searchQuery, filterType, selectedModels, modelCategories } = this.modelSelector;
    const filteredModels = this.getFilteredModels();
    const totals = {
      all: allModels.length,
      image: allModels.filter((model) => modelCategories[model.name] === 'image').length,
      text: allModels.filter((model) => modelCategories[model.name] === 'text').length,
    };
    const selected = { all: selectedModels.size, image: 0, text: 0 };
    for (const name of selectedModels) selected[modelCategories[name]] += 1;
    const availableModels = filteredModels.filter((model) => !model.existing);
    const allSelected = availableModels.length > 0 && availableModels.every((model) => selectedModels.has(model.name));
    const someSelected = availableModels.some((model) => selectedModels.has(model.name));
    const check = this.icon('template-check');

    const modelItem = (model) => {
      const isChecked = model.existing || selectedModels.has(model.name);
      return `<button type="button" class="model-selector-item" role="checkbox" aria-checked="${isChecked}" data-model-name="${escapeHtml(model.name)}" ${model.existing ? 'disabled title="已导入"' : ''}>
        <span class="model-selector-checkbox" aria-hidden="true">${check}</span>
        <span class="model-selector-label">${escapeHtml(model.name)}</span>
      </button>`;
    };
    
    const html = `<div class="model-selector-backdrop" data-action="close-model-selector-backdrop">
      <div class="model-selector-dialog" role="dialog" aria-modal="true" aria-label="从上游拉取的模型">
        <header class="model-selector-header">
          <div class="model-selector-title">
            <h2>从上游拉取的模型</h2>
            <p>共${allModels.length}个模型</p>
          </div>
          <button type="button" class="settings-close" data-action="close-model-selector" aria-label="关闭">
            ${this.icon('template-close')}
          </button>
        </header>
        <div class="model-selector-toolbar">
          <div class="model-selector-search">
            ${this.icon('template-search')}
            <input type="text" placeholder="按名称搜索模型" aria-label="按名称搜索模型" data-action="search-models" value="${escapeHtml(searchQuery)}">
          </div>
          <div class="model-selector-filters">
            <button type="button" class="model-selector-filter" aria-pressed="${filterType === 'all'}" data-action="filter-models" data-filter="all">全部 <span>${selected.all}/${totals.all}</span></button>
            <button type="button" class="model-selector-filter" aria-pressed="${filterType === 'image'}" data-action="filter-models" data-filter="image">图像 <span>${selected.image}/${totals.image}</span></button>
            <button type="button" class="model-selector-filter" aria-pressed="${filterType === 'text'}" data-action="filter-models" data-filter="text">文本 <span>${selected.text}/${totals.text}</span></button>
          </div>
        </div>
        <div class="model-selector-body">
          ${filteredModels.length > 0 ? `
            <button type="button" class="model-selector-item is-select-all" role="checkbox" aria-checked="${allSelected ? 'true' : someSelected ? 'mixed' : 'false'}" data-action="toggle-all-models" ${availableModels.length ? '' : 'disabled'}>
              <span class="model-selector-checkbox" aria-hidden="true">${check}</span>
              <span class="model-selector-label">全选</span>
            </button>
            <div class="model-selector-list">${filteredModels.map(modelItem).join('')}</div>
          ` : '<div class="model-selector-empty">未找到匹配的模型</div>'}
        </div>
        <footer class="model-selector-footer">
          <span class="model-selector-status">已选择 ${selected.all} 个模型</span>
          <div class="model-selector-actions">
            <button type="button" class="settings-outline-button" data-action="close-model-selector">取消</button>
            <button type="button" class="settings-primary-button" data-action="apply-models" ${selectedModels.size === 0 ? 'disabled' : ''}>导入模型</button>
          </div>
        </footer>
      </div>
    </div>`;
    
    oldDialog?.remove();
    this.root.insertAdjacentHTML('beforeend', html);
    const backdrop = this.root.querySelector('.model-selector-backdrop');
    this.syncFocusTrap();
    backdrop.querySelector('.model-selector-body').scrollTop = scrollTop;
    if (focused?.dataset.modelName) {
      backdrop.querySelector(`[data-model-name="${CSS.escape(focused.dataset.modelName)}"]`)?.focus({ preventScroll: true });
    } else if (focused?.dataset.filter) {
      backdrop.querySelector(`[data-filter="${focused.dataset.filter}"]`)?.focus({ preventScroll: true });
    } else if (focused?.matches('[data-action="toggle-all-models"]')) {
      backdrop.querySelector('[data-action="toggle-all-models"]')?.focus({ preventScroll: true });
    } else if (!oldDialog) {
      backdrop.querySelector('[data-action="search-models"]')?.focus({ preventScroll: true });
    }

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
        if (this.modelSelector.existing.has(modelName)) return;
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
        for (const { name } of availableModels) {
          if (allSelected) selectedModels.delete(name);
          else selectedModels.add(name);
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
      const restoreFocus = document.activeElement === input;
      this.modelSelector.searchQuery = input.value;
      this.renderModelSelector();
      if (restoreFocus) {
        const nextInput = this.root.querySelector('[data-action="search-models"]');
        nextInput.focus({ preventScroll: true });
        nextInput.setSelectionRange(input.selectionStart, input.selectionEnd);
      }
    };
    searchInput?.addEventListener('compositionstart', () => { isComposing = true; });
    searchInput?.addEventListener('compositionend', (e) => {
      isComposing = false;
      applySearch(e.target);
    });
    searchInput?.addEventListener('input', (e) => {
      if (isComposing || e.isComposing) return;
      applySearch(e.target);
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

  applySelectedModels() {
    const group = this.activeGroup(this.modelSelector?.groupId);
    if (!group || !this.modelSelector) return;
    const { selectedModels, modelCategories, existing, groupId } = this.modelSelector;
    if (!selectedModels.size) return;
    const platform = this.activePlatform();
    for (const category of ['image', 'text']) {
      const key = this.modelListKey(category);
      for (const name of selectedModels) if (!existing.has(name) && modelCategories[name] === category && !group[key].includes(name)) group[key].push(name);
    }
    platform.modelSettings ||= {};
    for (const name of selectedModels) if (!existing.has(name)) platform.modelSettings[name] ||= { name, baseURL: '', apiKey: '' };
    this.closeModelSelector();
    this.markPlatformDirty();
    this.render({ preserveScroll: true });
    this.groupControl('fetch-models', groupId)?.focus({ preventScroll: true });
  }

  handleDragStart(event) {
    if (this.apiSaving) {
      event.preventDefault();
      return;
    }
    this.closePreferenceMenu();
    const priorityHandle = event.target.closest('.settings-priority-drag');
    if (priorityHandle) {
      this.draggedPriority = Number(priorityHandle.dataset.priorityIndex);
      priorityHandle.closest('.settings-priority-row')?.classList.add('is-dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', priorityHandle.dataset.priorityIndex);
      }
      return;
    }
    const modelHandle = event.target.closest('.settings-model-drag');
    if (modelHandle) {
      this.draggedModel = {
        groupId: modelHandle.dataset.groupId,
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
    const selector = this.draggedPriority !== null ? '.settings-priority-row' : this.draggedModel ? '.settings-model-item' : '.settings-platform-item';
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
    if (!this.draggedModel && this.draggedPriority === null && !this.draggedPlatformId) return;
    if (this.previewDrop(event) === null) return this.clearDragPreview();
    event.preventDefault();
  }

  async handleDrop(event) {
    if (this.draggedPriority !== null) {
      const destination = this.previewDrop(event);
      if (destination === null) return this.clearPlatformDrag();
      event.preventDefault();
      const source = this.draggedPriority;
      if (source === destination) return this.clearPlatformDrag();
      this.clearPlatformDrag();
      this.movePriorityModel(source, destination);
      return;
    }
    if (this.draggedModel) {
      const destination = this.previewDrop(event);
      if (destination === null) return this.clearPlatformDrag();
      event.preventDefault();
      const key = this.modelListKey(this.draggedModel.type);
      const models = this.activeGroup(this.draggedModel.groupId)?.[key];
      const sourceIndex = this.draggedModel.index;
      if (!models || destination === sourceIndex) return this.clearPlatformDrag();
      const [model] = models.splice(sourceIndex, 1);
      models.splice(destination, 0, model);
      this.clearPlatformDrag();
      this.markPlatformDirty();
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
    this.saveApiSettings({ order: platforms.map(({ id }) => id) });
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
    this.draggedPriority = null;
    this.clearDragPreview();
    this.root.querySelectorAll('.settings-platform-item.is-dragging, .settings-model-item.is-dragging, .settings-priority-row.is-dragging')
      .forEach((item) => item.classList.remove('is-dragging'));
  }

  switchRow(name, title, description) {
    return `<label class="settings-option"><span><strong>${title}</strong><small>${description}</small></span><input type="checkbox" role="switch" data-setting="${name}" ${readSetting(name) ? 'checked' : ''}><span class="liq-well" aria-hidden="true"></span></label>`;
  }

  startupPageRow() {
    const pages = [['recentCanvas', '上一次打开的画布'], ['inspiration', '灵感'], ['chat', '对话'], ['projects', '画布列表'], ['history', '历史']];
    const selected = readSetting('startupPage');
    const label = pages.find(([value]) => value === selected)?.[1];
    return `<div class="settings-option settings-startup-option"><span><strong>启动应用时加载页面</strong><small>启动应用后，默认显示的页面</small></span>
      <details class="settings-startup-dropdown">
        <summary class="generation-param-trigger" aria-label="启动应用后显示的页面：${label}"><span class="generation-option-label">${label}</span>${this.icon('arrow-down')}</summary>
        <select data-startup-page aria-label="启动应用后显示的页面" hidden>${pages.map(([value, name]) => `<option value="${value}" ${selected === value ? 'selected' : ''}>${name}</option>`).join('')}</select>
        <div class="generation-param-menu generation-param-menu-model" role="group" aria-label="启动页面">
          ${pages.map(([value, name]) => `<button type="button" class="generation-param-option${selected === value ? ' is-selected' : ''}" data-action="startup-page" data-value="${value}" aria-pressed="${selected === value}"><span class="generation-option-label">${name}</span><span class="generation-option-dot${selected === value ? ' is-visible' : ''}"></span></button>`).join('')}
        </div>
      </details></div>`;
  }

  renderGeneral() {
    return `${this.generalNotice ? `<p class="settings-general-notice">${escapeHtml(this.generalNotice)}</p>` : ''}<div class="settings-general-groups">
      <section class="settings-general-group"><h2>基础设置</h2><div class="settings-general-grid">
        ${this.startupPageRow()}
        ${this.switchRow('reduceMotion', '减少动画效果', '减少应用中的过渡动画')}
        ${this.switchRow('muteFeedback', '关闭反馈音效', '减少应用中的反馈提示音效')}
      </div></section>
      <section class="settings-general-group"><h2>画布交互</h2><div class="settings-general-grid">
        ${this.switchRow('showGenerationTime', '显示图片生成时间', '开启后，图片右上角常驻显示生成时间')}
        ${this.switchRow('wheelZoom', '鼠标滚轮缩放', '关闭后，滚轮改为上下滚动画布')}
        ${this.switchRow('preserveConnections', '复制节点时保持连线', '开启后，复制节点时会自动保持连线')}
        ${this.switchRow('nodeCardRadius', '节点卡片圆角', '开启后，节点卡片使用圆角样式')}
        ${this.switchRow('connectionFlow', '连线流动特效', '开启后，选中节点时相关连线会显示流动效果')}
        ${this.switchRow('nodeHoverMotion', '节点悬停放大', '开启后，悬停节点时会同时上浮并放大卡片')}
        ${this.switchRow('xDelete', 'X键删除节点', 'Blender玩家狂喜，选中节点后按X键可删除')}
      </div></section>
    </div>`;
  }

  renderApi() {
    if (!this.apiLoaded || this.apiLoading || this.apiLoadError) {
      return `<div class="settings-sections">${this.renderApiLoadStatus()}</div>`;
    }
    return this.renderGenerateApi();
  }

  renderApiLoadStatus() {
    return `<section class="settings-api-card settings-api-fields">
      <p role="status">${escapeHtml(this.apiLoadError || '正在读取 API 配置…')}</p>
      ${this.apiLoadError ? '<button type="button" class="settings-outline-button" data-action="retry-api-load">重试</button>' : ''}
    </section>`;
  }

  priorityPlatforms(platforms, index) {
    const used = new Map();
    this.apiSettings.modelPreferences.priority.forEach(({ platformId, modelId }, position) => {
      if (position === index) return;
      if (!used.has(platformId)) used.set(platformId, new Set());
      used.get(platformId).add(modelId);
    });
    return platforms.map((platform) => ({
      ...platform,
      textModels: platform.textModels.filter((id) => !used.get(platform.id)?.has(id)),
    })).filter((platform) => platform.textModels.length);
  }

  renderPreferenceButton(group, field, label, disabled, index) {
    const attrs = index === undefined ? '' : `data-index="${index}"`;
    const names = { platform: '平台', model: '模型', resolution: '画质、清晰度和比例', count: '张数和背景' };
    return `<div class="generation-param-group settings-preference-param">
      <button class="generation-param-trigger" type="button" data-action="toggle-preference-menu" data-group="${group}" data-field="${field}" ${attrs} aria-expanded="false" aria-label="${escapeHtml(`${names[field]}：${label}`)}" title="${escapeHtml(label)}" ${disabled ? 'disabled' : ''}>
        ${this.icon(field)}<span class="generation-option-label">${escapeHtml(label)}</span>
      </button>
    </div>`;
  }

  renderPriorityPreferences(platforms) {
    const { priority } = this.apiSettings.modelPreferences;
    const canAdd = this.priorityPlatforms(platforms).length > 0;
    const entries = priority.map(({ platformId, modelId }, index) => {
      const platform = this.apiSettings.platforms.find((item) => item.id === platformId);
      const available = platforms.some((item) => item.id === platformId && item.textModels.includes(modelId));
      const alternatives = this.priorityPlatforms(platforms, index);
      const hasModels = alternatives.some((item) => item.id === platformId);
      const name = Object.hasOwn(platform?.modelSettings || {}, modelId) ? platform.modelSettings[modelId].name : modelId;
      return `<article class="settings-priority-row">
        <span class="settings-priority-index">${String(index + 1).padStart(2, '0')}</span>
        <button type="button" class="settings-priority-drag" draggable="true" data-priority-index="${index}" aria-label="拖动或按上下方向键调整优先顺序">${this.icon('settings-sort')}</button>
        <div>
          ${this.renderPreferenceButton('priority', 'platform', platform?.name || '选择平台', !alternatives.length, index)}
          ${this.renderPreferenceButton('priority', 'model', name || modelId, !hasModels, index)}
          ${available ? '' : '<small>暂不可用</small>'}
        </div>
        <button type="button" class="settings-group-icon-button" data-action="remove-priority-model" data-index="${index}" aria-label="移除模型" title="移除模型">${this.icon('template-delete')}</button>
      </article>`;
    }).join('');
    return `<section class="settings-api-card settings-preference-panel">
      <header class="settings-preference-heading">
        <div><h2>模型调用顺序</h2><p>用于提示词优化、翻译和对话命名。先尝试优先列表中的模型，再按供应商顺序尝试其他可用模型。失败后若改用另一家供应商，原请求内容会发送给该供应商。</p></div>
        <button type="button" class="settings-outline-button" data-action="add-priority-model" ${canAdd ? '' : 'disabled'}>${this.icon('template-add')}添加模型</button>
      </header>
      ${!platforms.some((item) => item.textModels.length) ? this.renderNoPreferenceModels('文本') : ''}
      ${entries ? `<div class="settings-priority-list">${entries}</div>` : ''}
    </section>`;
  }

  renderNoPreferenceModels(type = '') {
    return `<p class="settings-preference-empty">暂无可用${type}模型。<button type="button" class="settings-inline-link" data-action="page" data-page="api">前往供应商</button></p>`;
  }

  preferencePlatform(kind, snapshot, id) {
    const platforms = snapshot.platforms.filter((platform) => platform[kind === 'image' ? 'imageModels' : 'textModels'].length);
    return platforms.find((platform) => platform.id === id)
      || platforms.find((platform) => platform.id === snapshot.activePlatformId) || platforms[0];
  }

  renderNodePreferenceCard(kind, title, snapshot) {
    const preference = this.apiSettings.modelPreferences[kind];
    const image = kind === 'image';
    const platform = this.preferencePlatform(kind, snapshot, preference.platformId);
    const models = platform?.[image ? 'imageModels' : 'textModels'] || [];
    const model = platform?.id === preference.platformId && models.includes(preference.modelId) ? preference.modelId : models[0];
    const disabled = preference.rememberSelection;
    const button = (field, label, unavailable = false) => this.renderPreferenceButton(kind, field, label, disabled || unavailable);
    const transparent = platform?.imageCapabilities?.[model]?.background !== false && preference.background === 'transparent';
    const unavailable = (preference.platformId && preference.platformId !== platform?.id) || (preference.modelId && preference.modelId !== model);
    return `<section class="settings-node-preference-card">
      <header><strong>${title}</strong><label class="settings-preference-remember"><span>记忆上次选择</span><input type="checkbox" role="switch" data-preference-remember="${kind}" ${preference.rememberSelection ? 'checked' : ''}><span class="liq-well" aria-hidden="true"></span></label></header>
      <div class="settings-node-preference-controls${preference.rememberSelection ? ' is-remembering' : ''}">
        ${button('platform', platform?.name || '选择平台', !platform)}
        ${button('model', model ? modelDisplayName(platform, model) : '选择模型', !models.length)}
        ${image ? button('resolution', `${preference.quality}·${preference.resolution}·${preference.ratio}`) : ''}
        ${image ? button('count', `${preference.count}张·${transparent ? '透明' : '默认'}`) : ''}
      </div>
      ${!models.length ? this.renderNoPreferenceModels()
        : unavailable ? '<p class="settings-preference-empty">原先的默认模型已不可用，固定设置将使用当前显示的选项。</p>' : ''}
    </section>`;
  }

  renderPreferences() {
    const snapshot = apiSettingsSnapshot(this.savedApiSettings || {});
    const isPriority = this.preferenceTab === 'priority';
    return `<div class="settings-preferences-page">
      <div class="settings-tabs" role="tablist" aria-label="偏好设置">
        <button type="button" role="tab" aria-selected="${isPriority}" class="${isPriority ? 'is-active' : ''}" data-action="preference-tab" data-tab="priority">模型优先级</button>
        <button type="button" role="tab" aria-selected="${!isPriority}" class="${isPriority ? '' : 'is-active'}" data-action="preference-tab" data-tab="nodes">生成参数</button>
      </div>
      ${!this.apiLoaded || this.apiLoading || this.apiLoadError ? this.renderApiLoadStatus()
        : isPriority ? this.renderPriorityPreferences(snapshot.platforms) : `<section class="settings-api-card settings-preference-panel">
          <header class="settings-preference-heading"><div><h2>节点参数设置</h2><p>创建新节点时的默认参数设置</p></div></header>
          <div class="settings-node-preference-grid">${this.renderNodePreferenceCard('image', '图像节点', snapshot)}${this.renderNodePreferenceCard('text', '文本节点 LLM', snapshot)}</div>
        </section>`}
      <p class="settings-preference-notice" role="status">${escapeHtml(this.preferenceNotice)}</p>
      <button type="button" class="settings-inline-link settings-preference-retry" data-action="retry-model-preferences" ${this.preferenceSaveFailed ? '' : 'hidden'}>重试保存</button>
    </div>`;
  }

  refreshPreferences(focus) {
    if (!this.root.classList.contains('is-open') || this.page !== 'preference') return;
    this.render({ preserveScroll: true });
    const target = focus && this.root.querySelector(focus);
    (target && !target.disabled ? target : this.root.querySelector('.settings-tabs .is-active'))?.focus({ preventScroll: true });
  }

  queueModelPreferences(changes, focus) {
    this.apiSettings.modelPreferences = mergeModelPreferences(this.apiSettings.modelPreferences, changes);
    this.pendingModelPreferences = mergeModelPreferences(this.pendingModelPreferences, changes);
    this.setPreferenceNotice('');
    this.refreshPreferences(focus);
    clearTimeout(this.preferenceSaveTimer);
    this.preferenceSaveTimer = setTimeout(() => {
      this.preferenceSaveTimer = null;
      void this.flushModelPreferences();
    }, PREFERENCE_SAVE_DELAY);
  }

  setPreferenceNotice(message, failed = false) {
    this.preferenceNotice = message;
    this.preferenceSaveFailed = failed;
    const notice = this.root.querySelector('.settings-preference-notice');
    if (notice) notice.textContent = message;
    const retry = this.root.querySelector('[data-action="retry-model-preferences"]');
    if (retry) {
      if (!failed && retry === document.activeElement) this.root.querySelector('.settings-tabs .is-active')?.focus();
      retry.hidden = !failed;
    }
  }

  async flushModelPreferences(immediate = false) {
    do {
      if (immediate) {
        clearTimeout(this.preferenceSaveTimer);
        this.preferenceSaveTimer = null;
      }
      if (!this.preferenceRequest) {
        if (this.preferenceSaveTimer !== null || !Object.keys(this.pendingModelPreferences).length) return true;
        const changes = this.pendingModelPreferences;
        this.pendingModelPreferences = {};
        this.writingModelPreferences = changes;
        this.preferenceRequest = this.writeModelPreferences(changes).finally(() => {
          this.preferenceRequest = null;
          this.writingModelPreferences = null;
        });
      }
      if (!await this.preferenceRequest) return false;
    } while (true);
  }

  async writeModelPreferences(changes) {
    this.setPreferenceNotice('正在保存…');
    try {
      const response = await fetch('/api/settings/model-preferences', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelPreferences: changes }),
        keepalive: true,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${response.status}`);
      this.savedApiSettings.modelPreferences = data.modelPreferences;
      this.apiSettings.modelPreferences = mergeModelPreferences(data.modelPreferences, this.pendingModelPreferences);
      this.onApiSettingsChange?.(apiSettingsSnapshot(data));
      this.setPreferenceNotice(Object.keys(this.pendingModelPreferences).length ? '' : '已保存');
      return true;
    } catch (error) {
      this.pendingModelPreferences = mergeModelPreferences(changes, this.pendingModelPreferences);
      this.setPreferenceNotice(`保存失败，更改已保留。${error.message}`, true);
      return false;
    }
  }

  togglePreferenceMenu(trigger) {
    const wasOpen = this.preferenceTrigger === trigger;
    this.closePreferenceMenu();
    if (!wasOpen) this.openPreferenceMenu(trigger);
  }

  openPreferenceMenu(trigger, activeOption) {
    if (!trigger || trigger.disabled) return;
    const { group, field, index } = trigger.dataset;
    const snapshot = apiSettingsSnapshot(this.savedApiSettings);
    const preferences = this.apiSettings.modelPreferences;
    const list = (key, options, selected) => options.map(([value, label]) => generationParamOption(key, value, label, value === selected)).join('');
    let content;
    if (group === 'priority') {
      const entry = preferences.priority[index];
      const platforms = this.priorityPlatforms(snapshot.platforms, Number(index));
      const platform = platforms.find(({ id }) => id === entry.platformId);
      if (field === 'platform') {
        content = list('platformId', platforms.map(({ id, name }) => [id, name]), entry.platformId);
      } else {
        content = list('modelId', platform.textModels.map((id) => [id, modelDisplayName(platform, id)]), entry.modelId);
      }
    } else {
      const preference = preferences[group];
      const modelsKey = group === 'image' ? 'imageModels' : 'textModels';
      const platform = this.preferencePlatform(group, snapshot, preference.platformId);
      const models = platform?.[modelsKey] || [];
      const model = platform?.id === preference.platformId && models.includes(preference.modelId) ? preference.modelId : models[0];
      if (field === 'platform') {
        content = list('platformId', snapshot.platforms.filter((item) => item[modelsKey].length).map(({ id, name }) => [id, name]), platform?.id);
      } else if (field === 'model') {
        content = list('modelId', models.map((id) => [id, modelDisplayName(platform, id)]), model);
      } else if (field === 'resolution') {
        content = generationResolutionMenu(preference);
      } else {
        content = generationCountMenu(preference, { background: platform?.imageCapabilities?.[model]?.background !== false });
      }
    }
    if (!content) return;
    const menu = document.createElement('div');
    menu.id = 'settings-preference-menu';
    menu.className = `settings-preference-menu generation-param-menu generation-param-menu-${field}`;
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', trigger.getAttribute('aria-label') || trigger.textContent.trim());
    menu.innerHTML = content;
    trigger.setAttribute('aria-controls', menu.id);
    trigger.setAttribute('aria-expanded', 'true');
    trigger.after(menu);
    this.preferenceTrigger = trigger;
    this.preferenceMenu = menu;
    const rect = trigger.getBoundingClientRect();
    this.preferenceTriggerTop = rect.top;
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 16;
    const above = menu.offsetHeight > spaceBelow && spaceAbove > spaceBelow;
    menu.style.maxHeight = `${Math.max(0, Math.min(menu.offsetHeight, above ? spaceAbove : spaceBelow))}px`;
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${above ? rect.top - menu.offsetHeight - 8 : rect.bottom + 8}px`;
    const option = activeOption && [...menu.querySelectorAll('[data-key]')].find(({ dataset }) => dataset.key === activeOption.key && dataset.value === activeOption.value);
    (option || menu.querySelector('.is-selected') || menu.querySelector('button'))?.focus({ preventScroll: true });
    const focused = menu.querySelector(':focus');
    if (focused && focused.offsetTop + focused.offsetHeight > menu.clientHeight) {
      menu.scrollTop = focused.offsetTop + focused.offsetHeight - menu.clientHeight;
    }
  }

  closePreferenceMenu(restoreFocus = false) {
    const trigger = this.preferenceTrigger;
    if (!trigger) return false;
    this.preferenceMenu.remove();
    this.preferenceMenu = null;
    this.preferenceTrigger = null;
    trigger.removeAttribute('aria-controls');
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
    return true;
  }

  selectPreferenceOption(option) {
    const { group, field, index } = this.preferenceTrigger.dataset;
    const { key, value } = option.dataset;
    const focus = `[data-action="toggle-preference-menu"][data-group="${group}"][data-field="${field}"]${index === undefined ? '' : `[data-index="${index}"]`}`;
    this.closePreferenceMenu(true);
    if (group === 'priority') {
      const priority = [...this.apiSettings.modelPreferences.priority];
      if (key === 'platformId') {
        const current = priority[index];
        if (current.platformId === value) return;
        const { platforms } = apiSettingsSnapshot(this.savedApiSettings);
        const platform = this.priorityPlatforms(platforms, Number(index)).find(({ id }) => id === value);
        const modelId = platform.textModels.includes(current.modelId) ? current.modelId : platform.textModels[0];
        priority[index] = { platformId: value, modelId };
      } else {
        if (priority[index].modelId === value) return;
        priority[index] = { ...priority[index], modelId: value };
      }
      this.queueModelPreferences({ priority }, focus);
      return;
    }
    const keepOpen = field === 'resolution' || field === 'count';
    this.updateNodePreference(group, key, key === 'count' ? Number(value) : value, focus);
    const trigger = this.root.querySelector(focus);
    if (keepOpen && trigger === document.activeElement) this.openPreferenceMenu(trigger, { key, value });
  }

  updateNodePreference(group, field, value, focus) {
    const changes = { [field]: value };
    if (field === 'platformId' || field === 'modelId') {
      const snapshot = apiSettingsSnapshot(this.savedApiSettings);
      const preference = this.apiSettings.modelPreferences[group];
      const key = group === 'image' ? 'imageModels' : 'textModels';
      if (field === 'platformId' && value !== preference.platformId) {
        changes.modelId = snapshot.platforms.find(({ id }) => id === value)?.[key][0] || '';
      } else if (field === 'modelId') {
        changes.platformId = this.preferencePlatform(group, snapshot, preference.platformId)?.id || '';
      }
    }
    if (Object.entries(changes).every(([key, entry]) => entry === this.apiSettings.modelPreferences[group][key])) return;
    this.queueModelPreferences({ [group]: changes }, focus);
  }

  addPriorityModel() {
    const { platforms } = apiSettingsSnapshot(this.savedApiSettings);
    const available = this.priorityPlatforms(platforms);
    const platform = available[0];
    if (!platform) return;
    const { priority } = this.apiSettings.modelPreferences;
    const focus = available.length > 1 || platform.textModels.length > 1 ? '[data-action="add-priority-model"]'
      : `[data-group="priority"][data-field="model"][data-index="${priority.length}"]`;
    this.queueModelPreferences({ priority: [...priority, { platformId: platform.id, modelId: platform.textModels[0] }] }, focus);
  }

  removePriorityModel(index) {
    const priority = this.apiSettings.modelPreferences.priority.filter((_, position) => position !== index);
    const next = Math.min(index, priority.length - 1);
    const focus = next < 0 ? '[data-action="add-priority-model"]' : `[data-action="remove-priority-model"][data-index="${next}"]`;
    this.queueModelPreferences({ priority }, focus);
  }

  movePriorityModel(source, destination) {
    const priority = [...this.apiSettings.modelPreferences.priority];
    if (source === destination || destination < 0 || destination >= priority.length) return;
    const [entry] = priority.splice(source, 1);
    priority.splice(destination, 0, entry);
    this.queueModelPreferences({ priority }, `[data-priority-index="${destination}"]`);
  }


  renderModelRow(name, type, index, active, group) {
    const config = active.modelSettings?.[name] || {};
    const label = escapeHtml(config.name || name);
    const attrs = `data-group-id="${escapeHtml(group.id)}" data-model-type="${type}" data-model-index="${index}"`;
    return `<div class="settings-model-item">
      <i class="settings-model-drag" draggable="true" ${attrs} title="拖动排序" aria-hidden="true">${this.icon('settings-sort')}</i>
      <span class="settings-model-label" title="${label}">${label}</span>
      ${this.renderModelTestButton(name, type, index, active, group)}
      <button type="button" data-action="edit-model" ${attrs} aria-label="编辑模型" title="编辑模型">${this.icon('template-edit')}</button>
      <button type="button" data-action="delete-model" ${attrs} aria-label="删除模型" title="删除模型">${this.icon('template-delete')}</button>
    </div>`;
  }

  renderConnectionMode(active) {
    return `<div class="settings-connection-mode"><span>连接方式</span><div class="settings-protocol-selector"><select data-field="connectionMode" aria-label="连接方式"><option value="system" ${active.connectionMode !== 'direct' ? 'selected' : ''}>跟随系统</option><option value="direct" ${active.connectionMode === 'direct' ? 'selected' : ''}>强制直连</option></select></div><button type="button" class="settings-connection-help" aria-label="连接方式说明" aria-describedby="settings-connection-tooltip">?<span id="settings-connection-tooltip" role="tooltip">跟随系统：使用当前系统或环境代理。<br>强制直连：忽略系统和环境代理。<br>仅影响当前平台，包含验证、模型拉取、生成及图片下载；验证立即使用当前选项，保存后用于后续任务，无需重启后端。<br>代理软件启用 TUN 或全局接管时，仍需在代理软件中配置直连规则。</span></button></div>`;
  }

  renderGenerateApi() {
    const active = this.activePlatform();
    const platforms = this.apiSettings.platforms;
    const platform = (item) => `<button type="button" class="settings-platform-item${item.id === active?.id ? ' is-active' : ''}" data-action="select-platform" data-platform-id="${escapeHtml(item.id)}">
      <i class="settings-platform-drag" draggable="true" data-platform-id="${escapeHtml(item.id)}" aria-hidden="true">${this.icon('settings-sort')}</i>
      <span>${escapeHtml(item.name)}</span>
    </button>`;
    return `<div class="settings-api-page"><div class="settings-api-body">
      <aside class="settings-platforms">
        <header><span>平台列表</span><button type="button" data-action="add-platform" aria-label="新增平台" title="新增平台">${this.icon('template-add')}</button></header>
        <div>${platforms.map(platform).join('')}</div>
      </aside>
      <div class="settings-api-content">${active ? this.renderSupplierDetails(active, platforms.length) : ''}</div>
    </div></div>`;
  }

  renderSupplierDetails(active, platformCount) {
    const modelList = (group, type) => {
      const models = group[this.modelListKey(type)] || [];
      const attrs = `data-group-id="${escapeHtml(group.id)}" data-model-type="${type}"`;
      return `<section class="settings-model-card">
        <header>
          <span>${type === 'image' ? '生图模型' : '文本模型'}</span>
          <div class="settings-model-actions">
            <button type="button" class="settings-outline-button" data-action="clear-models" ${attrs} ${models.length ? '' : 'disabled'}>${this.icon('template-delete')}清空全部</button>
            <button type="button" class="settings-outline-button" data-action="add-model" ${attrs}>${this.icon('template-add')}手动添加</button>
          </div>
        </header>
        <div class="settings-model-list">${models.map((name, index) => this.renderModelRow(name, type, index, active, group)).join('')}</div>
      </section>`;
    };
    const groups = active.groups.map((group, index) => {
      const collapsed = this.collapsedGroups.has(group.id);
      const fetching = Boolean(this.fetchController && this.fetchingGroupId === group.id);
      const verifying = this.apiVerifying === 'address' && this.apiVerifyGroupId === group.id;
      const attrs = `data-group-id="${escapeHtml(group.id)}"`;
      return `<section class="settings-group-card">
        <header>
          <button type="button" class="settings-group-toggle" data-action="toggle-group" ${attrs} aria-expanded="${!collapsed}">
            ${this.icon(collapsed ? 'settings-chevron-right' : 'settings-chevron-down')}<span class="settings-group-name">${escapeHtml(group.name)}</span>
          </button>
          <div class="settings-group-actions">
            <button type="button" class="settings-outline-button" data-action="fetch-models" ${attrs} ${fetching ? 'aria-busy="true"' : ''}>${this.icon('settings-cloud-download')}${fetching ? '取消获取' : '获取模型'}</button>
            <button type="button" class="settings-outline-button" data-action="test-connection" ${attrs} ${verifying ? 'aria-busy="true"' : ''}>${this.icon('settings-test-connection')}${verifying ? '取消验证' : '验证地址'}</button>
            <button type="button" class="settings-group-icon-button" data-action="add-group" aria-label="添加分组" title="添加分组">${this.icon('template-add')}</button>
            <button type="button" class="settings-group-icon-button" data-action="move-group" ${attrs} data-direction="-1" ${index === 0 ? 'disabled' : ''} aria-label="上移分组" title="上移分组">${this.icon('settings-move-up')}</button>
            <button type="button" class="settings-group-icon-button" data-action="move-group" ${attrs} data-direction="1" ${index === active.groups.length - 1 ? 'disabled' : ''} aria-label="下移分组" title="下移分组">${this.icon('settings-move-down')}</button>
            <button type="button" class="settings-group-icon-button" data-action="edit-group" ${attrs} aria-label="编辑分组" title="编辑分组">${this.icon('template-edit')}</button>
            <button type="button" class="settings-group-icon-button" data-action="delete-group" ${attrs} ${active.groups.length <= 1 ? 'disabled' : ''} aria-label="删除分组" title="删除分组">${this.icon('template-delete')}</button>
          </div>
        </header>
        ${this.apiVerifyGroupId === group.id && this.apiVerifyResult ? `<div class="settings-verify-result is-${this.apiVerifyType}" role="status">${escapeHtml(this.apiVerifyResult)}</div>` : ''}
        ${collapsed ? '' : `<div class="settings-group-models">${modelList(group, 'image')}${modelList(group, 'text')}</div>`}
      </section>`;
    }).join('');
    const keyPlaceholder = (active.hasSavedApiKey ?? active.hasApiKey) ? (active.apiKeyMask || '已保存，留空保持') : '可不填写';
    return `<section class="settings-api-card settings-api-heading">
      <div><h2>${escapeHtml(active.name)}</h2><p>配置基础信息、API Key 和模型分组</p></div>
      <div>
        <span class="settings-api-notice${this.apiNoticeType ? ` is-${this.apiNoticeType}` : ''}" role="status">${escapeHtml(this.apiNotice)}</span>
        <button type="button" class="settings-outline-button" data-action="delete-platform" ${platformCount < 2 ? 'disabled' : ''}>${this.icon('template-delete')}删除</button>
        <button type="button" class="settings-primary-button" data-action="save-platform" ${this.dirtyPlatform ? '' : 'disabled'}>${this.icon('settings-data')}保存</button>
      </div>
    </section>
    <section class="settings-api-card settings-api-fields">
      <label><span>平台名称</span><input data-field="name" value="${escapeHtml(active.name)}"></label>
      <label><span>请求地址</span><input data-field="baseURL" value="${escapeHtml(active.baseURL || '')}"></label>
      <label><span>API Key</span><input data-field="apiKey" type="password" value="${escapeHtml(active.apiKey || '')}" placeholder="${escapeHtml(keyPlaceholder)}" autocomplete="new-password"></label>
      <div class="settings-verify-action-row">
        <div class="settings-validation-controls">
          <button type="button" class="settings-outline-button" data-action="test-connection">${this.apiVerifying === 'address' && this.apiVerifyGroupId === undefined ? '取消验证' : '验证地址'}</button>
          <button type="button" class="settings-outline-button" data-action="detect-protocol">${this.apiVerifying === 'protocol' ? '取消验证' : '验证协议'}</button>
          <label class="settings-api-protocol"><span>协议</span><span class="settings-protocol-selector">
            <select data-field="protocol">
              <option value="openai" ${active.protocol !== 'apimart' ? 'selected' : ''}>OpenAI 直连</option>
              <option value="apimart" ${active.protocol === 'apimart' ? 'selected' : ''}>APIMart 异步</option>
            </select>
          </span></label>
        </div>
        ${this.renderConnectionMode(active)}
      </div>
      ${this.apiVerifyGroupId === undefined && this.apiVerifyResult ? `<div class="settings-verify-result is-${this.apiVerifyType}" role="status">${escapeHtml(this.apiVerifyResult)}</div>` : ''}
    </section>
    ${groups || `<button type="button" class="settings-outline-button" data-action="add-group">${this.icon('template-add')}添加分组</button>`}`;
  }

  renderEditorConnection(config, inheritedFrom) {
    const hasKey = config.apiKey === null || Boolean(config.apiKey);
    const keyMask = config.apiKey
      ? `••••••••••••${config.apiKey.length > 4 ? config.apiKey.slice(-4) : ''}`
      : config.apiKeyMask;
    const fallback = `留空时使用${inheritedFrom}配置`;
    const clearLabel = '清除专属 API Key';
    return `<label>请求地址<input data-editor-field="baseURL" value="${escapeHtml(config.baseURL || '')}" placeholder="${fallback}"></label>
      <label data-editor-api-key>API Key
        <span class="settings-group-api-key-field">
          <input data-editor-field="apiKey" type="password" placeholder="${escapeHtml(keyMask || (hasKey ? '已填写，留空保留' : fallback))}" data-fallback="${fallback}" autocomplete="new-password" ${hasKey ? 'data-key-filled' : ''}>
          <button type="button" class="settings-outline-button" data-action="clear-editor-api-key" aria-label="${clearLabel}" title="${clearLabel}" ${hasKey ? '' : 'hidden'}>${this.icon('template-delete')}</button>
        </span>
      </label>`;
  }

  openGroupEditor(button, group) {
    const value = group || { id: '', name: '' };
    this.supplierEditor = { type: 'group', groupId: value.id, button };
    this.mountSupplierEditor('分组设置', `
      <label>分组名称<input data-editor-field="name" value="${escapeHtml(value.name)}" required></label>
      ${this.renderEditorConnection(value, '平台')}`);
  }

  openModelEditor(button, index = null) {
    const group = this.activeGroup(button.dataset.groupId);
    const type = button.dataset.modelType;
    const id = index === null ? '' : group[this.modelListKey(type)][index];
    const config = this.activePlatform().modelSettings[id] || {};
    const pricing = config.pricing || { enabled: false, prices: {} };
    this.editingModel = { groupId: group.id, type, index, originalId: id };
    this.supplierEditor = { type: 'model', groupId: group.id, button };
    const prices = ['1K', '2K', '4K'].map((size) => `
      <label>${size}
        <input data-editor-field="price-${size}" type="number" min="0" step="any" value="${escapeHtml(String(pricing.prices?.[size] ?? ''))}" placeholder="可留空">
        <span>元/张</span>
      </label>`).join('');
    this.mountSupplierEditor('模型', `
      <div class="settings-model-editor-fields">
        <label>模型 ID<input data-editor-field="model-id" value="${escapeHtml(id)}" required></label>
        <label>显示别名<input data-editor-field="name" value="${escapeHtml(config.name || id)}"></label>
      </div>
      ${this.renderEditorConnection(config, '分组')}
      <label class="settings-pricing-toggle">计价
        <input type="checkbox" role="switch" data-editor-field="pricing-enabled" aria-controls="settings-model-prices" ${pricing.enabled ? 'checked' : ''}>
        <span aria-hidden="true"></span>
      </label>
      <fieldset id="settings-model-prices" class="settings-model-prices" ${pricing.enabled ? '' : 'hidden disabled'}>${prices}</fieldset>`);
    const form = this.root.querySelector('.settings-supplier-dialog');
    const pricingToggle = form.querySelector('[data-editor-field="pricing-enabled"]');
    const priceFields = form.querySelector('.settings-model-prices');
    pricingToggle.addEventListener('change', () => {
      priceFields.hidden = !pricingToggle.checked;
      priceFields.disabled = !pricingToggle.checked;
    });
  }

  mountSupplierEditor(title, fields) {
    this.cancelFetch();
    this.cancelApiVerification();
    // 保留弹窗触发按钮和焦点，后台忙碌状态在关闭弹窗时刷新。
    this.root.insertAdjacentHTML('beforeend', `<div class="settings-supplier-editor">
      <form class="settings-supplier-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-supplier-title">
        <header>
          <h2 id="settings-supplier-title">${title}</h2>
          <button type="button" class="settings-close" data-action="close-supplier-editor" aria-label="关闭">${this.icon('template-close')}</button>
        </header>
        <div class="settings-supplier-fields">${fields}</div>
        <footer>
          <button type="button" class="settings-outline-button" data-action="close-supplier-editor">取消</button>
          <button type="submit" class="settings-primary-button">保存</button>
        </footer>
      </form>
    </div>`);
    const backdrop = this.root.querySelector('.settings-supplier-editor');
    const form = backdrop.querySelector('.settings-supplier-dialog');
    let startedOnBackdrop = false;
    backdrop.addEventListener('pointerdown', (event) => {
      startedOnBackdrop = event.target === backdrop;
    });
    backdrop.addEventListener('pointerup', (event) => {
      startedOnBackdrop = startedOnBackdrop && event.target === backdrop;
    });
    backdrop.addEventListener('pointercancel', () => {
      startedOnBackdrop = false;
    });
    backdrop.addEventListener('click', (event) => {
      const clickedBackdrop = startedOnBackdrop && event.target === backdrop;
      startedOnBackdrop = false;
      if (clickedBackdrop) this.closeSupplierEditor();
    });
    form.addEventListener('input', (event) => {
      const field = event.target.dataset.editorField;
      if (field === 'apiKey') {
        event.target.setCustomValidity('');
        if (hasTypedKey(event.target.value)) {
          this.supplierEditor.keyAddress = this.editorConnectionAddress(form);
          form.querySelector('[data-action="clear-editor-api-key"]').hidden = false;
        }
        form.querySelector('[data-editor-field="baseURL"]').setCustomValidity('');
      }
      if (field === 'baseURL' || field === 'model-id') event.target.setCustomValidity('');
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.saveSupplierEditor();
    });
    this.syncFocusTrap();
    form.querySelector('input').focus({ preventScroll: true });
  }

  closeSupplierEditor() {
    const trigger = this.supplierEditor?.button.dataset;
    if (!trigger) return;
    this.supplierEditor = null;
    this.editingModel = null;
    this.root.querySelector('.settings-supplier-editor')?.remove();
    this.render({ preserveScroll: true });
    const buttons = this.root.querySelectorAll(`button[data-action="${trigger.action}"]`);
    [...buttons].find(({ dataset }) => dataset.groupId === trigger.groupId && dataset.modelType === trigger.modelType && dataset.modelIndex === trigger.modelIndex)?.focus({ preventScroll: true });
  }

  editorConnectionAddress(form) {
    const address = form.querySelector('[data-editor-field="baseURL"]').value.trim();
    const group = this.supplierEditor.type === 'model' && this.activeGroup(this.supplierEditor.groupId);
    return connectionAddress(address || group?.baseURL || this.activePlatform().baseURL);
  }

  applyEditorConnection(dialog, config) {
    const keyInput = dialog.querySelector('[data-editor-field="apiKey"]');
    const baseInput = dialog.querySelector('[data-editor-field="baseURL"]');
    const key = keyInput.value.trim();
    if (key && !hasTypedKey(key)) {
      keyInput.setCustomValidity('请输入有效的 API Key');
      keyInput.reportValidity();
      return false;
    }
    const clearKey = keyInput.dataset.clearKey === 'true';
    const address = this.editorConnectionAddress(dialog);
    const keyAddress = key ? this.supplierEditor.keyAddress : this.keyAddresses.get(config);
    if ((key || (!clearKey && (config.apiKey || config.apiKey === null))) && keyAddress !== address) {
      baseInput.setCustomValidity('请求地址已更改，请重新填写对应的 API Key 或清除原密钥');
      baseInput.reportValidity();
      return false;
    }
    config.baseURL = baseInput.value.trim();
    if (key || clearKey || config.apiKey === undefined) {
      config.apiKey = key;
      this.keyAddresses.set(config, address);
      delete config.hasApiKey;
      delete config.hasSavedApiKey;
      delete config.apiKeyMask;
    }
    return true;
  }

  saveSupplierEditor() {
    const dialog = this.root.querySelector('.settings-supplier-dialog');
    const value = (key) => dialog.querySelector('[data-editor-field="' + key + '"]')?.value.trim() || '';
    if (this.supplierEditor.type === 'group') {
      const groups = this.activePlatform().groups;
      const group = groups.find(({ id }) => id === this.supplierEditor.groupId) || { id: crypto.randomUUID(), imageModels: [], textModels: [] };
      if (!value('name') || !this.applyEditorConnection(dialog, group)) return;
      group.name = value('name');
      if (!groups.includes(group)) groups.push(group);
    } else {
      const { groupId, type, index, originalId } = this.editingModel;
      const platform = this.activePlatform(), group = this.activeGroup(groupId), id = value('model-id');
      if (!id) return;
      const models = group[this.modelListKey(type)];
      const collision = this.groupsFor().find((item) => item !== group && (item.imageModels.includes(id) || item.textModels.includes(id)));
      const duplicate = id !== originalId && (group.imageModels.includes(id) || group.textModels.includes(id));
      if (collision || duplicate) {
        const input = dialog.querySelector('[data-editor-field="model-id"]');
        input.setCustomValidity(collision ? `模型“${id}”已在分组“${collision.name}”中` : `此分组已包含模型“${id}”`);
        input.reportValidity();
        return;
      }
      const previous = originalId && platform.modelSettings[originalId];
      const config = { ...previous };
      if (previous) this.keyAddresses.set(config, this.keyAddresses.get(previous));
      if (!this.applyEditorConnection(dialog, config)) return;
      if (originalId) models[index] = id; else models.push(id);
      // 连续改名仍以服务器上已保存的模型 ID 为准。
      const saved = this.savedApiSettings?.platforms.find(({ id }) => id === platform.id);
      if (originalId && id !== originalId && Object.hasOwn(saved?.modelSettings || {}, originalId)) config.sourceId ||= originalId;
      if (config.sourceId === id) delete config.sourceId;
      config.name = value('name') || id;
      config.pricing = { enabled: dialog.querySelector('[data-editor-field="pricing-enabled"]').checked, prices: Object.fromEntries(['1K', '2K', '4K'].map((size) => { const item = value('price-' + size); return [size, item === '' ? null : Number(item)]; })) };
      platform.modelSettings[id] = config;
      if (originalId && id !== originalId) this.removeUnusedModel(originalId);
    }
    this.markPlatformDirty();
    this.closeSupplierEditor();
  }

  renderData() {
    const busy = this.storageBusy ? 'disabled' : '';
    const options = (prefix) => `<label class="settings-storage-option"><input type="checkbox" data-storage-option="${prefix}Config" ${this[`${prefix}Config`] ? 'checked' : ''}><span>配置</span></label><label class="settings-storage-option"><input type="checkbox" data-storage-option="${prefix}Project" ${this[`${prefix}Project`] ? 'checked' : ''}><span>全部画布和素材</span></label>`;
    return `<div class="settings-sections settings-storage-sections">
      <section class="settings-cache-card"><h3>数据目录</h3><input value="${escapeHtml(this.storage.dataDir || '正在读取...')}" disabled><div><button data-action="choose-storage-directory" ${busy}>${this.storageAction === 'directory' ? '处理中...' : '更换目录'}</button></div><p>更换目录会迁移全部数据；目标目录必须为空。</p></section>
      <section class="settings-storage-card"><h3>导出数据</h3><div class="settings-storage-options">${options('storageExport')}</div><div><button data-action="export-storage" ${busy}>${this.storageAction === 'export' ? '<i class="settings-inline-spinner"></i>导出中...' : '导出 ZIP'}</button></div><p>勾选配置时，ZIP 中的 API Key 会加密保存。换设备导入后可能需要重新填写。</p></section>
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

  renderSupplierConfirmation() {
    const confirmation = this.supplierConfirmation;
    if (!confirmation) return '';
    const { anchor, groupId, modelType, platformId, switchToPlatformId } = confirmation;
    const isSwitch = switchToPlatformId !== undefined;
    let title, description, confirmLabel;
    if (isSwitch) {
      title = '当前平台有未保存的更改';
      description = '保存或放弃更改后，将切换到所选平台。';
      confirmLabel = '放弃更改';
    } else if (modelType) {
      const label = modelType === 'image' ? '生图模型' : '文本模型';
      title = `清空全部${label}？`;
      description = `将移除当前分组中的全部${label}，保存平台后生效。`;
      confirmLabel = '清空全部';
    } else if (groupId !== undefined) {
      title = `删除“${this.activeGroup(groupId)?.name || ''}”分组？`;
      description = '分组及其中的模型会被移除，保存平台后生效。';
      confirmLabel = '删除分组';
    } else {
      const platform = this.apiSettings.platforms.find((item) => item.id === platformId);
      title = `删除“${platform?.name || ''}”平台`;
      description = '删除后无法恢复。';
      confirmLabel = '删除平台';
    }
    const heading = escapeHtml(title);
    const placementClass = anchor.placement === 'above' ? ' is-above' : '';
    return `<section class="settings-supplier-popover${placementClass}" style="left:${anchor.left}px;top:${anchor.top}px" role="alertdialog" aria-modal="true" aria-labelledby="settings-supplier-confirmation-title" aria-describedby="settings-supplier-confirmation-description">
      <h3 id="settings-supplier-confirmation-title" title="${heading}">${heading}</h3>
      <p id="settings-supplier-confirmation-description">${description}</p>
      <div>
        <button type="button" class="settings-outline-button" data-action="cancel-supplier-action">取消</button>
        <button type="button" class="${isSwitch ? 'settings-outline-button' : 'settings-danger-button'}" data-action="confirm-supplier-action">${confirmLabel}</button>
        ${isSwitch ? '<button type="button" class="settings-primary-button" data-action="save-and-switch-platform">保存</button>' : ''}
      </div>
    </section>`;
  }

  renderStorageConfirmation() {
    const action = this.storageConfirmation?.action;
    if (!action) return '';
    const isImport = action === 'import';
    return `<section class="settings-storage-popover" role="alertdialog" aria-labelledby="settings-storage-title"><h3 id="settings-storage-title">${isImport ? '导入数据' : '更换数据目录'}</h3><p>${isImport ? '导入会覆盖所选配置或全部画布和素材，并自动创建备份。' : '更换目录会迁移全部数据，原目录将保留。'}</p><div><button class="settings-primary-button" data-action="confirm-storage-action">继续</button><button class="settings-outline-button" data-action="cancel-storage-action">取消</button></div></section>`;
  }

  syncFocusTrap() {
    if (!this.root.classList.contains('is-open')) return;
    const target = this.root.querySelector('.settings-supplier-editor, .model-selector-backdrop, .settings-storage-popover, .settings-supplier-popover, .settings-sponsor-backdrop') || this.root;
    if (this.focusTrapTarget !== target) {
      this.focusTrap?.release();
      this.focusTrap = trapFocus(target, { restoreFocus: false });
      this.focusTrapTarget = target;
    }
    if (!target.contains(document.activeElement)) target.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  render({ preserveScroll = false } = {}) {
    this.closePreferenceMenu();
    const active = document.activeElement;
    const focusedButton = preserveScroll && this.root.contains(active) && active.matches('button[data-action]')
      ? active.dataset : null;
    const scrollAreas = ['.settings-main > main', '.settings-platforms', '.settings-api-content'];
    const scrollPositions = scrollAreas.map(selector => preserveScroll ? this.root.querySelector(selector)?.scrollTop ?? 0 : 0);
    const pages = {
      general: () => `<div class="settings-general-page">${this.renderGeneral()}</div>`,
      api: () => this.renderApi(),
      preference: () => this.renderPreferences(),
      data: () => `<div class="settings-data-page">${this.renderData()}</div>`,
      disk: () => '<div class="settings-data-page"><div class="settings-sections"><section><h3>磁盘空间</h3><p>磁盘空间管理将在后续版本开放。</p></section></div></div>',
      about: () => this.renderAbout(),
    };
    const groups = [
      ['应用', [['general', 'settings', '通用']]],
      ['模型', [['api', 'settings-api', '供应商'], ['preference', 'settings-api', '偏好']]],
      ['储存', [['data', 'settings-storage', '数据保存'], ['disk', 'settings-disk', '磁盘空间']]],
      ['其他', [['about', 'settings-about', '关于']]],
    ];
    const nav = groups.map(([title, items]) => `<div class="settings-nav-group"><span class="settings-nav-label">${title}</span>${items.map(([page, icon, label]) => `<button type="button" data-action="page" data-page="${page}" class="${this.page === page ? 'is-active' : ''}" ${this.page === page ? 'aria-current="page"' : ''}>${this.icon(icon)}<span>${label}</span></button>`).join('')}</div>`).join('');
    const sponsor = this.sponsorOpen ? `<div class="settings-sponsor-backdrop" data-action="close-sponsor-backdrop"><div class="settings-sponsor-dialog" role="dialog" aria-modal="true" aria-label="赞助作者"><header><h2>赞助作者</h2><button class="settings-close" data-action="close-sponsor" aria-label="关闭">${this.icon('template-close')}</button></header><main><figure><img src="/settings-assets/支付宝.png" alt="支付宝二维码"><figcaption>支付宝</figcaption></figure><figure><img src="/settings-assets/微信.png" alt="微信二维码"><figcaption>微信</figcaption></figure></main><footer>感谢支持</footer></div></div>` : '';
    this.unmountLiquidToggles?.();
    this.unmountLiquidToggles = null;
    const selector = this.root.querySelector('.model-selector-backdrop');
    const editor = this.root.querySelector('.settings-supplier-editor');
    this.focusTrap?.release();
    this.focusTrap = null;
    this.focusTrapTarget = null;
    this.root.innerHTML = `<div class="settings-panel" role="dialog" aria-modal="true" aria-label="设置"><header><h1>设置</h1><button class="settings-close" data-action="close" aria-label="关闭">${this.icon('template-close')}</button></header><div class="settings-main"><nav aria-label="设置分类">${nav}</nav><main>${pages[this.page]()}</main></div></div>${this.renderSupplierConfirmation()}${this.renderStorageConfirmation()}${sponsor}`;
    if (selector) this.root.append(selector);
    if (editor) this.root.append(editor);
    if (this.apiSaving) {
      for (const control of this.root.querySelectorAll('button, input, select')) control.disabled = true;
    }
    scrollAreas.forEach((selector, index) => {
      const area = this.root.querySelector(selector);
      if (area) area.scrollTop = scrollPositions[index];
    });
    this.syncFocusTrap();
    if (this.focusTrapTarget !== this.root && this.focusTrapTarget?.contains(active)) active.focus({ preventScroll: true });
    if (focusedButton && this.focusTrapTarget === this.root) {
      const buttons = this.root.querySelectorAll(`button[data-action="${focusedButton.action}"]:not(:disabled)`);
      [...buttons].find(({ dataset }) => Object.entries(focusedButton).every(([key, value]) => dataset[key] === value))?.focus({ preventScroll: true });
    }
    const general = this.root.querySelector('.settings-general-page');
    if (general && this.root.classList.contains('is-open') && !readSetting('reduceMotion')) {
      import('./LiquidToggle.tsx').then(({ mountLiquidToggles }) => {
        if (general.isConnected && this.root.classList.contains('is-open')) {
          this.unmountLiquidToggles = mountLiquidToggles(general);
        }
      }).catch((cause) => console.error('液态开关加载失败', cause));
    }
  }

  destroy() {
    if (this.root.classList.contains('is-open')) this.close(true);
    document.removeEventListener('keydown', this.handleEscape, true);
    window.removeEventListener('resize', this.handlePreferenceResize);
    window.removeEventListener('pagehide', this.handlePreferencePageHide);
    this.unmountLiquidToggles?.();
    this.unmountLiquidToggles = null;
    this.unsubscribeSettingsNotice?.();
    this.unsubscribeSettingsNotice = null;
    this.root.remove();
  }
}
