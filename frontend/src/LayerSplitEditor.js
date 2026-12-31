import { MAX_SPLIT_LAYERS } from './constants.js';
import { resizeCropRect } from './crop-rect.js';
import { generationParamOption } from './generation-param-menu.js';
import { mountInspirationImageView } from './inspiration-image-view.js';
import { escapeHtml } from './utils.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const MIN_REGION_SIZE = 2;
const DIRECTION_KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function formatTimer(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function bindParameterMenu(select) {
  const field = select.parentElement;
  const trigger = field.querySelector('button');
  const menu = field.querySelector('[popover]');
  if (typeof menu?.showPopover !== 'function') return () => {};
  select.hidden = true;
  trigger.hidden = false;

  function render() {
    const selected = select.selectedOptions[0];
    const label = selected?.textContent || '请选择';
    trigger.querySelector('span').textContent = label;
    trigger.setAttribute('aria-label', `${select.getAttribute('aria-label')}：${label}`);
    trigger.title = label;
    trigger.disabled = select.disabled;
    menu.innerHTML = Array.from(select.options, (option) => generationParamOption(
      select.name, option.value, option.textContent, option.selected,
    )).join('');
  }

  menu.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'open') return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(window.innerWidth - 16, Math.max(rect.width, 140));
    const roomBelow = window.innerHeight - rect.bottom - 12;
    const roomAbove = rect.top - 12;
    const desiredHeight = Math.min(196, 16 + 28 * select.options.length);
    const opensBelow = roomBelow >= desiredHeight || roomBelow >= roomAbove;
    Object.assign(menu.style, {
      left: `${Math.min(rect.left, window.innerWidth - width - 8)}px`,
      top: opensBelow ? `${rect.bottom + 4}px` : 'auto',
      bottom: opensBelow ? 'auto' : `${window.innerHeight - rect.top + 4}px`,
      width: `${width}px`,
      maxHeight: `${Math.min(196, opensBelow ? roomBelow : roomAbove)}px`,
    });
  });
  menu.addEventListener('toggle', (event) => {
    if (event.newState === 'open') (menu.querySelector('.is-selected') || menu.firstElementChild)?.focus({ preventScroll: true });
  });
  menu.addEventListener('click', (event) => {
    const option = event.target.closest('.generation-param-option');
    if (!option) return;
    select.value = option.dataset.value;
    menu.hidePopover();
    select.dispatchEvent(new Event('change', { bubbles: true }));
    trigger.focus({ preventScroll: true });
  });
  menu.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [...menu.querySelectorAll('button')];
    const index = Math.max(0, items.indexOf(document.activeElement));
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  });
  select.addEventListener('change', render);
  return render;
}

