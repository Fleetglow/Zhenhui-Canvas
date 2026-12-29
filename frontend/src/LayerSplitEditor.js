import { MAX_SPLIT_LAYERS } from './constants.js';
import { resizeCropRect } from './crop-rect.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const MIN_REGION_SIZE = 2;
const DIRECTION_KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
import { generationParamOption } from './generation-param-menu.js';
import { mountInspirationImageView } from './inspiration-image-view.js';

function bindParameterMenu(select) {
  const field = select.parentElement;
  const trigger = field.querySelector('button');
  const menu = field.querySelector('[popover]');
  if (typeof menu.showPopover !== 'function') return () => {};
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

export function openLayerSplitEditor({ url, resolver, defaults, onStart, onClose, icon }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'layer-split-editor';
  dialog.setAttribute('aria-labelledby', 'layer-split-title');
  const parameter = (name, label, options = '') => `
    <div class="layer-split-parameter">
      <button class="generation-param-trigger" type="button" aria-label="${label}" popovertarget="layer-split-menu-${name}" hidden><span></span>${icon('arrow-down')}</button>
      <select name="${name}" aria-label="${label}">${options}</select>
      <div class="generation-param-menu generation-param-menu-model" id="layer-split-menu-${name}" popover="auto"></div>
    </div>`;
  dialog.innerHTML = `
    <section class="layer-split-preview" aria-label="原图预览">
      <div class="layer-split-viewport">
        <div class="layer-split-picture" hidden>
          <img alt="待拆分的原图" draggable="false">
          <div class="layer-split-boxes" role="group" aria-label="框选区域" aria-describedby="layer-split-draw-help" hidden></div>
        </div>
      </div>
      <p class="layer-split-preview-status" role="status">正在载入图片…</p>
      <button class="layer-split-back" type="button" aria-label="返回画布">${icon('arrow-left')}</button>
      <button class="iae-zoom layer-split-zoom" type="button" title="切换原始大小与适应窗口" disabled>100%</button>
    </section>
    <form class="layer-split-settings">
      <h1 id="layer-split-title">拆分图层</h1>
      <fieldset class="layer-split-mode" aria-label="拆分方式">
        <label><input type="radio" name="mode" value="auto" checked autofocus><span>自动分层</span></label>
        <label><input type="radio" name="mode" value="manual"><span>手动分层</span></label>
      </fieldset>
      <div class="layer-split-count">
        <label for="layer-split-count">图层数量（数量为 0 时由模型自动决定）</label>
        <div>
          <button type="button" data-step="-1" aria-label="减少图层">−</button>
          <input id="layer-split-count" name="count" type="number" min="0" max="${MAX_SPLIT_LAYERS}" step="1" value="0" required>
          <button type="button" data-step="1" aria-label="增加图层">+</button>
        </div>
      </div>
      <div class="layer-split-manual" hidden>
        <div class="layer-split-manual-header">
          <div class="layer-split-region-title">
            <span>框选区域</span>
            <button type="button" class="layer-split-add-region" aria-pressed="false" disabled>＋ 新增区域</button>
          </div>
          <div class="layer-split-crop-control">
            <span id="layer-split-crop-label">先裁剪后拆分</span>
            <div class="layer-split-crop-help">
              <button type="button" aria-label="输出比例说明" aria-describedby="layer-split-crop-tip">${icon('help-circle')}</button>
              <div id="layer-split-crop-tip" role="tooltip"><p>开启时先按框选区域裁剪图片，再按该区域的比例拆分。</p><p>关闭时使用整张原图，输出比例与原图一致。</p></div>
            </div>
            <button type="button" class="generation-param-toggle layer-split-crop" role="switch" aria-checked="false" aria-labelledby="layer-split-crop-label"><span></span></button>
          </div>
        </div>
        <ol class="layer-split-region-list" aria-label="已框选区域"></ol>
        <p class="layer-split-draw-help" id="layer-split-draw-help">拖动空白处或点「新增区域」画框。按住 Ctrl 可从框内直接拖动。选中后可拖边线或用方向键移动，拖角点或按住 Shift 加方向键缩放。</p>
      </div>
      <label>拆分要求（可选）
        <textarea name="requirement" rows="3" maxlength="2000" placeholder="描述你的拆分要求，如：把文字和背景各拆一层。留空则由模型自动分层。"></textarea>
      </label>
      <fieldset class="layer-split-models">
        <legend>视觉理解模型</legend>
        <div class="layer-split-model-row">${parameter('textPlatform', '视觉理解平台')}${parameter('textModel', '视觉理解模型')}</div>
      </fieldset>
      <fieldset class="layer-split-models">
        <legend>图像拆分模型</legend>
        <div class="layer-split-model-row">${parameter('imagePlatform', '图像拆分平台')}${parameter('imageModel', '图像拆分模型')}</div>
      </fieldset>
      <fieldset>
        <legend>输出分辨率</legend>
        ${parameter('resolution', '输出分辨率', '<option>1K</option><option selected>2K</option><option>4K</option>')}
      </fieldset>
      <p class="layer-split-error" role="alert" hidden></p>
      <button class="layer-split-start" type="submit" disabled>${icon('play')}开始拆分</button>
    </form>`;
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const viewport = dialog.querySelector('.layer-split-viewport');
  const picture = dialog.querySelector('.layer-split-picture');
  const image = picture.querySelector('img');
  const boxes = dialog.querySelector('.layer-split-boxes');
  const zoom = dialog.querySelector('.layer-split-zoom');
  const crop = form.querySelector('.layer-split-crop');
  const addButton = form.querySelector('.layer-split-add-region');
  const preview = mountInspirationImageView(viewport, zoom, {
    frame: picture,
    // 选中框时会重绘手柄，事件路径仍能识别从框选区起笔的拖动。
    canPan: (event) => !creating && !event.composedPath().includes(boxes),
  });
  const error = form.querySelector('.layer-split-error');
  const list = form.querySelector('.layer-split-region-list');
  const status = dialog.querySelector('.layer-split-preview-status');
  const start = form.querySelector('.layer-split-start');
  const regions = [];
  let manual = false;
  let creating = false;
  let selectedIndex = -1;
  let drag = null;
  let anchor = null;
  let cursor = null;
  let draft = null;

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function setModelChoices(kind) {
    const platform = fields[`${kind}Platform`];
    const model = fields[`${kind}Model`];
    const renderPlatform = bindParameterMenu(platform);
    const renderModel = bindParameterMenu(model);
    const choices = resolver.platformsForKind(kind);
    platform.replaceChildren(...choices.map((item) => new Option(item.name, item.id)));
    if (!choices.length) platform.add(new Option('无可用平台', ''));
    if (choices.some((item) => item.id === defaults[kind].platformId)) platform.value = defaults[kind].platformId;
    const changeModelOptions = (preferred) => {
      const models = resolver.platformModels(platform.value, kind);
      model.replaceChildren(...models.map((id) => new Option(resolver.modelDisplayName(platform.value, id), id)));
      if (!models.length) model.add(new Option('无可用模型', ''));
      if (models.includes(preferred)) model.value = preferred;
      model.disabled = !models.length;
      renderModel();
    };
    changeModelOptions(defaults[kind].model);
    platform.disabled = !choices.length;
    renderPlatform();
    platform.addEventListener('change', () => changeModelOptions());
  }
  setModelChoices('text');
  setModelChoices('image');
  bindParameterMenu(fields.resolution)();
  const cropHelp = form.querySelector('.layer-split-crop-help');
  const cropTip = cropHelp.querySelector('[role="tooltip"]');
  const resetCropTip = () => cropHelp.classList.remove('is-dismissed');
  cropHelp.addEventListener('pointerenter', resetCropTip);
  cropHelp.addEventListener('focusin', resetCropTip);
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || getComputedStyle(cropTip).visibility !== 'visible') return;
    event.preventDefault();
    cropHelp.classList.add('is-dismissed');
  });
  crop.addEventListener('click', () => {
    const enabled = crop.getAttribute('aria-checked') !== 'true';
    crop.setAttribute('aria-checked', String(enabled));
    crop.classList.toggle('is-on', enabled);
  });
  if (typeof HTMLElement.prototype.hidePopover === 'function') {
    form.addEventListener('scroll', () => form.querySelector('.generation-param-menu:popover-open')?.hidePopover());
  }
  zoom.addEventListener('click', () => preview.toggleZoom());
  dialog.querySelector('.layer-split-back').addEventListener('click', () => dialog.close());
  const syncMoveCursor = (event) => boxes.classList.toggle('is-ctrl-moving', event.ctrlKey === true);
  dialog.addEventListener('keydown', syncMoveCursor);
  dialog.addEventListener('keyup', syncMoveCursor);
  boxes.addEventListener('pointerenter', syncMoveCursor);
  window.addEventListener('blur', syncMoveCursor);
  dialog.addEventListener('close', () => {
    window.removeEventListener('blur', syncMoveCursor);
    preview.destroy();
    dialog.remove();
    onClose();
  }, { once: true });

  const getRect = (a, b) => ({
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
  });
  function setBoxPosition(element, { x, y, width, height }) {
    element.style.left = `${x / image.naturalWidth * 100}%`;
    element.style.top = `${y / image.naturalHeight * 100}%`;
    element.style.width = `${width / image.naturalWidth * 100}%`;
    element.style.height = `${height / image.naturalHeight * 100}%`;
  }

  function paintRegions() {
    boxes.replaceChildren();
    list.replaceChildren();
    boxes.classList.toggle('is-adding', creating);
    addButton.setAttribute('aria-pressed', String(creating));
    addButton.disabled = !image.naturalWidth || regions.length >= MAX_SPLIT_LAYERS;
    regions.forEach((rect, index) => {
      const id = index + 1;
      const selected = index === selectedIndex;
      const item = document.createElement('li');
      item.classList.toggle('is-selected', selected);
      item.innerHTML = `<button type="button" data-region="${index}" data-action="visibility" aria-label="显示区域 ${id} 的框线" aria-pressed="${rect.visible}" title="${rect.visible ? '隐藏框线' : '显示框线'}">${icon(rect.visible ? 'template-eye' : 'template-eye-off')}</button><button type="button" class="layer-split-region-select" data-region="${index}" data-action="select" aria-pressed="${selected}">区域 ${id}</button><button type="button" data-region="${index}" data-action="delete" aria-label="删除区域 ${id}" title="删除区域">${icon('template-delete')}</button>`;
      list.append(item);
      if (!rect.visible) return;
      const box = document.createElement('div');
      box.className = 'layer-split-box';
      box.classList.toggle('is-selected', selected);
      box.dataset.box = String(index);
      setBoxPosition(box, rect);
      box.innerHTML = `<span class="layer-split-box-number" data-edit="move">${id}</span><button class="layer-split-box-delete" type="button" data-region="${index}" data-action="delete" aria-label="删除区域 ${id}"${creating ? ' tabindex="-1"' : ''}>×</button>
        ${['n', 'e', 's', 'w'].map((edge) => `<span class="layer-split-box-edge layer-split-box-edge-${edge}" data-edit="move"></span>`).join('')}
        ${selected && !creating ? ['nw', 'ne', 'sw', 'se'].map((corner) => `<span class="layer-split-box-handle iae-crop-handle iae-crop-handle-${corner}" data-edit="${corner}"></span>`).join('') : ''}`;
      boxes.append(box);
    });
    draft = document.createElement('div');
    draft.className = 'layer-split-box layer-split-box-draft';
    draft.hidden = true;
    boxes.append(draft);
    showDraft();
  }

  function showDraft() {
    draft.hidden = !cursor || drag?.kind === 'edit';
    if (!draft.hidden) setBoxPosition(draft, getRect(drag?.start || anchor || cursor, cursor));
  }

  function point(event) {
    const bounds = boxes.getBoundingClientRect();
    return {
      x: Math.round(clamp((event.clientX - bounds.left) / bounds.width, 0, 1) * image.naturalWidth),
      y: Math.round(clamp((event.clientY - bounds.top) / bounds.height, 0, 1) * image.naturalHeight),
    };
  }

  function regionAt(event) {
    const box = event.target.closest('[data-box]');
    if (box) return Number(box.dataset.box);
    const { x, y } = point(event);
    return regions.findLastIndex((region) => region.visible && x >= region.x && x <= region.x + region.width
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
    if (regions.length >= MAX_SPLIT_LAYERS) {
      showError(`最多框选 ${MAX_SPLIT_LAYERS} 个区域`);
      return;
    }
    const rect = getRect(first, second);
    if (rect.width < MIN_REGION_SIZE || rect.height < MIN_REGION_SIZE) {
      showError('框选区域太小，请重新框选');
      return;
    }
    regions.push({ ...rect, visible: true });
    selectedIndex = regions.length - 1;
    creating = false;
    cursor = null;
    showError('');
    paintRegions();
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

  addButton.addEventListener('click', () => {
    clearGesture();
    creating = !creating;
    showError('');
    paintRegions();
    if (creating) boxes.focus({ preventScroll: true });
  });
  dialog.addEventListener('cancel', (event) => {
    if (!creating && !drag && !anchor) return;
    event.preventDefault();
    const wasCreating = creating;
    creating = false;
    clearGesture();
    paintRegions();
    if (wasCreating) addButton.focus({ preventScroll: true });
  });
  boxes.addEventListener('pointerdown', (event) => {
    if (!manual || drag || event.button !== 0 || !event.isPrimary) return;
    syncMoveCursor(event);
    if (!event.ctrlKey && !creating && event.target.closest('button')) return;
    const edit = creating ? null : event.target.closest('[data-edit]');
    const index = event.ctrlKey ? regionAt(event) : Number(edit?.closest('[data-box]')?.dataset.box ?? -1);
    if (event.ctrlKey && index < 0) return;
    if (index < 0 && regions.length >= MAX_SPLIT_LAYERS) {
      showError(`最多框选 ${MAX_SPLIT_LAYERS} 个区域`);
      return;
    }
    event.preventDefault();
    boxes.focus({ preventScroll: true });
    const origin = { x: event.clientX, y: event.clientY, id: event.pointerId };
    if (index >= 0) {
      cursor = anchor = null;
      creating = false;
      selectedIndex = index;
      const handle = event.ctrlKey ? 'move' : edit.dataset.edit;
      paintRegions();
      const box = boxes.querySelector(`[data-box="${selectedIndex}"]`);
      drag = { ...origin, kind: 'edit', handle, box, rect: { ...regions[selectedIndex] } };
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
      if (moved) Object.assign(regions[selectedIndex], editedRegion(gesture, event));
      setBoxPosition(gesture.box, regions[selectedIndex]);
      showError('');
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
  function nudgeSelectedRegion(event, movement) {
    const selected = regions[selectedIndex];
    Object.assign(selected, editRect(selected, event.shiftKey ? 'se' : 'move', movement[0], movement[1]));
    setBoxPosition(boxes.querySelector(`[data-box="${selectedIndex}"]`), selected);
  }

  list.addEventListener('keydown', (event) => {
    const movement = DIRECTION_KEYS[event.key];
    if (!movement || creating || !regions[selectedIndex]?.visible
      || !event.target.matches(`.layer-split-region-select[data-region="${selectedIndex}"]`)) return;
    event.preventDefault();
    nudgeSelectedRegion(event, movement);
  });
  boxes.addEventListener('keydown', (event) => {
    if (event.target !== boxes || !manual || !image.naturalWidth || drag) return;
    const movement = DIRECTION_KEYS[event.key];
    if (!movement && event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    const selected = regions[selectedIndex];
    if (!creating && !anchor && !cursor && selected?.visible) {
      if (movement) nudgeSelectedRegion(event, movement);
      return;
    }
    cursor ||= { x: 0, y: 0 };
    if (movement) {
      const step = event.shiftKey ? 1 : Math.max(1, Math.round(image.naturalWidth / 40));
      cursor = {
        x: Math.min(image.naturalWidth, Math.max(0, cursor.x + movement[0] * step)),
        y: Math.min(image.naturalHeight, Math.max(0, cursor.y + movement[1] * step)),
      };
      showDraft();
    } else pickCorner(cursor);
  });

  dialog.addEventListener('click', (event) => {
    const control = event.target.closest('[data-region]');
    if (!control || (event.ctrlKey && boxes.contains(control))) return;
    const index = Number(control.dataset.region);
    const region = regions[index];
    const action = control.dataset.action;
    if (!region) return;
    clearGesture();
    if (action === 'visibility') {
      region.visible = !region.visible;
      if (!region.visible && selectedIndex === index) selectedIndex = -1;
    } else if (action === 'select') {
      creating = false;
      selectedIndex = index;
      region.visible = true;
    } else {
      regions.splice(index, 1);
      if (selectedIndex === index) selectedIndex = -1;
      else if (selectedIndex > index) selectedIndex -= 1;
    }
    paintRegions();
    showError('');
    if (event.detail === 0) {
      const next = list.querySelector(`[data-region="${Math.min(index, regions.length - 1)}"][data-action="${control.dataset.action}"]`);
      (next || boxes).focus({ preventScroll: true });
    }
  });
  form.addEventListener('change', (event) => {
    if (event.target.name === 'mode') {
      manual = fields.mode.value === 'manual';
      boxes.hidden = !manual;
      boxes.tabIndex = manual ? 0 : -1;
      form.querySelector('.layer-split-manual').hidden = !manual;
      form.querySelector('.layer-split-count').hidden = manual;
      fields.count.disabled = manual;
      fields.requirement.placeholder = manual
        ? '描述你的拆分要求，如：区域 1 只保留文字，区域 2 只保留帽子。留空则由模型自动分层。'
        : '描述你的拆分要求，如：把文字和背景各拆一层。留空则由模型自动分层。';
      clearGesture();
      creating = false;
      paintRegions();
    }
    showError('');
  });
  form.querySelectorAll('[data-step]').forEach((button) => {
    button.addEventListener('click', () => {
      const step = Number(button.dataset.step);
      const count = fields.count.valueAsNumber || 0;
      const next = Math.min(MAX_SPLIT_LAYERS, Math.max(0, count + step));
      fields.count.value = next === 1 ? (step > 0 ? 2 : 0) : next;
      showError('');
    });
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (start.disabled) return;
    const count = manual ? 0 : fields.count.valueAsNumber;
    if (!manual && !(count === 0 || (Number.isInteger(count) && count >= 2 && count <= MAX_SPLIT_LAYERS))) {
      showError(`图层数量请输入 0 或 2–${MAX_SPLIT_LAYERS}`);
      fields.count.focus();
      return;
    }
    if (manual && !regions.length) {
      showError('请至少在原图上框选一个区域');
      boxes.focus();
      return;
    }
    const vision = { platformId: fields.textPlatform.value, model: fields.textModel.value };
    const generation = { platformId: fields.imagePlatform.value, model: fields.imageModel.value };
    try {
      start.disabled = true;
      onStart({
        manual, count, crop: manual && crop.getAttribute('aria-checked') === 'true', requirement: fields.requirement.value.trim(),
        resolution: fields.resolution.value, vision, generation,
        regions: manual ? regions.map(({ x, y, width, height }, index) => ({ x, y, width, height, id: index + 1 })) : [],
      }, image);
      dialog.close();
    } catch (failure) {
      showError(failure.message || '无法开始拆分');
      start.disabled = false;
    }
  });

  paintRegions();
  document.body.append(dialog);
  dialog.showModal();
  image.crossOrigin = 'anonymous';
  image.src = url;
  image.decode().then(() => {
    if (!dialog.open) return;
    status.hidden = true;
    picture.hidden = false;
    preview.setImage(image);
    start.disabled = false;
    paintRegions();
  }).catch(() => {
    status.textContent = '原图载入失败，请返回画布后重试';
  });
}
