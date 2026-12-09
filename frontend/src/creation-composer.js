import { icons } from './icons.js';
import { planImageCandidates } from './agentGenerationPolicy.js';
import { bindAttachmentSorting } from './attachmentSorting.js';
import { alignGenerationDimension, normalizeRatio } from './generationRatioResolver.js';
import { conversationImageDimensions, normalizeConversationAttachments } from './conversation-store.js';
import { GENERATION_DEFAULTS } from './constants.js';
import { STORAGE_KEYS } from './storageKeys.js';
import { modelDisplayName } from './PlatformResolver.js';
import { playToss } from './click-sfx.js';

const MAX_FILES = 32;
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);
const IMAGE_SETTING_KEYS = ['platformId', 'model', 'quality', 'resolution', 'ratio', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight', 'customSize', 'alignTo16'];
const pick = (value, keys) => Object.fromEntries(keys.filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]));
const DEFAULT_VALUE = {
  ...pick(GENERATION_DEFAULTS, IMAGE_SETTING_KEYS),
  count: GENERATION_DEFAULTS.count, background: GENERATION_DEFAULTS.background, fitImage: GENERATION_DEFAULTS.fitImage,
  prompt: '', mode: 'image', quality: 'auto', customSize: false,
  textPlatformId: '', textModel: '', imagePlatformId: '', imageModel: '', ratioAuto: true, autoModel: true, skillId: '', attachments: [],
};
const modeSpec = ({ resolution, ratio }) => ({ resolution, ratio });

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function mountCreationComposer(container, { onChange, onSubmit, onFiles, onPreview, onTemplates, onError, onConfig } = {}) {
  if (!container?.replaceChildren) throw new TypeError('container must be a DOM element');
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let recentImageSettings = {};
  try { recentImageSettings = pick(JSON.parse(sessionStorage.getItem(STORAGE_KEYS.conversationImageSettings)), IMAGE_SETTING_KEYS); } catch {}
  const value = { ...DEFAULT_VALUE, ...recentImageSettings, attachments: [] };
  const rememberImage = () => {
    if (value.mode !== 'image') return;
    recentImageSettings = pick(value, IMAGE_SETTING_KEYS);
    try { sessionStorage.setItem(STORAGE_KEYS.conversationImageSettings, JSON.stringify(recentImageSettings)); } catch {}
  };
  let platforms = [];
  let activePlatformId = '';
  let loading = true;
  let fitVersion = 0;
  const supplied = new Set();
  const icon = (name) => (icons[name] || '').replace(/(fill|stroke)="var\([^"]+\)"/g, '$1="currentColor"').replace(/#(?:1C2024|1F2533|FCFCFD)/gi, 'currentColor');
  const selectMenu = (field, label, symbol, options = '') => `<details class="creation-composer__field generation-param-group" data-select="${field}"><summary class="generation-param-trigger" aria-label="${label}"><span class="canvas-node-icon">${icon(symbol)}</span><span class="creation-composer__selection"></span>${field === 'mode' || field.startsWith('text') || field.startsWith('image') ? icon('arrow-down') : ''}</summary><select data-field="${field}" aria-label="${label}" hidden>${options}</select><div class="generation-param-menu generation-param-menu-model"></div></details>`;
  const choices = (field, values) => values.map((item) => `<button class="generation-param-option${field === 'ratio' ? ' generation-ratio-option' : ''}" type="button" data-choice="${field}" data-value="${item}">${field === 'ratio' ? `<span class="generation-ratio-icon" style="--ratio-value:${item === '自动' ? '1/1' : item.replace(':', '/')}"><span class="generation-ratio-shape"></span></span>` : ''}<span>${({ auto: '自动', opaque: '默认', transparent: '透明' })[item] || item}</span></button>`).join('');

  container.innerHTML = `<section class="creation-composer" aria-label="创作">
    <div class="creation-composer__skill-chip" hidden><span class="canvas-node-icon">${icon('skill')}</span><span class="creation-composer__skill-name"></span><button type="button" data-skill="" aria-label="移除所选技能">×</button></div>
    <div class="creation-composer__attachments" aria-label="参考图片" hidden></div>
    <div class="creation-composer__main">
      <button class="creation-composer__attach" type="button" aria-label="添加参考图片" title="添加参考图片">${icon('template-add')}</button>
      <input class="creation-composer__file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp" multiple hidden>
      <textarea class="creation-composer__prompt" rows="2" aria-label="创作描述" placeholder="开始你的创作"></textarea>
    </div>
    <div class="creation-composer__footer">
      <div class="creation-composer__controls">
        ${selectMenu('mode', '模式', 'template-image', '<option value="image">图片生成</option><option value="agent">Agent模式</option>')}
        ${selectMenu('platformId', '平台', 'platform')}
        ${selectMenu('model', '模型', 'model')}
        <details class="creation-composer__specs generation-param-group">
          <summary class="generation-param-trigger" aria-label="质量、清晰度和比例"><span class="canvas-node-icon">${icon('resolution')}</span><span class="creation-composer__spec-label"></span></summary>
          <div class="generation-param-menu generation-param-menu-resolution">
            <header class="creation-composer__ratio-header"><strong>比例设置</strong><label class="creation-composer__switch"><span>自动</span><input type="checkbox" role="switch" data-setting="ratioAuto" aria-label="自动比例"><i></i></label></header>
            <div class="generation-menu-section creation-composer__quality"><span class="generation-menu-title">质量</span><div class="generation-menu-segment">${choices('quality', ['auto', '低', '中', '高'])}</div></div>
            <div class="generation-menu-section"><span class="generation-menu-title">清晰度</span><div class="generation-menu-segment creation-composer__resolutions">${choices('resolution', ['1K', '2K', '4K'])}</div></div>
            <div class="generation-menu-section"><span class="generation-menu-title">比例</span><div class="generation-ratio-grid">${choices('ratio', ['自动', '1:1', '2:3', '3:2', '4:3', '3:4', '16:9', '9:16', '21:9', '9:21', '3:1', '1:3'])}</div>
              <div class="generation-ratio-custom-row creation-composer__image-only">
                <button class="generation-fit-image" type="button">适配图片</button>
                <div class="generation-custom-ratio" aria-label="自定义比例">
                  <input class="generation-param-input" type="number" min="1" step="1" data-dimension="customRatioWidth" aria-label="自定义比例宽">
                  <span>:</span><input class="generation-param-input" type="number" min="1" step="1" data-dimension="customRatioHeight" aria-label="自定义比例高">
                </div>
              </div>
            </div>
            <div class="generation-custom-size-heading creation-composer__image-only"><span>自定义尺寸</span><span class="generation-align-control">16倍数对齐 <button class="generation-param-toggle" type="button" data-align aria-label="16倍数对齐"><span></span></button></span></div>
            <div class="generation-custom-size creation-composer__image-only">
              <label><span>W</span><input class="generation-param-input" type="number" min="16" max="8192" data-dimension="customWidth" aria-label="自定义宽度"></label>
              <label><span>H</span><input class="generation-param-input" type="number" min="16" max="8192" data-dimension="customHeight" aria-label="自定义高度"></label>
            </div>
          </div>
        </details>
        <details class="creation-composer__count generation-param-group">
          <summary class="generation-param-trigger" aria-label="透明背景和生成数量"><span class="canvas-node-icon">${icon('count')}</span><span class="creation-composer__count-label"></span></summary>
          <select data-field="count" aria-label="生成数量" hidden><option value="1">1张</option><option value="2">2张</option><option value="4">4张</option></select>
          <div class="generation-param-menu generation-param-menu-count">
            <div class="generation-menu-section"><span class="generation-menu-title">透明背景</span><div class="generation-menu-segment">${choices('background', ['opaque', 'transparent'])}</div></div>
            <div class="generation-menu-section"><span class="generation-menu-title">生成数量</span><div class="generation-menu-segment">${choices('count', [1, 2, 4])}</div></div>
          </div>
        </details>
        <details class="creation-composer__skills generation-param-group" hidden>
          <summary class="generation-param-trigger" aria-label="技能">${icon('skill')}<span class="creation-composer__skill-label">技能</span>${icon('arrow-down')}</summary>
          <div class="generation-param-menu creation-composer__skill-menu"><label class="creation-composer__skill-search"><span class="canvas-node-icon">${icon('template-search')}</span><input type="search" aria-label="搜索技能" placeholder="搜索技能" autocomplete="off"></label><div class="creation-composer__skill-scroll"><p class="creation-composer__skill-heading">技能</p><p class="creation-composer__skill-status" role="status" aria-live="polite" hidden></p><div class="creation-composer__skill-list" role="group" aria-label="可用技能"></div></div></div>
        </details>
      </div>
      <div class="creation-composer__actions">
        <details class="creation-composer__agent-fields generation-param-group" hidden>
          <summary class="generation-param-trigger" aria-label="模型偏好">${icon('agent-preferences')}<span>模型偏好</span></summary>
          <div class="creation-composer__preferences generation-param-menu">
            <header><strong>模型偏好</strong><label class="creation-composer__switch"><span>自动重试</span><input type="checkbox" role="switch" data-setting="autoModel" aria-label="自动重试"><i></i></label></header>
            <div class="creation-composer__model-group"><span>文本</span><div>${selectMenu('textPlatformId', '文本平台', 'platform')}${selectMenu('textModel', '文本模型', 'model')}</div></div>
            <div class="creation-composer__model-group"><span>图片</span><div>${selectMenu('imagePlatformId', '图片平台', 'platform')}${selectMenu('imageModel', '图片模型', 'model')}</div></div>
          </div>
        </details>
        <button class="creation-composer__action creation-composer__templates" type="button" aria-label="模板" title="模板">${icon('template')}</button>
        <button class="creation-composer__action creation-composer__optimize generation-param-icon-button" type="button" aria-label="优化描述" title="优化描述">${icon('optimize')}</button>
        <button class="creation-composer__action creation-composer__submit" type="button" aria-label="发送" title="发送">${icon('agent-send')}</button>
        <button class="creation-composer__action creation-composer__cancel" type="button" aria-label="停止生成" title="停止生成" hidden><span class="agent-stop-glyph"></span></button>
      </div>
    </div>
    <div class="creation-composer__error" role="status" aria-live="polite"></div>
  </section>`;

  const root = container.firstElementChild;
  const prompt = root.querySelector('.creation-composer__prompt');
  const fields = Object.fromEntries([...root.querySelectorAll('[data-field]')].map((field) => [field.dataset.field, field]));
  const fileInput = root.querySelector('.creation-composer__file');
  const errorBox = root.querySelector('.creation-composer__error');
  const listen = (target, event, handler) => target.addEventListener(event, handler, { signal });
  const reportError = (error) => {
    if (signal.aborted) return;
    errorBox.textContent = error?.message || String(error || '操作失败');
    onError?.(error instanceof Error ? error : new Error(errorBox.textContent));
  };
  const orderedModels = (kind) => {
    const preferred = { platformId: value[`${kind}PlatformId`], model: value[`${kind}Model`] };
    const candidates = [preferred, ...(value.autoModel === false ? [] : platforms.flatMap((platform) =>
      (platform[kind === 'text' ? 'textModels' : 'imageModels'] || []).map((model) => ({ platformId: platform.id, model }))))];
    return candidates.filter((item, index) => item.platformId && item.model && candidates.findIndex((other) => other.platformId === item.platformId && other.model === item.model) === index);
  };
  const snapshot = () => ({ ...value, attachments: [...value.attachments],
    fallbackTextModels: orderedModels('text').slice(1, 33), imageCandidates: planImageCandidates(orderedModels('image')) });
  const submitButton = root.querySelector('.creation-composer__submit');
  let agentBusy = false;
  let submitting = false;
  const updateSubmit = () => {
    const stopping = value.mode === 'agent' && agentBusy;
    submitButton.disabled = !value.prompt.trim() || loading || submitting;
    submitButton.hidden = stopping;
    root.querySelector('.creation-composer__cancel').hidden = !stopping;
  };
  const optimizeButton = root.querySelector('.creation-composer__optimize');
  let optimizationText = value.prompt;
  let optimizationOriginal = null;
  let optimizationRequest = null;
  const cancelOptimization = () => {
    if (!optimizationRequest) return;
    clearTimeout(optimizationRequest.timer);
    optimizationRequest.controller.abort();
    optimizationRequest = null;
  };
  const syncOptimization = (hovered = optimizeButton.matches(':hover')) => {
    if (optimizationText !== value.prompt) {
      cancelOptimization();
      optimizationText = value.prompt;
      optimizationOriginal = null;
    }
    const active = Boolean(optimizationRequest);
    const stopReady = active && Date.now() >= optimizationRequest.stopAt;
    const showStop = stopReady && hovered;
    const label = showStop ? '停止' : active ? '正在优化' : optimizationOriginal !== null ? '恢复原文' : '优化描述';
    optimizeButton.classList.toggle('is-loading', active);
    optimizeButton.classList.toggle('is-stop', showStop);
    optimizeButton.toggleAttribute('data-stop-ready', stopReady);
    optimizeButton.setAttribute('aria-busy', String(active));
    optimizeButton.disabled = active && !stopReady;
    optimizeButton.setAttribute('aria-label', label);
    optimizeButton.title = label;
    optimizeButton.innerHTML = icon(showStop ? 'stop' : optimizationOriginal !== null ? 'undo' : 'optimize');
  };
  listen(optimizeButton, 'pointerenter', () => syncOptimization(true));
  listen(optimizeButton, 'pointerleave', () => syncOptimization(false));
  signal.addEventListener('abort', cancelOptimization, { once: true });
  const change = (remember = false) => { if (remember) rememberImage(); syncOptimization(); updateSubmit(); if (!signal.aborted) onChange?.(snapshot()); };
  let skills = [];
  let skillsLoading = false;
  let skillsError = '';
  let skillsWarnings = [];
  const skillList = root.querySelector('.creation-composer__skill-list');
  const skillSearch = root.querySelector('.creation-composer__skill-search input');
  const skillStatus = root.querySelector('.creation-composer__skill-status');
  const renderSkills = () => {
    const query = skillSearch.value.trim().toLocaleLowerCase();
    const matches = skills.filter((item) => `${item.name}\n${item.description}`.toLocaleLowerCase().includes(query));
    const selected = skills.find((item) => item.id === value.skillId);
    skillList.innerHTML = matches.map((item) => `<button type="button" class="creation-composer__skill-option" data-skill="${escapeHtml(item.id)}" aria-pressed="${item.id === value.skillId}"><span class="canvas-node-icon">${icon('skill')}</span><span class="creation-composer__skill-copy"><span title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span><small title="${escapeHtml(item.description)}">${escapeHtml(item.description)}</small></span><span class="creation-composer__skill-dot"></span></button>`).join('');
    root.querySelector('.creation-composer__skill-chip').hidden = value.mode !== 'agent' || !value.skillId;
    const name = selected?.name || `${value.skillId}（不可用）`;
    const chipName = root.querySelector('.creation-composer__skill-name');
    chipName.textContent = name; chipName.title = name;
    skillStatus.textContent = [value.skillId && !selected ? '所选技能不可用；保留选择，请选择其他技能或移除。' : '', skillsLoading ? '正在刷新技能列表…' : !skills.length ? '暂无可用技能，仍可普通对话。' : !matches.length ? '无匹配技能。' : '', skillsError, ...skillsWarnings].filter(Boolean).join('\n');
    skillStatus.hidden = !skillStatus.textContent;
  };
  const loadSkills = async () => {
    if (skillsLoading) return;
    skillsLoading = true; renderSkills();
    try {
      const response = await fetch('/api/agent/skills', { signal });
      if (!response.ok) throw new Error(`读取技能失败（HTTP ${response.status}）`);
      const payload = await response.json();
      if (signal.aborted) return;
      if (!Array.isArray(payload.skills) || payload.skills.some((item) => !item || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string' || typeof item.description !== 'string')) throw new Error('技能目录不可读');
      skills = payload.skills; skillsError = '';
      skillsWarnings = (Array.isArray(payload.warnings) ? payload.warnings : []).slice(0, 5).map((warning) => `技能目录警告：${warning?.entryName || warning?.skillId || '目录'} · ${warning?.code || 'unknown'} · ${warning?.message || '条目不可用'}`);
      if (payload.warnings?.length > 5) skillsWarnings.push('其余技能目录警告已省略。');
    } catch (error) { if (!signal.aborted) skillsError = `技能列表加载失败：${error.message}`; }
    finally { skillsLoading = false; if (!signal.aborted) renderSkills(); }
  };
  listen(skillSearch, 'input', renderSkills);
  listen(root.querySelector('.creation-composer__skills'), 'toggle', (event) => {
    if (!event.currentTarget.open) return;
    skillSearch.value = ''; renderSkills(); skillSearch.focus(); void loadSkills();
  });
  const selectOptions = (select, options, selected, emptyLabel) => {
    const valid = options.some((item) => item.value === selected);
    select.replaceChildren();
    if (!options.length) {
      const option = document.createElement('option'); option.value = selected || ''; option.textContent = selected ? '原选择已失效，请重新选择' : emptyLabel; select.append(option); select.disabled = true; return selected || '';
    }
    select.disabled = false;
    if (selected && !valid) {
      const option = document.createElement('option'); option.value = selected; option.textContent = '原选择已失效，请重新选择'; option.disabled = true; select.append(option);
    }
    for (const item of options) {
      const option = document.createElement('option'); option.value = item.value; option.textContent = item.label; select.append(option);
    }
    select.value = selected || options[0].value;
    return select.value;
  };
  const renderMenus = () => {
    for (const dropdown of root.querySelectorAll('[data-select]')) {
      const select = fields[dropdown.dataset.select];
      const summary = dropdown.querySelector('summary');
      const label = select.selectedOptions[0]?.textContent || '正在读取配置';
      dropdown.querySelector('.creation-composer__selection').textContent = label;
      summary.title = label;
      summary.setAttribute('aria-disabled', String(select.disabled));
      const menu = dropdown.querySelector('.generation-param-menu');
      menu.replaceChildren(...Array.from(select.options, (option) => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = `generation-param-option${option.selected ? ' is-selected' : ''}`;
        button.dataset.option = dropdown.dataset.select; button.dataset.value = option.value;
        button.disabled = select.disabled || option.disabled; button.title = option.textContent;
        button.setAttribute('aria-pressed', String(option.selected));
        button.innerHTML = `<span class="generation-option-label"></span><span class="generation-option-dot${option.selected ? ' is-visible' : ''}"></span>`;
        button.firstElementChild.textContent = option.textContent;
        if (dropdown.dataset.select === 'mode') {
          const symbol = document.createElement('span');
          symbol.className = 'canvas-node-icon';
          symbol.innerHTML = icon(option.value === 'agent' ? 'agent' : 'template-image');
          button.prepend(symbol);
        }
        return button;
      }));
    }
    if (value.mode === 'agent' && value.ratio === '自定义') value.ratio = '自动';
    const modeIcon = root.querySelector('[data-select="mode"] .canvas-node-icon');
    modeIcon.innerHTML = icon(value.mode === 'agent' ? 'agent' : 'template-image');
    const ratioLabel = value.ratio === '自定义' ? `${value.customRatioWidth}:${value.customRatioHeight}` : value.ratio;
    root.querySelector('.creation-composer__spec-label').textContent = value.mode === 'agent' ? (value.ratioAuto ? '自动' : `${value.resolution} · ${ratioLabel}`) : `${value.quality === 'auto' ? '自动' : value.quality}·${value.resolution}·${ratioLabel}`;
    for (const input of root.querySelectorAll('[data-setting]')) input.checked = value[input.dataset.setting] !== false;
    if (value.mode === 'image') {
      const size = conversationImageDimensions(value);
      value.customWidth = size.width; value.customHeight = size.height;
    }
    for (const input of root.querySelectorAll('[data-dimension]')) {
      input.value = value[input.dataset.dimension];
      if (['customWidth', 'customHeight'].includes(input.dataset.dimension)) input.step = value.alignTo16 ? '16' : '1';
    }
    const fit = root.querySelector('.generation-fit-image');
    fit.disabled = !value.attachments.some((item) => item.url);
    fit.title = fit.disabled ? '请先添加参考图片' : '适配第一张参考图片';
    fit.classList.toggle('is-selected', Boolean(value.fitImage));
    const align = root.querySelector('[data-align]');
    align.classList.toggle('is-on', value.alignTo16);
    align.setAttribute('aria-pressed', String(value.alignTo16));
    root.querySelector('.creation-composer__count-label').textContent = `${value.count}张·${value.background === 'transparent' ? '透明' : '默认'}`;
    root.querySelector('.creation-composer__skills').hidden = value.mode !== 'agent';
    renderSkills(); updateSubmit();
    for (const button of root.querySelectorAll('[data-choice]')) {
      const automatic = value.mode === 'agent' && value.ratioAuto && ['ratio', 'resolution'].includes(button.dataset.choice);
      button.disabled = Boolean(automatic);
      const selected = !automatic && String(value[button.dataset.choice]) === button.dataset.value;
      button.classList.toggle('is-selected', selected); button.setAttribute('aria-pressed', String(selected));
    }
  };
  const modelsFor = (platformId, kind) => platforms.find((item) => item.id === platformId)?.[kind === 'text' ? 'textModels' : 'imageModels'] || [];
  const platformOptions = (kind) => platforms.filter((item) => modelsFor(item.id, kind).length).map((item) => ({ value: item.id, label: item.name || item.id }));
  const renderModels = (kind, platformField, modelField) => {
    const platform = platforms.find((item) => item.id === value[platformField]);
    const options = modelsFor(value[platformField], kind).map((model) => ({ value: model, label: modelDisplayName(platform, model) }));
    value[modelField] = selectOptions(fields[modelField], options, value[modelField], '无可用模型');
  };
  const renderConfig = () => {
    if (loading) return;
    const imagePlatforms = platformOptions('image');
    const textPlatforms = platformOptions('text');
    if (!supplied.has('platformId') && !modelsFor(value.platformId, 'image').length) {
      value.platformId = imagePlatforms.find((option) => option.value === activePlatformId)?.value || imagePlatforms[0]?.value || '';
      value.model = '';
    }
    if (!supplied.has('model') && !modelsFor(value.platformId, 'image').includes(value.model)) value.model = '';
    const configuredIds = [['platformId', 'image'], ['textPlatformId', 'text'], ['imagePlatformId', 'image']];
    const invalidPlatform = configuredIds.find(([field, kind]) => value[field] && !platformOptions(kind).some((option) => option.value === value[field]));
    value.platformId = selectOptions(fields.platformId, imagePlatforms, value.platformId, loading ? '正在读取配置' : '无可用图片平台');
    renderModels('image', 'platformId', 'model');
    for (const [kind, platformField, modelField] of [['text', 'textPlatformId', 'textModel'], ['image', 'imagePlatformId', 'imageModel']]) {
      value[platformField] = selectOptions(fields[platformField], kind === 'text' ? textPlatforms : imagePlatforms, value[platformField], loading ? '正在读取配置' : '无可用平台');
      renderModels(kind, platformField, modelField);
    }
    if (invalidPlatform) {
      const kind = invalidPlatform[1];
      reportError(new Error(`${kind === 'text' ? '文本' : '图片'}平台配置已失效，请重新选择`));
    }
    loading = false;
  };
  let cancelAttachmentSort;
  const renderAttachments = () => {
    cancelAttachmentSort?.();
    const list = root.querySelector('.creation-composer__attachments');
    list.replaceChildren();
    for (const [index, attachment] of value.attachments.entries()) {
      const item = document.createElement('div'); item.className = 'creation-composer__attachment';
      const preview = document.createElement('span'); preview.className = 'creation-composer__thumb';
      if (attachment.url) {
        const img = document.createElement('img'); img.src = attachment.url; img.alt = ''; preview.append(img);
        const hover = document.createElement('img'); hover.className = 'creation-composer__hover-preview'; hover.src = attachment.url; hover.alt = ''; item.append(hover);
      }
      const name = document.createElement('span'); name.textContent = attachment.name || '参考图片'; preview.append(name); preview.title = name.textContent;
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'creation-composer__remove'; remove.textContent = '×'; remove.setAttribute('aria-label', `移除 ${attachment.name || '参考图片'}`);
      remove.addEventListener('click', () => { value.attachments = value.attachments.filter((_, itemIndex) => itemIndex !== index); renderAttachments(); change(); }, { signal });
      item.append(preview, remove); list.append(item);
    }
    list.hidden = !value.attachments.length;
  };
  cancelAttachmentSort = bindAttachmentSorting(root.querySelector('.creation-composer__attachments'), '.creation-composer__attachment', (order) => {
    value.attachments = order.map((index) => value.attachments[index]);
    renderAttachments();
    change();
  }, signal);
  const sync = (next, notify = false) => {
    fitVersion += 1;
    const input = next && typeof next === 'object' ? next : {};
    const previousMode = value.mode;
    const nextMode = input.mode || previousMode;
    const previousPrompt = value.prompt;
    if (nextMode === 'agent' && previousMode !== 'agent') {
      value.imageSpec = modeSpec(value);
      const saved = pick(value.agentSpec, ['resolution', 'ratio']);
      for (const key of Object.keys(saved)) supplied.add(key);
      Object.assign(value, { resolution: DEFAULT_VALUE.resolution, ratio: '自动' }, pick(agentDefaults, ['resolution', 'ratio']), saved);
    } else if (nextMode === 'image' && previousMode === 'agent') {
      value.agentSpec = modeSpec(value);
      Object.assign(value, pick(value.imageSpec, ['resolution', 'ratio']));
    }
    Object.assign(value, Object.fromEntries(Object.entries(input).filter(([, content]) => content !== undefined)));
    if (!['image', 'agent'].includes(value.mode)) value.mode = 'image';
    if (value.mode === 'image') delete value.imageSpec;
    else delete value.agentSpec;
    if (value.quality === '自动') value.quality = 'auto';
    value.attachments = normalizeConversationAttachments(Array.isArray(value.attachments) ? value.attachments : []).slice(0, MAX_FILES);
    if (![1, 2, 4].includes(Number(value.count))) value.count = 1;
    value.count = Number(value.count);
    if (!['opaque', 'transparent'].includes(value.background)) value.background = 'opaque';
    if (value.prompt !== previousPrompt || prompt.value !== value.prompt) prompt.value = value.prompt;
    for (const field of ['mode', 'count']) fields[field].value = String(value[field]);
    root.classList.toggle('is-agent', value.mode === 'agent');
    root.querySelector('.creation-composer__agent-fields').hidden = value.mode !== 'agent';
    renderConfig(); renderMenus(); renderAttachments(); syncOptimization(); updateSubmit();
    if (notify) change();
  };

  listen(root, 'change', (event) => {
    const setting = event.target.closest('[data-setting]');
    if (setting) { supplied.add(setting.dataset.setting); value[setting.dataset.setting] = setting.checked; renderMenus(); change(); return; }
    const input = event.target.closest('[data-dimension]');
    if (!input) return;
    const field = input.dataset.dimension;
    const isSize = field === 'customWidth' || field === 'customHeight';
    const number = Number(input.value);
    if (!input.validity.valid || !Number.isInteger(number) || number < (isSize ? 16 : 1)) { reportError(new Error(isSize ? '尺寸须为 16 至 8192 的整数' : '比例须为大于 0 的整数')); input.value = value[field]; return; }
    fitVersion += 1; supplied.add('ratio');
    value[field] = isSize && value.alignTo16 ? Math.min(8192, alignGenerationDimension(number)) : number;
    value.fitImage = false; value.ratio = '自定义'; value.customSize = isSize;
    if (isSize) {
      const ratio = normalizeRatio(value.customWidth, value.customHeight);
      value.customRatioWidth = ratio.width; value.customRatioHeight = ratio.height;
    }
    renderMenus(); change(true);
  });
  listen(root.querySelector('[data-align]'), 'click', () => {
    fitVersion += 1; value.alignTo16 = !value.alignTo16;
    if (value.alignTo16 && value.customSize) {
      value.customWidth = alignGenerationDimension(value.customWidth); value.customHeight = alignGenerationDimension(value.customHeight);
      const ratio = normalizeRatio(value.customWidth, value.customHeight);
      value.customRatioWidth = ratio.width; value.customRatioHeight = ratio.height;
    }
    renderMenus(); change(true);
  });
  listen(root.querySelector('.generation-fit-image'), 'click', () => {
    const attachment = value.attachments.find((item) => item.url);
    if (!attachment) return;
    const version = ++fitVersion;
    const image = new Image();
    image.onload = () => {
      if (signal.aborted || value.mode !== 'image' || version !== fitVersion || !value.attachments.some((item) => item.url === attachment.url)) return;
      const ratio = normalizeRatio(image.naturalWidth, image.naturalHeight);
      supplied.add('ratio');
      value.ratio = '自定义'; value.customRatioWidth = ratio.width; value.customRatioHeight = ratio.height;
      value.fitImage = true; value.customSize = false; renderMenus(); change(true);
    };
    image.onerror = () => { if (!signal.aborted && version === fitVersion) reportError(new Error('无法读取参考图片尺寸')); };
    image.src = attachment.url;
  });
  listen(prompt, 'input', () => { value.prompt = prompt.value; change(); });
  listen(prompt, 'keydown', (event) => {
    if (value.mode !== 'agent' || event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!submitButton.disabled && !submitButton.hidden) submitButton.click();
  });
  for (const [field, select] of Object.entries(fields)) listen(select, 'change', () => {
    supplied.add(field);
    if (field === 'mode') {
      supplied.delete('resolution'); supplied.delete('ratio');
      sync({ mode: select.value }, true); return;
    }
    value[field] = field === 'count' ? Number(select.value) : select.value;
    if (field === 'platformId') { value.model = ''; renderModels('image', 'platformId', 'model'); }
    if (field === 'textPlatformId') { value.textModel = ''; renderModels('text', 'textPlatformId', 'textModel'); }
    if (field === 'imagePlatformId') { value.imageModel = ''; renderModels('image', 'imagePlatformId', 'imageModel'); }
    renderMenus(); change(IMAGE_SETTING_KEYS.includes(field) || field === 'count');
  });
  listen(root, 'click', (event) => {
    const skill = event.target.closest('[data-skill]');
    if (skill) {
      value.skillId = skill.dataset.skill;
      const menu = root.querySelector('.creation-composer__skills'); menu.open = false;
      renderSkills(); change(); menu.querySelector('summary').focus();
      return;
    }
    const option = event.target.closest('[data-option], [data-choice]');
    if (!option || option.disabled) return;
    event.preventDefault();
    if (option.dataset.option) {
      const select = fields[option.dataset.option];
      const dropdown = option.closest('details');
      select.value = option.dataset.value;
      dropdown.open = false;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      dropdown.querySelector('summary').focus();
    } else {
      const field = option.dataset.choice;
      if (value.mode === 'image' && (field === 'ratio' || field === 'resolution')) {
        fitVersion += 1; value.customSize = false;
        if (field === 'ratio') {
          value.fitImage = false;
          const [width, height] = option.dataset.value === '自动' ? [3, 4] : option.dataset.value.split(':').map(Number);
          value.customRatioWidth = width; value.customRatioHeight = height;
        }
      }
      supplied.add(field); value[field] = field === 'count' ? Number(option.dataset.value) : option.dataset.value;
      if (field === 'count') fields.count.value = String(value.count);
      renderMenus(); change(IMAGE_SETTING_KEYS.includes(field) || field === 'count' || field === 'background');
    }
  });
  listen(document, 'pointerdown', (event) => {
    for (const menu of root.querySelectorAll('details[open]')) if (!menu.contains(event.target)) menu.open = false;
  });
  listen(root, 'keydown', (event) => {
    const menu = event.target.closest('details');
    if (!menu) return;
    if (event.key === 'Escape' && menu.open) { event.preventDefault(); event.stopPropagation(); menu.open = false; menu.querySelector('summary').focus(); }
    if (event.target.matches('input, textarea') || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault(); menu.open = true;
    const buttons = [...menu.querySelectorAll('.generation-param-menu button:not(:disabled)')];
    const index = buttons.indexOf(event.target);
    buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  });
  for (const menu of root.querySelectorAll('details')) listen(menu.querySelector('summary'), 'click', (event) => {
    if (event.currentTarget.getAttribute('aria-disabled') === 'true') { event.preventDefault(); return; }
    for (const other of root.querySelectorAll('details[open]')) if (other !== menu && !other.contains(menu)) other.open = false;
  });
  listen(root.querySelector('.creation-composer__attach'), 'click', () => fileInput.click());
  const acceptFiles = (files) => {
    const accepted = [];
    const currentCount = value.attachments.length;
    for (const file of files) {
      const type = (file.type || '').toLowerCase();
      const byName = !type && /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.name || '');
      if (!IMAGE_TYPES.has(type) && type !== 'image/jpg' && !byName) { reportError(new Error(`${file.name || '文件'}不是支持的图片格式`)); continue; }
      if (file.size > MAX_FILE_SIZE) { reportError(new Error(`${file.name} 超过 50MB`)); continue; }
      if (currentCount + accepted.length >= MAX_FILES) { reportError(new Error('最多添加 32 张参考图片')); break; }
      accepted.push(file);
    }
    if (accepted.length) return onFiles?.(accepted);
  };
  listen(fileInput, 'change', () => { acceptFiles([...fileInput.files]); fileInput.value = ''; });
  listen(root, 'dragover', (event) => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); root.classList.add('is-dragging'); } });
  listen(root, 'dragleave', (event) => { if (!root.contains(event.relatedTarget)) root.classList.remove('is-dragging'); });
  listen(root, 'drop', (event) => { if (event.dataTransfer?.files.length) { event.preventDefault(); root.classList.remove('is-dragging'); acceptFiles([...event.dataTransfer.files]); } });
  listen(prompt, 'paste', (event) => { const files = [...(event.clipboardData?.files || [])]; if (files.length) { event.preventDefault(); acceptFiles(files); } });
  listen(root.querySelector('.creation-composer__templates'), 'click', (event) => onTemplates?.(event.currentTarget));
  listen(submitButton, 'click', () => {
    if (submitButton.disabled || submitButton.hidden) return;
    playToss();
    const pairs = value.mode === 'agent' ? [['textPlatformId', 'textModel', 'text']] : [['platformId', 'model', 'image']];
    if (loading || pairs.some(([platform, model, kind]) => !modelsFor(value[platform], kind).includes(value[model]))) {
      reportError(new Error('请重新选择有效的平台和模型')); return;
    }
    onSubmit?.(snapshot());
  });
  listen(root.querySelector('.creation-composer__cancel'), 'click', () => onSubmit?.(snapshot(), { cancel: true }));
  listen(optimizeButton, 'click', async () => {
    syncOptimization();
    if (optimizationRequest) {
      if (Date.now() < optimizationRequest.stopAt) return;
      cancelOptimization(); syncOptimization(); return;
    }
    if (optimizationOriginal !== null) {
      value.prompt = optimizationOriginal; prompt.value = value.prompt; change(); return;
    }
    if (!value.prompt.trim()) { reportError(new Error('请先输入创作描述')); return; }
    const original = value.prompt;
    const request = { controller: new AbortController(), stopAt: Date.now() + 15000, timer: null };
    optimizationRequest = request;
    request.timer = setTimeout(() => { if (optimizationRequest === request) syncOptimization(); }, 15000);
    errorBox.textContent = '';
    syncOptimization();
    try {
      const response = await fetch('/api/translate-optimize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'optimize', text: original }), signal: request.controller.signal });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        const detail = typeof result.detail === 'string' ? result.detail : typeof result.error === 'string' ? result.error : '';
        throw new Error(detail || `描述优化失败（HTTP ${response.status}）`);
      }
      const result = await response.json();
      if (signal.aborted || request.controller.signal.aborted || optimizationRequest !== request) return;
      if (typeof result.text !== 'string') throw new Error('描述优化响应格式无效');
      if (value.prompt !== original) return;
      clearTimeout(request.timer);
      optimizationRequest = null;
      optimizationOriginal = original; optimizationText = result.text;
      value.prompt = result.text; prompt.value = result.text; change();
      if (typeof window.playSuccessSound === 'function') window.playSuccessSound();
    } catch (error) {
      if (!signal.aborted && !request.controller.signal.aborted && optimizationRequest === request) reportError(error);
    } finally {
      clearTimeout(request.timer);
      if (optimizationRequest === request) { optimizationRequest = null; if (!signal.aborted) syncOptimization(); }
    }
  });

  const agentKeys = ['resolution', 'ratio', 'ratioAuto', 'autoModel', 'textPlatformId', 'textModel', 'imagePlatformId', 'imageModel'];
  let agentDefaults = {};
  let preferenceSaving = Promise.resolve();
  let preferenceVersion = 0;
  const persistAgentPreferences = () => {
    if (loading || value.mode !== 'agent') return;
    const settings = { mode: 'auto', ...Object.fromEntries(agentKeys.map((key) => [key, value[key]])) };
    if (settings.ratio === '自定义') settings.ratio = '自动';
    agentDefaults = { ...settings };
    const version = ++preferenceVersion;
    preferenceSaving = preferenceSaving.catch(() => {}).then(async () => {
      const response = await fetch('/api/settings/agent', { method: 'PUT', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings) });
      if (!response.ok) throw new Error(`保存 Agent 偏好失败（HTTP ${response.status}）`);
      if (!signal.aborted && version === preferenceVersion) {
        const event = new CustomEvent('agent-settings-changed', { detail: settings });
        event.composerOrigin = root;
        window.dispatchEvent(event);
      }
    }).catch((error) => { if (!signal.aborted && error.name !== 'AbortError') reportError(error); });
  };
  listen(root, 'change', (event) => {
    const field = event.target.dataset.setting || event.target.dataset.field;
    if (agentKeys.includes(field)) persistAgentPreferences();
  });
  listen(root, 'click', (event) => {
    if (event.target.closest('[data-choice="ratio"]:not(:disabled), [data-choice="resolution"]:not(:disabled)')) persistAgentPreferences();
  });
  listen(window, 'agent-settings-changed', (event) => {
    if (!event.detail || event.composerOrigin === root) return;
    preferenceVersion += 1;
    const patch = Object.fromEntries(agentKeys.filter((key) => event.detail[key] !== undefined).map((key) => [key, event.detail[key]]));
    agentDefaults = { ...agentDefaults, ...patch };
    if (value.mode === 'agent') {
      for (const key of Object.keys(patch)) supplied.add(key);
      sync(patch);
    }
  });
  let configVersion = 0;
  let configRetryTimer;
  let configRetryDelay = 1000;
  let configError = '';
  signal.addEventListener('abort', () => clearTimeout(configRetryTimer), { once: true });
  const loadConfig = async () => {
    clearTimeout(configRetryTimer);
    if (signal.aborted) return;
    const version = ++configVersion;
    loading = true;
    const requests = [fetch('/api/settings', { signal }), fetch('/api/settings/agent', { signal })];
    try {
      const [settingsResponse, agentResponse] = await Promise.all(requests);
      if (!settingsResponse.ok) throw Object.assign(new Error(`读取平台配置失败（HTTP ${settingsResponse.status}）`), { status: settingsResponse.status });
      if (!agentResponse.ok) throw Object.assign(new Error(`读取 Agent 配置失败（HTTP ${agentResponse.status}）`), { status: agentResponse.status });
      const [settings, agent] = await Promise.all([settingsResponse.json(), agentResponse.json()]);
      if (signal.aborted || version !== configVersion) return;
      activePlatformId = settings.activePlatformId;
      platforms = Array.isArray(settings.platforms) ? settings.platforms : [];
      agentDefaults = { ...pick(agent, agentKeys), ...agentDefaults };
      const imageFallback = platforms.find((item) => item.id === activePlatformId && item.imageModels?.length) || platforms.find((item) => item.imageModels?.length);
      const textFallback = platforms.find((item) => item.id === activePlatformId && item.textModels?.length) || platforms.find((item) => item.textModels?.length);
      for (const key of ['textPlatformId', 'textModel', 'imagePlatformId', 'imageModel']) if (!value[key] && agent[key]) value[key] = agent[key];
      if (!value.textPlatformId && textFallback) value.textPlatformId = textFallback.id;
      if (!value.imagePlatformId && imageFallback) value.imagePlatformId = imageFallback.id;
      if (value.mode === 'agent' && !supplied.has('resolution') && agent.resolution) value.resolution = agent.resolution;
      if (value.mode === 'agent' && !supplied.has('ratio') && agent.ratio) value.ratio = agent.ratio;
      for (const key of ['ratioAuto', 'autoModel']) if (!supplied.has(key) && typeof agent[key] === 'boolean') value[key] = agent[key];
      loading = false;
      configRetryDelay = 1000;
      if (errorBox.textContent === configError) errorBox.textContent = '';
      configError = '';
      sync();
      onConfig?.();
      if (skillsError) void loadSkills();
    } catch (error) {
      if (signal.aborted || version !== configVersion || error.name === 'AbortError') return;
      const retry = !error.status || error.status >= 500 || [408, 429].includes(error.status);
      if (retry) {
        configError = `${error.message}，正在等待后端就绪，稍后自动重试…`;
        errorBox.textContent = configError;
        configRetryTimer = setTimeout(loadConfig, configRetryDelay);
        configRetryDelay = Math.min(configRetryDelay * 2, 10000);
      } else {
        loading = false; renderConfig(); renderMenus(); reportError(error);
      }
    }
  };
  listen(window, 'api-settings-changed', loadConfig);
  sync();
  loadConfig();
  void loadSkills();

  return {
    getValue: snapshot,
    addFiles: acceptFiles,
    getPlatforms: () => platforms,
    platformName: (id) => platforms.find((item) => item.id === id)?.name || id || '未知平台',
    setValue(next, { reset = false } = {}) {
      if (signal.aborted) return;
      if (reset) {
        cancelOptimization(); optimizationOriginal = null; optimizationText = DEFAULT_VALUE.prompt;
        supplied.clear();
        for (const key of Object.keys(value)) delete value[key];
        Object.assign(value, DEFAULT_VALUE, recentImageSettings, pick(agentDefaults, agentKeys.slice(2)), { attachments: [] });
      }
      for (const key of Object.keys(next || {})) if (next[key] !== undefined) supplied.add(key);
      errorBox.textContent = ''; sync(next);
    },
    setBusy(next, { submitting: pending = false } = {}) { if (signal.aborted) return; agentBusy = Boolean(next); submitting = pending; updateSubmit(); },
    focus() { if (!signal.aborted) prompt.focus(); },
    destroy() { if (signal.aborted) return; lifecycle.abort(); container.replaceChildren(); },
  };
}