export function openLayerSplitEditor({
  url,
  resolver,
  defaults,
  initialState = null,
  onAnalyze,
  onExecute,
  onClose,
  icon,
}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'layer-split-editor';
  dialog.setAttribute('aria-labelledby', 'layer-split-title');
  const parameter = (name, label, options = '') => `
    <div class="layer-split-parameter">
      <button class="generation-param-trigger" type="button" aria-label="${label}" popovertarget="layer-split-menu-${name}" hidden><span></span>${icon('arrow-down')}</button>
      <select name="${name}" aria-label="${label}">${options}</select>
      <div class="generation-param-menu generation-param-menu-model" id="layer-split-menu-${name}" popover="auto"></div>
    </div>`;

  const hasInitialLayers = Array.isArray(initialState?.layers) && initialState.layers.length > 0;
  let phase = hasInitialLayers ? 'result' : 'plan'; // 'plan' | 'analyzing' | 'result'
  let manual = Boolean(initialState?.manual);
  let regions = hasInitialLayers
    ? initialState.layers.map((layer) => ({ ...layer.bounds, visible: layer.visible !== false }))
    : [];
  let layers = hasInitialLayers
    ? initialState.layers.map((layer, index) => ({
      ...layer,
      id: index + 1,
      checked: layer.checked !== false,
      visible: layer.visible !== false,
      bounds: { ...layer.bounds },
    }))
    : [];
  let selectedIndex = hasInitialLayers ? 0 : -1;
  let propsExpanded = true;
  let imageReady = false;
  let analyzeController = null;
  let analyzeTimer = null;
  let drag = null;
  let anchor = null;
  let cursor = null;
  let draft = null;

  dialog.innerHTML = `
    <section class="layer-split-preview" aria-label="原图预览">
      <div class="layer-split-viewport">
        <div class="layer-split-picture" hidden>
          <img alt="待拆分的原图" draggable="false">
          <div class="layer-split-boxes" role="group" aria-label="框选区域" hidden></div>
        </div>
      </div>
      <p class="layer-split-preview-status" role="status">正在载入图片…</p>
      <button class="layer-split-back" type="button" aria-label="返回画布">${icon('arrow-left')}</button>
      <button class="iae-zoom layer-split-zoom" type="button" title="切换原始大小与适应窗口" disabled>100%</button>
    </section>
    <div class="layer-split-settings">
      <div class="layer-split-header">
        <h1 id="layer-split-title">拆分图层</h1>
      </div>

      <form class="layer-split-plan-view">
        <fieldset class="layer-split-mode" aria-label="拆分方式">
          <label><input type="radio" name="mode" value="auto" ${manual ? '' : 'checked'}><span>自动规划</span></label>
          <label><input type="radio" name="mode" value="manual" ${manual ? 'checked' : ''}><span>手动规划</span></label>
        </fieldset>
        <div class="layer-split-count" ${manual ? 'hidden' : ''}>
          <label for="layer-split-count">图层数量（数量为0时由模型自动决定）</label>
          <div class="layer-split-stepper">
            <button type="button" data-step="-1" aria-label="减少图层">−</button>
            <input id="layer-split-count" name="count" type="number" min="0" max="${MAX_SPLIT_LAYERS}" step="1" value="${Number(initialState?.count) || 0}" required>
            <button type="button" data-step="1" aria-label="增加图层">+</button>
          </div>
        </div>
        <div class="layer-split-manual" ${manual ? '' : 'hidden'}>
          <div class="layer-split-section-head">
            <span>框选区域</span>
          </div>
          <ol class="layer-split-region-list" aria-label="已框选区域"></ol>
          <p class="layer-split-draw-help">在左侧原图上拖动即可框选区域。选中后可拖边线或角点调整，按住 Ctrl 可从框内拖动。</p>
        </div>
        <label class="layer-split-field">
          <span>拆分要求（可选）</span>
          <textarea name="requirement" rows="6" maxlength="2000" placeholder="描述你的拆分要求，如：把文字和背景各拆一层。留空则AI自动分析">${escapeHtml(initialState?.requirement || '')}</textarea>
        </label>
        <p class="layer-split-error" data-error="plan" role="alert" hidden></p>
        <button class="layer-split-primary layer-split-analyze-btn" type="submit" disabled>开始分析</button>
      </form>

      <div class="layer-split-analyzing-view" hidden>
        <div class="layer-split-analyzing-row">
          <div class="layer-split-analyzing-title">
            ${icon('layer-split')}
            <span>正在分析元素...</span>
          </div>
          <div class="layer-split-analyzing-actions">
            <span class="layer-split-elapsed">已用时 00:00</span>
            <button type="button" class="layer-split-cancel-btn">取消</button>
          </div>
        </div>
      </div>

      <div class="layer-split-result-view" hidden>
        <div class="layer-split-result-subbar">
          <div class="layer-split-result-subtitle">
            ${icon('layer-split')}
            <span>规划结果</span>
          </div>
          <button type="button" class="layer-split-reset-btn" aria-label="返回重新规划" title="返回重新规划">${icon('template-close')}</button>
        </div>

        <div class="layer-split-elements-section">
          <div class="layer-split-section-head">
            <div class="layer-split-elements-title">
              <span>分层元素</span>
              <span class="layer-split-elements-count">0</span>
            </div>
          </div>
          <div class="layer-split-list-wrap">
            <ol class="layer-split-element-list" aria-label="分层元素列表"></ol>
          </div>
        </div>

        <div class="layer-split-card layer-split-props-card">
          <button type="button" class="layer-split-props-toggle" aria-expanded="true">
            <span class="layer-split-props-heading">
              <span class="layer-split-props-label">元素属性</span>
              <strong class="layer-split-props-name"></strong>
            </span>
            <span class="layer-split-props-arrow">${icon('arrow-down')}</span>
          </button>
          <div class="layer-split-props-body">
            <label class="layer-split-field">
              <span>外观描述</span>
              <textarea class="layer-split-desc-input" rows="4" maxlength="1000" placeholder="描述该层的外观、颜色、位置与需保留的细节"></textarea>
            </label>
          </div>
        </div>

        <form class="layer-split-card layer-split-exec-card">
          <div class="layer-split-field">
            <span>图像拆分模型</span>
            <div class="layer-split-model-row">
              ${parameter('imagePlatform', '图像拆分平台')}
              ${parameter('imageModel', '图像拆分模型')}
            </div>
          </div>
          <div class="layer-split-exec-grid">
            <div class="layer-split-field">
              <span>输出分辨率</span>
              ${parameter('resolution', '输出分辨率', '<option value="1K">1K</option><option value="2K" selected>2K</option><option value="4K">4K</option>')}
            </div>
            <div class="layer-split-field">
              <div class="layer-split-boundary-label">
                <span>图片边界</span>
                <div class="layer-split-crop-help">
                  <button type="button" aria-label="图片边界说明" aria-describedby="layer-split-boundary-tip">${icon('help-circle')}</button>
                  <div id="layer-split-boundary-tip" role="tooltip">
                    <p><strong>与原图一致：</strong><span>使用原图拆分，输出比例与原图相同。</span></p>
                    <p><strong>裁剪至元素本身：</strong><span>将原图按区域裁剪，只保留元素本身，输出比例与框选区域相同。</span></p>
                    <p><strong>裁剪还原至原位：</strong><span>先按区域裁剪生成，再按原坐标贴回原图尺寸，防止元素偏位或放大。</span></p>
                  </div>
                </div>
              </div>
              ${parameter('boundary', '图片边界', '<option value="original" selected>与原图一致</option><option value="crop">裁剪至元素本身</option><option value="crop-compose">裁剪还原至原位</option>')}
            </div>
          </div>
          <p class="layer-split-error" data-error="result" role="alert" hidden></p>
          <button class="layer-split-primary layer-split-exec-btn" type="submit">
            ${icon('layer-split-run')}
            <span>执行拆分</span>
          </button>
        </form>
      </div>
    </div>`;

  const viewport = dialog.querySelector('.layer-split-viewport');
  const picture = dialog.querySelector('.layer-split-picture');
  const image = picture.querySelector('img');
  const boxes = dialog.querySelector('.layer-split-boxes');
  const zoom = dialog.querySelector('.layer-split-zoom');
  const status = dialog.querySelector('.layer-split-preview-status');

  const planForm = dialog.querySelector('.layer-split-plan-view');
  const planFields = planForm.elements;
  const regionList = planForm.querySelector('.layer-split-region-list');
  const analyzeBtn = planForm.querySelector('.layer-split-analyze-btn');
  const planError = planForm.querySelector('[data-error="plan"]');

  const analyzingView = dialog.querySelector('.layer-split-analyzing-view');
  const elapsedEl = analyzingView.querySelector('.layer-split-elapsed');
  const cancelBtn = analyzingView.querySelector('.layer-split-cancel-btn');

  const resultView = dialog.querySelector('.layer-split-result-view');
  const resetBtn = resultView.querySelector('.layer-split-reset-btn');
  const elementsCount = resultView.querySelector('.layer-split-elements-count');
  const elementListWrap = resultView.querySelector('.layer-split-list-wrap');
  const elementList = resultView.querySelector('.layer-split-element-list');
  const propsCard = resultView.querySelector('.layer-split-props-card');
  const propsToggle = resultView.querySelector('.layer-split-props-toggle');
  const propsName = resultView.querySelector('.layer-split-props-name');
  const propsBody = resultView.querySelector('.layer-split-props-body');
  const descInput = resultView.querySelector('.layer-split-desc-input');

  const execForm = resultView.querySelector('.layer-split-exec-card');
  const execFields = execForm.elements;
  const execBtn = execForm.querySelector('.layer-split-exec-btn');
  const resultError = execForm.querySelector('[data-error="result"]');

  const preview = mountInspirationImageView(viewport, zoom, {
    frame: picture,
    canPan: (event) => !event.composedPath().includes(boxes),
  });

  function showError(message, target = phase === 'result' ? 'result' : 'plan') {
    const el = target === 'result' ? resultError : planError;
    el.textContent = message || '';
    el.hidden = !message;
  }

  function clearErrors() {
    showError('', 'plan');
    showError('', 'result');
  }

  function activeBoxesList() {
    if (phase === 'result') return layers.map((layer) => ({ ...layer.bounds, visible: layer.checked !== false && layer.visible !== false }));
    if (phase === 'plan' && manual) return regions;
    return [];
  }

  function boxesInteractive() {
    return (phase === 'plan' && manual) || phase === 'result';
  }

  function setModelChoices() {
    const platform = execFields.imagePlatform;
    const model = execFields.imageModel;
    const renderPlatform = bindParameterMenu(platform);
    const renderModel = bindParameterMenu(model);
    const choices = resolver.platformsForKind('image');
    const preferred = initialState?.generation?.platformId ? initialState.generation : (defaults?.image || {});
    platform.replaceChildren(...choices.map((item) => new Option(item.name, item.id)));
    if (!choices.length) platform.add(new Option('无可用平台', ''));
    if (choices.some((item) => item.id === preferred.platformId)) platform.value = preferred.platformId;
    const changeModelOptions = (preferredModel) => {
      const models = resolver.platformModels(platform.value, 'image');
      model.replaceChildren(...models.map((id) => new Option(resolver.modelDisplayName(platform.value, id), id)));
      if (!models.length) model.add(new Option('无可用模型', ''));
      if (models.includes(preferredModel)) model.value = preferredModel;
      model.disabled = !models.length;
      renderModel();
    };
    changeModelOptions(preferred.model);
    platform.disabled = !choices.length;
    renderPlatform();
    platform.addEventListener('change', () => changeModelOptions());
  }

  setModelChoices();
  if (initialState?.resolution) execFields.resolution.value = initialState.resolution;
  const initialBoundary = initialState?.boundary || (initialState?.crop ? 'crop' : 'original');
  if (['original', 'crop', 'crop-compose'].includes(initialBoundary)) execFields.boundary.value = initialBoundary;
  bindParameterMenu(execFields.resolution)();
  bindParameterMenu(execFields.boundary)();

  const cropHelp = execForm.querySelector('.layer-split-crop-help');
  const cropTip = cropHelp.querySelector('[role="tooltip"]');
  const resetCropTip = () => cropHelp.classList.remove('is-dismissed');
  cropHelp.addEventListener('pointerenter', resetCropTip);
  cropHelp.addEventListener('focusin', resetCropTip);

  const getRect = (a, b) => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  });

  function setBoxPosition(element, { x, y, width, height }) {
    if (!image.naturalWidth || !image.naturalHeight) return;
    element.style.left = `${x / image.naturalWidth * 100}%`;
    element.style.top = `${y / image.naturalHeight * 100}%`;
    element.style.width = `${width / image.naturalWidth * 100}%`;
    element.style.height = `${height / image.naturalHeight * 100}%`;
  }

  function showDraft() {
    if (!draft) return;
    draft.hidden = !cursor || drag?.kind === 'edit';
    if (!draft.hidden) setBoxPosition(draft, getRect(drag?.start || anchor || cursor, cursor));
  }

  function updateListFade() {
    if (!elementListWrap || !elementList) return;
    const hasOverflow = elementList.scrollHeight - elementList.clientHeight > 2;
    const atBottom = elementList.scrollTop + elementList.clientHeight >= elementList.scrollHeight - 2;
    elementListWrap.classList.toggle('has-bottom-fade', hasOverflow && !atBottom);
  }

  function paintBoxes() {
    const items = activeBoxesList();
    const show = boxesInteractive() && Boolean(image.naturalWidth);
    boxes.hidden = !show;
    boxes.tabIndex = show ? 0 : -1;
    boxes.classList.toggle('is-result-mode', phase === 'result');
    boxes.classList.toggle('has-selection', selectedIndex >= 0 && Boolean(items[selectedIndex]?.visible));
    boxes.replaceChildren();
    if (!show) return;

    items.forEach((rect, index) => {
      if (!rect.visible) return;
      const id = index + 1;
      const selected = index === selectedIndex;
      const box = document.createElement('div');
      box.className = 'layer-split-box';
      box.classList.toggle('is-selected', selected);
      box.dataset.box = String(index);
      setBoxPosition(box, rect);
      box.innerHTML = `<span class="layer-split-box-number" data-edit="move">${id}</span><button class="layer-split-box-delete" type="button" data-box-delete="${index}" aria-label="删除区域 ${id}">×</button>
        ${['n', 'e', 's', 'w'].map((edge) => `<span class="layer-split-box-edge layer-split-box-edge-${edge}" data-edit="move"></span>`).join('')}
        ${selected ? ['nw', 'ne', 'sw', 'se'].map((corner) => `<span class="layer-split-box-handle iae-crop-handle iae-crop-handle-${corner}" data-edit="${corner}"></span>`).join('') : ''}`;
      boxes.append(box);
    });
    draft = document.createElement('div');
    draft.className = 'layer-split-box layer-split-box-draft';
    draft.hidden = true;
    boxes.append(draft);
    showDraft();
  }

  function paintManualList() {
    regionList.replaceChildren();
    regions.forEach((rect, index) => {
      const id = index + 1;
      const selected = index === selectedIndex;
      const item = document.createElement('li');
      item.classList.toggle('is-selected', selected);
      item.innerHTML = `
        <button type="button" class="layer-split-icon-btn" data-region="${index}" data-action="visibility" aria-label="切换区域 ${id} 显示" aria-pressed="${rect.visible}" title="${rect.visible ? '隐藏框线' : '显示框线'}">${icon(rect.visible ? 'template-eye' : 'template-eye-off')}</button>
        <button type="button" class="layer-split-row-select" data-region="${index}" data-action="select" aria-pressed="${selected}">区域 ${id}</button>
        <button type="button" class="layer-split-icon-btn" data-region="${index}" data-action="delete" aria-label="删除区域 ${id}" title="删除区域">${icon('template-close')}</button>`;
      regionList.append(item);
    });
  }

  function paintProps() {
    const current = layers[selectedIndex] || null;
    propsCard.hidden = !current;
    if (!current) return;
    propsName.textContent = current.name;
    propsToggle.setAttribute('aria-expanded', String(propsExpanded));
    propsCard.classList.toggle('is-collapsed', !propsExpanded);
    propsBody.hidden = !propsExpanded;
    if (descInput.value !== current.description) descInput.value = current.description;
  }

  function paintResultList() {
    elementsCount.textContent = String(layers.length);
    elementList.replaceChildren();
    layers.forEach((layer, index) => {
      const selected = index === selectedIndex;
      const item = document.createElement('li');
      item.classList.toggle('is-selected', selected);
      item.innerHTML = `
        <label class="layer-split-checkbox">
          <input type="checkbox" data-element-check="${index}" ${layer.checked !== false ? 'checked' : ''}>
          <span></span>
        </label>
        <button type="button" class="layer-split-row-select" data-element-select="${index}" aria-pressed="${selected}">${escapeHtml(layer.name)}</button>
        <button type="button" class="layer-split-icon-btn" data-element-delete="${index}" aria-label="删除${escapeHtml(layer.name)}" title="删除">${icon('template-close')}</button>`;
      elementList.append(item);
    });
    paintProps();
    execBtn.disabled = !imageReady || !layers.some((layer) => layer.checked !== false);
    requestAnimationFrame(updateListFade);
  }

  function syncPhase() {
    planForm.hidden = phase !== 'plan';
    analyzingView.hidden = phase !== 'analyzing';
    resultView.hidden = phase !== 'result';
    if (phase === 'plan') {
      planForm.querySelector('.layer-split-manual').hidden = !manual;
      planForm.querySelector('.layer-split-count').hidden = manual;
      planFields.count.disabled = manual;
      paintManualList();
    } else if (phase === 'result') {
      if (selectedIndex >= layers.length) {
        selectedIndex = layers.length ? 0 : -1;
      }
      paintResultList();
    }
    paintBoxes();
  }

  function stopAnalyzeTimer() {
    if (analyzeTimer) {
      clearInterval(analyzeTimer);
      analyzeTimer = null;
    }
  }

  function abortAnalysis() {
    stopAnalyzeTimer();
    analyzeController?.abort();
    analyzeController = null;
  }

  function point(event) {
    const bounds = boxes.getBoundingClientRect();
    return {
      x: Math.round(clamp((event.clientX - bounds.left) / bounds.width, 0, 1) * image.naturalWidth),
      y: Math.round(clamp((event.clientY - bounds.top) / bounds.height, 0, 1) * image.naturalHeight),
    };
  }

  function rectTargetAt(index) {
    return phase === 'result' ? layers[index]?.bounds : regions[index];
  }

  function regionAt(event) {
    const box = event.target.closest('[data-box]');
    if (box) return Number(box.dataset.box);
    const { x, y } = point(event);
    const list = activeBoxesList();
    return list.findLastIndex((region) => region.visible && x >= region.x && x <= region.x + region.width
      && y >= region.y && y <= region.y + region.height);
  }

  function editRect(rect, handle, dx, dy) {
    const { naturalWidth, naturalHeight } = image;
    if (handle !== 'move') {
      dx = handle.endsWith('w') ? clamp(dx, -rect.x, rect.width - MIN_REGION_SIZE)
        : clamp(dx, MIN_REGION_SIZE - rect.width, naturalWidth - rect.x - rect.width);
      dy = handle.startsWith('n') ? clamp(dy, -rect.y, rect.height - MIN_REGION_SIZE)
        : clamp(dy, MIN_REGION_SIZE - rect.height, naturalHeight - rect.y - rect.height);
    }
    return resizeCropRect(rect, handle, dx, dy, (value) => ({
      ...value,
      x: clamp(value.x, 0, naturalWidth - value.width),
      y: clamp(value.y, 0, naturalHeight - value.height),
    }));
  }

  function addRegion(first, second) {
    if (phase !== 'plan' || !manual) return;
    if (regions.length >= MAX_SPLIT_LAYERS) {
      showError(`最多框选 ${MAX_SPLIT_LAYERS} 个区域`, 'plan');
      return;
    }
    const rect = getRect(first, second);
    if (rect.width < MIN_REGION_SIZE || rect.height < MIN_REGION_SIZE) {
      showError('框选区域太小，请重新框选', 'plan');
      return;
    }
    regions.push({ ...rect, visible: true });
    selectedIndex = regions.length - 1;
    cursor = null;
    showError('', 'plan');
    paintManualList();
    paintBoxes();
  }

  function pickCorner(value) {
    if (!anchor) {
      anchor = value;
      showDraft();
      return;
    }
    const first = anchor;
    anchor = null;
    addRegion(first, value);
    showDraft();
  }

  function clearGesture() {
    const previous = drag;
    drag = anchor = cursor = null;
    if (previous?.kind === 'edit') setBoxPosition(previous.box, previous.rect);
    if (previous && boxes.hasPointerCapture(previous.id)) boxes.releasePointerCapture(previous.id);
    showDraft();
  }

  function editedRegion(gesture, event) {
    const bounds = boxes.getBoundingClientRect();
    const dx = Math.round((event.clientX - gesture.x) * image.naturalWidth / bounds.width);
    const dy = Math.round((event.clientY - gesture.y) * image.naturalHeight / bounds.height);
    return editRect(gesture.rect, gesture.handle, dx, dy);
  }

  function removeItemAt(index) {
    if (phase === 'result') {
      layers.splice(index, 1);
      layers.forEach((layer, idx) => { layer.id = idx + 1; });
      if (selectedIndex === index) selectedIndex = Math.min(index, layers.length - 1);
      else if (selectedIndex > index) selectedIndex -= 1;
      paintResultList();
      paintBoxes();
    } else if (phase === 'plan' && manual) {
      regions.splice(index, 1);
      if (selectedIndex === index) selectedIndex = -1;
      else if (selectedIndex > index) selectedIndex -= 1;
      paintManualList();
      paintBoxes();
    }
  }

  boxes.addEventListener('pointerdown', (event) => {
    if (!boxesInteractive() || drag || event.button !== 0 || !event.isPrimary) return;
    syncMoveCursor(event);
    if (!event.ctrlKey && event.target.closest('button')) return;
    const edit = event.target.closest('[data-edit]');
    const index = event.ctrlKey ? regionAt(event) : Number(edit?.closest('[data-box]')?.dataset.box ?? -1);
    if (event.ctrlKey && index < 0) return;
    if (index < 0 && (phase !== 'plan' || !manual)) {
      if (phase === 'result' && selectedIndex >= 0) {
        selectedIndex = -1;
        paintResultList();
        paintBoxes();
      }
      return;
    }
    if (index < 0 && regions.length >= MAX_SPLIT_LAYERS) {
      showError(`最多框选 ${MAX_SPLIT_LAYERS} 个区域`, 'plan');
      return;
    }
    event.preventDefault();
    boxes.focus({ preventScroll: true });
    const origin = { x: event.clientX, y: event.clientY, id: event.pointerId };
    if (index >= 0) {
      cursor = anchor = null;
      selectedIndex = index;
      const handle = event.ctrlKey ? 'move' : edit.dataset.edit;
      if (phase === 'result') paintResultList();
      else paintManualList();
      paintBoxes();
      const box = boxes.querySelector(`[data-box="${selectedIndex}"]`);
      const target = rectTargetAt(selectedIndex);
      if (!box || !target) return;
      drag = { ...origin, kind: 'edit', handle, box, rect: { ...target } };
    } else {
      cursor = point(event);
      drag = { ...origin, kind: 'draw', start: cursor };
    }
    boxes.setPointerCapture(event.pointerId);
    showDraft();
  });

  boxes.addEventListener('pointermove', (event) => {
    syncMoveCursor(event);
    if (drag && drag.id !== event.pointerId) return;
    if (drag?.kind === 'edit') {
      setBoxPosition(drag.box, editedRegion(drag, event));
      return;
    }
    if (!drag && !anchor) return;
    cursor = point(event);
    showDraft();
  });

  boxes.addEventListener('pointerup', (event) => {
    if (drag?.id !== event.pointerId) return;
    const gesture = drag;
    drag = null;
    const moved = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= 4;
    if (gesture.kind === 'edit') {
      const target = rectTargetAt(selectedIndex);
      if (target) {
        if (moved) Object.assign(target, editedRegion(gesture, event));
        setBoxPosition(gesture.box, target);
      }
      clearErrors();
      return;
    }
    cursor = point(event);
    if (moved) {
      anchor = null;
      addRegion(gesture.start, cursor);
    } else pickCorner(cursor);
    if (!anchor) cursor = null;
    showDraft();
  });

  for (const name of ['pointercancel', 'lostpointercapture']) {
    boxes.addEventListener(name, (event) => { if (drag?.id === event.pointerId) clearGesture(); });
  }

  boxes.addEventListener('click', (event) => {
    const del = event.target.closest('[data-box-delete]');
    if (!del || event.ctrlKey) return;
    clearGesture();
    removeItemAt(Number(del.dataset.boxDelete));
  });

  boxes.addEventListener('keydown', (event) => {
    if (event.target !== boxes || !boxesInteractive() || !image.naturalWidth || drag) return;
    const movement = DIRECTION_KEYS[event.key];
    if (!movement) return;
    const target = rectTargetAt(selectedIndex);
    if (!target) return;
    event.preventDefault();
    Object.assign(target, editRect(target, event.shiftKey ? 'se' : 'move', movement[0], movement[1]));
    setBoxPosition(boxes.querySelector(`[data-box="${selectedIndex}"]`), target);
  });

  regionList.addEventListener('click', (event) => {
    const control = event.target.closest('[data-region]');
    if (!control) return;
    const index = Number(control.dataset.region);
    const region = regions[index];
    const action = control.dataset.action;
    if (!region) return;
    clearGesture();
    if (action === 'visibility') {
      region.visible = !region.visible;
      if (!region.visible && selectedIndex === index) selectedIndex = -1;
      paintManualList();
      paintBoxes();
    } else if (action === 'select') {
      selectedIndex = selectedIndex === index ? -1 : index;
      if (selectedIndex >= 0) region.visible = true;
      paintManualList();
      paintBoxes();
    } else {
      removeItemAt(index);
    }
    showError('', 'plan');
  });

  elementList.addEventListener('change', (event) => {
    const checkbox = event.target.closest('[data-element-check]');
    if (!checkbox) return;
    const index = Number(checkbox.dataset.elementCheck);
    if (!layers[index]) return;
    layers[index].checked = checkbox.checked;
    execBtn.disabled = !imageReady || !layers.some((layer) => layer.checked !== false);
    paintBoxes();
    showError('', 'result');
  });

  elementList.addEventListener('scroll', updateListFade);

  elementList.addEventListener('click', (event) => {
    const selectBtn = event.target.closest('[data-element-select]');
    if (selectBtn) {
      const idx = Number(selectBtn.dataset.elementSelect);
      selectedIndex = selectedIndex === idx ? -1 : idx;
      paintResultList();
      paintBoxes();
      return;
    }
    const delBtn = event.target.closest('[data-element-delete]');
    if (delBtn) {
      removeItemAt(Number(delBtn.dataset.elementDelete));
      showError('', 'result');
    }
  });

  propsToggle.addEventListener('click', () => {
    propsExpanded = !propsExpanded;
    paintProps();
    requestAnimationFrame(updateListFade);
  });

  descInput.addEventListener('input', () => {
    const current = layers[selectedIndex];
    if (current) current.description = descInput.value;
  });

  planForm.addEventListener('change', (event) => {
    if (event.target.name === 'mode') {
      manual = planFields.mode.value === 'manual';
      clearGesture();
      selectedIndex = -1;
      syncPhase();
    }
    showError('', 'plan');
  });

  planForm.querySelectorAll('[data-step]').forEach((button) => {
    button.addEventListener('click', () => {
      const step = Number(button.dataset.step);
      const count = planFields.count.valueAsNumber || 0;
      const next = Math.min(MAX_SPLIT_LAYERS, Math.max(0, count + step));
      planFields.count.value = next === 1 ? (step > 0 ? 2 : 0) : next;
      showError('', 'plan');
    });
  });

  // 开始分析：留在当前页面，切换到「正在分析」，完成后切换到「规划结果」并自动画红框
  planForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (analyzeBtn.disabled || phase !== 'plan') return;
    const count = manual ? 0 : planFields.count.valueAsNumber;
    if (!manual && !(count === 0 || (Number.isInteger(count) && count >= 2 && count <= MAX_SPLIT_LAYERS))) {
      showError(`图层数量请输入 0 或 2–${MAX_SPLIT_LAYERS}`, 'plan');
      planFields.count.focus();
      return;
    }
    if (manual && !regions.length) {
      showError('请先在左侧原图上框选至少一个区域', 'plan');
      return;
    }
    clearErrors();
    clearGesture();
    phase = 'analyzing';
    const startedAt = Date.now();
    elapsedEl.textContent = '已用时 00:00';
    syncPhase();
    analyzeController = new AbortController();
    analyzeTimer = setInterval(() => {
      elapsedEl.textContent = `已用时 ${formatTimer((Date.now() - startedAt) / 1000)}`;
    }, 500);

    try {
      const analyzed = await onAnalyze({
        manual,
        count,
        requirement: planFields.requirement.value.trim(),
        regions: manual ? regions.map(({ x, y, width, height }, index) => ({ x, y, width, height, id: index + 1 })) : [],
      }, image, analyzeController.signal);
      if (!dialog.open || analyzeController?.signal.aborted) return;
      stopAnalyzeTimer();
      analyzeController = null;
      layers = analyzed.map((layer, index) => ({
        ...layer,
        id: index + 1,
        checked: true,
        visible: true,
      }));
      selectedIndex = layers.length ? 0 : -1;
      propsExpanded = true;
      phase = 'result';
      syncPhase();
    } catch (failure) {
      stopAnalyzeTimer();
      const aborted = failure?.name === 'AbortError' || analyzeController?.signal.aborted;
      analyzeController = null;
      if (!dialog.open) return;
      phase = 'plan';
      syncPhase();
      if (!aborted) showError(failure?.message || '图片分析失败，请重试', 'plan');
    }
  });

  cancelBtn.addEventListener('click', () => {
    abortAnalysis();
    phase = 'plan';
    syncPhase();
  });

  resetBtn.addEventListener('click', () => {
    clearErrors();
    phase = 'plan';
    selectedIndex = -1;
    syncPhase();
  });

  // 执行拆分：创建/更新拆分图层节点并新建预览节点，随后关闭当前页面返回画布
  execForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (execBtn.disabled || phase !== 'result') return;
    const selected = layers.filter((layer) => layer.checked !== false);
    if (!selected.length) {
      showError('请至少勾选一个分层元素', 'result');
      return;
    }
    const generation = {
      platformId: execFields.imagePlatform.value,
      model: execFields.imageModel.value,
    };
    try {
      execBtn.disabled = true;
      onExecute({
        manual,
        count: manual ? 0 : (planFields.count.valueAsNumber || 0),
        requirement: planFields.requirement.value.trim(),
        layers: layers.map((layer, index) => ({ ...layer, id: index + 1, bounds: { ...layer.bounds } })),
        boundary: execFields.boundary.value,
        crop: execFields.boundary.value === 'crop',
        resolution: execFields.resolution.value,
        generation,
      }, image);
      dialog.close();
    } catch (failure) {
      showError(failure?.message || '无法执行拆分', 'result');
      execBtn.disabled = false;
    }
  });

  const syncMoveCursor = (event) => boxes.classList.toggle('is-ctrl-moving', event.ctrlKey === true);
  dialog.addEventListener('cancel', (event) => {
    if (selectedIndex >= 0 && boxesInteractive()) {
      event.preventDefault();
      selectedIndex = -1;
      if (phase === 'result') paintResultList();
      else paintManualList();
      paintBoxes();
    }
  });
  dialog.addEventListener('keydown', (event) => {
    syncMoveCursor(event);
    if (event.key === 'Escape' && getComputedStyle(cropTip).visibility === 'visible') {
      event.preventDefault();
      cropHelp.classList.add('is-dismissed');
    }
  });
  dialog.addEventListener('keyup', syncMoveCursor);
  boxes.addEventListener('pointerenter', syncMoveCursor);
  window.addEventListener('blur', syncMoveCursor);

  if (typeof HTMLElement.prototype.hidePopover === 'function') {
    dialog.querySelector('.layer-split-settings').addEventListener('scroll', () => {
      dialog.querySelector('.generation-param-menu:popover-open')?.hidePopover();
    });
  }
  zoom.addEventListener('click', () => preview.toggleZoom());
  dialog.querySelector('.layer-split-back').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    abortAnalysis();
    window.removeEventListener('blur', syncMoveCursor);
    preview.destroy();
    dialog.remove();
    onClose?.();
  }, { once: true });

  syncPhase();
  document.body.append(dialog);
  dialog.showModal();
  image.crossOrigin = 'anonymous';
  image.src = url;
  image.decode().then(() => {
    if (!dialog.open) return;
    imageReady = true;
    status.hidden = true;
    picture.hidden = false;
    preview.setImage(image);
    analyzeBtn.disabled = false;
    syncPhase();
  }).catch(() => {
    status.textContent = '原图载入失败，请返回画布后重试';
  });
}
