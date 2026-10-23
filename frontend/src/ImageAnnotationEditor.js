const ICON_ROOT = '/annotation-icons';
const HISTORY_LIMIT = 201; // 初始状态 + 200 次撤销

const clone = (value) => globalThis.structuredClone?.(value) || JSON.parse(JSON.stringify(value));
const iconImage = (name) => `<img src="${ICON_ROOT}/${name}.svg" alt="" draggable="false">`;

function loadImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = source;
  });
}

export class ImageAnnotationEditor {
  constructor({ icon = () => '' } = {}) {
    this.icon = icon;
    this.root = this.createRoot();
    this.viewport = this.root.querySelector('.iae-viewport');
    this.stage = this.root.querySelector('.iae-stage');
    this.baseCanvas = this.root.querySelector('.iae-base-canvas');
    this.annotationCanvas = this.root.querySelector('.iae-annotation-canvas');
    this.previewCanvas = this.root.querySelector('.iae-preview-canvas');
    this.baseContext = this.baseCanvas.getContext('2d');
    this.annotationContext = this.annotationCanvas.getContext('2d');
    this.previewContext = this.previewCanvas.getContext('2d');
    this.status = this.root.querySelector('.iae-status');
    this.zoomButton = this.root.querySelector('[data-action="fit"]');
    this.applyButton = this.root.querySelector('[data-action="apply"]');
    this.toolbarScroll = this.root.querySelector('.iae-toolbar-scroll');
    this.toolbarScrollDrag = null;
    this.applyLabel = this.applyButton.querySelector('span:last-child');
    this.undoButton = this.root.querySelector('[data-action="undo"]');
    this.redoButton = this.root.querySelector('[data-action="redo"]');
    this.clearButton = this.root.querySelector('[data-action="clear"]');
    this.modeButton = this.root.querySelector('[data-action="toggle-mode-menu"]');
    this.sizeControl = this.root.querySelector('.iae-size-control');
    this.sizeRange = this.root.querySelector('[data-role="size-range"]');
    this.sizeValue = this.root.querySelector('.iae-size-value');
    this.brushCursor = this.root.querySelector('.iae-brush-cursor');
    this.cropFrame = this.root.querySelector('.iae-crop-frame');
    this.cropHandles = [...this.root.querySelectorAll('[data-crop-handle]')];
    this.cropDrag = null;
    this.colorInput = this.root.querySelector('[data-role="color"]');
    this.colorSwatch = this.root.querySelector('.iae-color-swatch');
    this.cropRect = null;
    this.cropPreset = 'free';
    this.tool = 'brush';
    this.mode = 'annotation';
    this.color = '#ff3b30';
    this.annotationSize = 16;
    this.localRedrawSize = 80;
    this.size = this.annotationSize;
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.operations = [];
    this.history = [[]];
    this.historyIndex = 0;
    this.spaceDown = false;
    // [R-22] 全局监听（window/document）的统一解绑开关。
    //
    // 这些监听的回调闭包持有 this，而 this 持有三张与原图同尺寸的 canvas（4000×3000
    // 约 144MB）。挂在 window/document 上的监听不会随 this.root.remove() 一起消失 ——
    // 每开关一次编辑器就多一组，画布内存永远不释放。元素上的监听随子树一起回收，
    // 无需处理；这里只管全局的。
    this.listeners = new AbortController();
    this.drawState = null;
    // [R-20] 预览层上一帧实际画过的区域（含线宽外扩）。renderPreview 只清这一块，
    // 而不是整张全分辨率画布 —— 后者是长笔画掉帧的主因。
    this.previewDirtyRect = null;
    this.panState = null;
    this.textInput = null;
    this.objectUrl = '';
    this.context = null;
    this.opened = false;
    this.saving = false;
    this.openSequence = 0;
    this.sizeNoticeTimer = null;
    this.bindEvents();
    this.updateControls();
  }

  createRoot() {
    const root = document.createElement('div');
    root.className = 'iae-root';
    root.tabIndex = -1;
    root.innerHTML = `
      <div class="iae-toolbar" role="toolbar" aria-label="标注工具">
        <div class="iae-toolbar-scroll">
        <button class="iae-mode" data-action="toggle-mode-menu" type="button" aria-label="切换编辑模式" aria-haspopup="menu" aria-expanded="false">
          <span class="iae-mode-icon">${this.icon('annotation')}</span><span>标注</span>${iconImage('chevron-down')}
        </button>
        <span class="iae-separator"></span>
        <div class="iae-tools">
          ${this.toolButton('brush', '自由画笔', this.icon('annotation'))}
          ${this.toolButton('rectangle', '矩形', iconImage('rectangle'))}
          ${this.toolButton('ellipse', '椭圆', iconImage('ellipse'))}
          ${this.toolButton('number', '数字标签', iconImage('number'))}
          ${this.toolButton('text', '文字', iconImage('text'))}
          <label class="iae-color" title="颜色">
            <span class="iae-color-swatch"></span>
            <input data-role="color" type="color" value="#ff3b30" aria-label="标注颜色">
          </label>
          <label class="iae-size-control" title="笔刷大小">
            <output class="iae-size-value">16px</output>
            <input data-role="size-range" type="range" min="1" max="300" value="16" aria-label="笔刷大小">
          </label>
          ${this.toolButton('eraser', '橡皮擦', iconImage('eraser'))}
          <button class="iae-icon-button" data-action="undo" type="button" title="撤销 (Ctrl+Z)" aria-label="撤销">${iconImage('undo')}</button>
          <button class="iae-icon-button" data-action="redo" type="button" title="恢复 (Ctrl+Y)" aria-label="恢复">${iconImage('redo')}</button>
          <button class="iae-clear" data-action="clear" type="button">${iconImage('clear')}<span>清空</span></button>
        </div>
        <div class="iae-crop-tools" aria-label="裁剪比例">
          ${['free', 'original', '1:1', '4:3', '3:4', '16:9', '9:16'].map((preset) => `<button class="iae-crop-preset${preset === 'free' ? ' is-active' : ''}" data-crop-preset="${preset}" type="button">${preset === 'original' ? '原图' : preset === 'free' ? '自由' : preset}</button>`).join('')}
        </div>
        <span class="iae-separator"></span>
          <button class="iae-apply" data-action="apply" type="button">${iconImage('check')}<span>应用标注</span></button>
        </div>
      </div>
      <div class="iae-mode-menu" role="menu" aria-label="编辑模式">
        <button class="iae-mode-menu-item" data-mode="annotation" type="button" role="menuitem" aria-current="true"><span class="iae-mode-menu-inline-icon">${this.icon('annotation')}</span><span>标注</span></button>
        <button class="iae-mode-menu-item" data-mode="local-redraw" type="button" role="menuitem"><span class="iae-mode-menu-icon" style="--iae-mode-icon: url('/edit-menu-icons/local-redraw.svg')"></span><span>局部重绘</span></button>
        <button class="iae-mode-menu-item" data-mode="crop" type="button" role="menuitem"><span class="iae-mode-menu-icon" style="--iae-mode-icon: url('/edit-menu-icons/crop.svg')"></span><span>裁剪</span></button>
        <button class="iae-mode-menu-item" data-mode="expand" type="button" role="menuitem"><span class="iae-mode-menu-icon" style="--iae-mode-icon: url('/edit-menu-icons/expand.svg')"></span><span>扩图</span></button>
      </div>
      <button class="iae-close" data-action="close" type="button" title="关闭 (Esc)" aria-label="关闭">${this.icon('template-cancel')}</button>
      <div class="iae-viewport">
        <div class="iae-stage">
          <canvas class="iae-base-canvas"></canvas>
          <canvas class="iae-annotation-canvas"></canvas>
          <canvas class="iae-preview-canvas"></canvas>
        </div>
      </div>
      <div class="iae-brush-cursor" aria-hidden="true"></div>
      <div class="iae-crop-frame" aria-label="裁剪框">
        ${['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((handle) => `<button class="iae-crop-handle iae-crop-handle-${handle}" data-crop-handle="${handle}" type="button" aria-label="调整裁剪框"></button>`).join('')}
      </div>
      <div class="iae-status" role="status"></div>
      <button class="iae-zoom" data-action="fit" type="button" title="自适应显示">100%</button>
    `;
    const sizeValue = root.querySelector('.iae-size-value');
    root.appendChild(sizeValue);
    return root;
  }

  toolButton(tool, title, icon) {
    return `<button class="iae-tool-button${tool === 'brush' ? ' is-active' : ''}" data-tool="${tool}" type="button" title="${title}" aria-label="${title}"><span class="iae-tool-icon">${icon}</span></button>`;
  }

  bindEvents() {
    this.root.addEventListener('pointerdown', (event) => event.stopPropagation());
    this.root.addEventListener('pointerdown', (event) => {
      if (event.target === this.previewCanvas || event.target.closest('.iae-toolbar, .iae-mode-menu, .iae-close, .iae-zoom')) return;
      this.handlePanPointerDown(event);
    }, true);
    this.root.addEventListener('pointermove', (event) => {
      if (this.panState?.pointerId === event.pointerId && event.target !== this.previewCanvas) this.handlePointerMove(event);
    }, true);
    this.root.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!event.target.closest('.iae-mode, .iae-mode-menu')) this.closeModeMenu();
    });
    this.toolbarScroll.addEventListener('scroll', () => this.updateToolbarScrollControls(), { passive: true });
    this.toolbarScroll.addEventListener('wheel', (event) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      this.toolbarScroll.scrollLeft += delta;
    }, { passive: false });
    this.toolbarScroll.addEventListener('pointerdown', (event) => this.startToolbarScrollDrag(event));
    this.toolbarScroll.addEventListener('pointermove', (event) => this.updateToolbarScrollDrag(event));
    this.toolbarScroll.addEventListener('pointerup', (event) => this.endToolbarScrollDrag(event));
    this.toolbarScroll.addEventListener('pointercancel', (event) => this.endToolbarScrollDrag(event));
    this.root.querySelectorAll('[data-tool]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        this.setTool(button.dataset.tool);
      });
    });
    this.root.querySelectorAll('[data-action]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        this.handleAction(button.dataset.action);
      });
    });
    this.root.querySelectorAll('[data-mode]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        void this.selectMode(button.dataset.mode);
      });
    });
    this.root.querySelectorAll('[data-crop-preset]').forEach((button) => {
      button.addEventListener('click', () => this.setCropPreset(button.dataset.cropPreset));
    });
    this.cropFrame.addEventListener('pointerdown', (event) => this.startCropDrag(event));
    this.cropFrame.addEventListener('wheel', (event) => this.handleWheel(event), { passive: false });
    this.colorInput.addEventListener('input', () => {
      this.color = this.colorInput.value;
      this.colorSwatch.style.background = this.color;
    });
    this.sizeRange.addEventListener('pointerdown', () => {
      this.sizeControl.classList.add('is-adjusting');
      this.root.classList.add('is-size-adjusting');
    });
    this.sizeRange.addEventListener('pointerup', () => {
      this.sizeControl.classList.remove('is-adjusting');
      this.root.classList.remove('is-size-adjusting');
    });
    this.sizeRange.addEventListener('pointercancel', () => {
      this.sizeControl.classList.remove('is-adjusting');
      this.root.classList.remove('is-size-adjusting');
    });
    this.sizeRange.addEventListener('blur', () => {
      this.sizeControl.classList.remove('is-adjusting');
      this.root.classList.remove('is-size-adjusting');
    });
    this.sizeRange.addEventListener('input', () => this.updateSizeControl());
    this.viewport.addEventListener('wheel', (event) => this.handleWheel(event), { passive: false });
    this.previewCanvas.addEventListener('pointerdown', (event) => this.handlePointerDown(event));
    this.previewCanvas.addEventListener('pointerenter', (event) => {
      this.root.classList.add('is-canvas-hovered');
      this.updateBrushCursor(event);
    });
    this.previewCanvas.addEventListener('pointermove', (event) => {
      this.updateBrushCursor(event);
      this.handlePointerMove(event);
    });
    this.previewCanvas.addEventListener('pointerleave', () => this.root.classList.remove('is-canvas-hovered'));
    this.previewCanvas.addEventListener('pointerup', (event) => this.handlePointerUp(event));
    this.previewCanvas.addEventListener('pointercancel', (event) => this.handlePointerUp(event));
    this.cropFrame.addEventListener('pointermove', (event) => this.updateCropDrag(event));
    this.cropFrame.addEventListener('pointerup', (event) => this.endCropDrag(event));
    this.cropFrame.addEventListener('pointercancel', (event) => this.endCropDrag(event));
  }

  // [R-22] 全局监听单独成组。
  //
  // 与元素上的监听不同，window/document 上的监听不会随 this.root.remove() 一起消失，
  // 而回调闭包持有 this —— 进而持有三张与原图同尺寸的 canvas。所以这一组必须显式解绑。
  // 用 AbortController 一次性 abort 即可，且 abort 不可逆，故每次 open 都要换一个新的
  // controller 重新挂上（close 里只 abort，不重挂）。
  bindGlobalEvents() {
    window.addEventListener('resize', () => this.updateToolbarScrollControls(), { signal: this.listeners.signal });
    window.addEventListener('pointerup', (event) => this.handlePointerUp(event), { capture: true, signal: this.listeners.signal });
    window.addEventListener('pointercancel', (event) => this.handlePointerUp(event), { capture: true, signal: this.listeners.signal });
    document.addEventListener('keydown', (event) => this.handleKeyDown(event), { capture: true, signal: this.listeners.signal });
    document.addEventListener('keyup', (event) => {
      if (!this.opened || event.code !== 'Space') return;
      event.preventDefault();
      event.stopPropagation();
      this.spaceDown = false;
      this.root.classList.remove('is-space-panning');
    }, { capture: true, signal: this.listeners.signal });
    window.addEventListener('blur', () => {
      this.spaceDown = false;
      this.panState = null;
      this.cropDrag = null;
      this.root.classList.remove('is-space-panning', 'is-panning');
    }, { signal: this.listeners.signal });
  }

  async open(context) {
    if (!context?.url) return false;
    if (this.opened) this.close();
    // [R-22] close() 在 saving 期间会早退（不 abort），此时上面这行等于没生效；
    // 这里无条件兜底 abort，否则旧的全局监听会被新 controller 顶掉而永久泄漏。
    this.listeners?.abort();
    const sequence = ++this.openSequence;
    this.context = context;
    this.opened = true;
    this.listeners = new AbortController();
    this.bindGlobalEvents();
    this.setMode(context.mode || 'annotation', false);
    this.saving = false;
    this.operations = [];
    this.history = [[]];
    this.historyIndex = 0;
    this.cropRect = null;
    this.tool = 'brush';
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.setStatus('正在载入图片…', 'loading');
    this.root.classList.remove('is-saving');
    this.root.classList.add('is-loading');
    this.closeModeMenu();
    this.updateSizeControl();
    this.applyButton.disabled = false;
    document.body.appendChild(this.root);
    requestAnimationFrame(() => {
      this.updateSizeControl();
      this.updateToolbarScrollControls();
    });
    this.setTool('brush');
    this.updateControls();
    this.root.focus();

    let loadingObjectUrl = '';
    try {
      const response = await fetch(context.url);
      if (!response.ok) throw new Error(`图片载入失败（HTTP ${response.status}）`);
      if (!this.opened || sequence !== this.openSequence) return false;
      const blob = await response.blob();
      if (!this.opened || sequence !== this.openSequence) return false;
      loadingObjectUrl = URL.createObjectURL(blob);
      const image = await loadImage(loadingObjectUrl);
      if (!this.opened || sequence !== this.openSequence) {
        URL.revokeObjectURL(loadingObjectUrl);
        return false;
      }
      this.objectUrl = loadingObjectUrl;
      loadingObjectUrl = '';
      this.setCanvasSize(image.naturalWidth, image.naturalHeight);
      this.baseContext.clearRect(0, 0, image.naturalWidth, image.naturalHeight);
      this.baseContext.drawImage(image, 0, 0);
      this.renderAnnotations();
      this.root.classList.remove('is-loading');
      this.setStatus('');
      this.initCropRect();
      requestAnimationFrame(() => this.fitToViewport());
      return true;
    } catch (error) {
      if (loadingObjectUrl) URL.revokeObjectURL(loadingObjectUrl);
      if (!this.opened || sequence !== this.openSequence) return false;
      this.root.classList.remove('is-loading');
      this.setStatus(error?.message || '图片载入失败', 'error');
      return false;
    }
  }

  close() {
    if (!this.opened || this.saving) return;
    const context = this.context;
    this.cancelTextInput();
    this.closeModeMenu();
    this.opened = false;
    this.openSequence += 1;
    this.context = null;
    this.drawState = null;
    this.panState = null;
    this.spaceDown = false;
    clearTimeout(this.sizeNoticeTimer);
    this.sizeNoticeTimer = null;
    this.sizeControl.classList.remove('is-adjusting');
    this.root.classList.remove('is-canvas-hovered');
    this.root.remove();
    // [R-22] 一次性解绑全部 window/document 监听，释放其对 this（以及三张大 canvas）的持有。
    // abort 不可逆，controller 也就作废了，置 null 避免后续误用（open 用 `?.` 兜底）。
    this.listeners.abort();
    this.listeners = null;
    // [R-23] 置 0 让浏览器立刻回收 mask canvas 的 backing store（同尺寸约 48MB），
    // 下次 open 时 maskCanvasFor 会按新尺寸重建。
    if (this.maskCanvas) {
      this.maskCanvas.width = 0;
      this.maskCanvas.height = 0;
      this.maskCanvas = null;
    }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = '';
    context?.onClose?.();
  }

  setCanvasSize(width, height) {
    [this.baseCanvas, this.annotationCanvas, this.previewCanvas].forEach((canvas) => {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    });
    this.stage.style.width = `${width}px`;
    this.stage.style.height = `${height}px`;
    // 画布尺寸变化会清空内容，脏区记录随之作废（否则会拿旧坐标去清新画布）
    this.previewDirtyRect = null;
  }

  handleAction(action) {
    if (action === 'toggle-mode-menu') this.toggleModeMenu();
    if (action === 'close') this.close();
    if (action === 'fit') this.fitToViewport();
    if (action === 'undo') this.undo();
    if (action === 'redo') this.redo();
    if (action === 'clear') this.clear();
    if (action === 'apply') void this.apply();
  }

  handleKeyDown(event) {
    if (!this.opened) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (this.root.classList.contains('is-mode-menu-open')) this.closeModeMenu();
      else this.close();
      return;
    }
    const smaller = event.code === 'BracketLeft' || event.key === '[' || event.key === '【';
    const larger = event.code === 'BracketRight' || event.key === ']' || event.key === '】';
    if (!this.textInput && !event.ctrlKey && !event.metaKey && !event.altKey && (smaller || larger)) {
      event.preventDefault();
      event.stopPropagation();
      const min = Number(this.sizeRange.min);
      const max = Number(this.sizeRange.max);
      this.sizeRange.value = String(Math.max(min, Math.min(max, this.size + (larger ? 1 : -1))));
      this.updateSizeControl();
      this.showSizeNotice();
      return;
    }
    if (event.code === 'Space' && !this.textInput && !event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      this.spaceDown = true;
      this.root.classList.add('is-space-panning');
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === 'z') {
      event.preventDefault();
      event.stopPropagation();
      event.shiftKey ? this.redo() : this.undo();
    }
    if (event.key.toLowerCase() === 'y') {
      event.preventDefault();
      event.stopPropagation();
      this.redo();
    }
  }

  startToolbarScrollDrag(event) {
    if (event.button !== 0 || event.target.closest('button, input, label')) return;
    this.toolbarScrollDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: this.toolbarScroll.scrollLeft,
      moved: false,
    };
    this.toolbarScroll.setPointerCapture?.(event.pointerId);
  }

  updateToolbarScrollDrag(event) {
    const drag = this.toolbarScrollDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = event.clientX - drag.startX;
    if (Math.abs(delta) > 8) drag.moved = true;
    if (!drag.moved) return;
    event.preventDefault();
    this.toolbarScroll.scrollLeft = drag.startScrollLeft - delta;
  }

  endToolbarScrollDrag(event) {
    if (!this.toolbarScrollDrag || this.toolbarScrollDrag.pointerId !== event.pointerId) return;
    this.toolbarScroll.releasePointerCapture?.(event.pointerId);
    this.toolbarScrollDrag = null;
  }

  updateToolbarScrollControls() {
    if (!this.toolbarScroll) return;
    const maxScroll = Math.max(0, this.toolbarScroll.scrollWidth - this.toolbarScroll.clientWidth);
    const hasOverflow = maxScroll > 1;
    this.root.classList.toggle('has-toolbar-overflow', hasOverflow);
    this.root.classList.toggle('has-toolbar-scroll-left', hasOverflow && this.toolbarScroll.scrollLeft > 1);
    this.root.classList.toggle('has-toolbar-scroll-right', hasOverflow && this.toolbarScroll.scrollLeft < maxScroll - 1);
  }

  toggleModeMenu() {
    const isOpen = this.root.classList.toggle('is-mode-menu-open');
    this.modeButton.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) {
      const rect = this.modeButton.getBoundingClientRect();
      const menu = this.root.querySelector('.iae-mode-menu');
      menu.style.left = `${rect.left}px`;
      menu.style.top = `${rect.bottom + 8}px`;
    }
  }

  closeModeMenu() {
    this.root.classList.remove('is-mode-menu-open');
    this.modeButton.setAttribute('aria-expanded', 'false');
  }

  async selectMode(mode) {
    this.closeModeMenu();
    if (mode === 'annotation') {
      this.setMode('annotation');
      return;
    }
    const label = { 'local-redraw': '局部重绘', crop: '裁剪', expand: '扩图' }[mode] || '该编辑模式';
    try {
      const switched = await this.context?.onModeChange?.(mode);
      if (switched === false && this.opened) this.setStatus(`${label}功能待实现`, 'info');
      else if (switched !== false && this.opened) this.setMode(mode);
    } catch (error) {
      if (this.opened) this.setStatus(error?.message || `${label}切换失败`, 'error');
    }
  }

  updateSizeControl() {
    this.size = Number(this.sizeRange.value);
    if (this.mode === 'local-redraw') this.localRedrawSize = this.size;
    else this.annotationSize = this.size;
    const min = Number(this.sizeRange.min);
    const max = Number(this.sizeRange.max);
    const progress = (this.size - min) / (max - min);
    this.sizeValue.textContent = `${this.size}px`;
    this.sizeValue.style.left = `${7 + progress * 106}px`;
    if (this.sizeControl?.isConnected) {
      const rect = this.sizeControl.getBoundingClientRect();
      this.sizeValue.style.left = `${rect.left + 7 + progress * 106}px`;
      this.sizeValue.style.top = `${rect.bottom + 8}px`;
    }
    this.updateBrushCursorSize();
  }

  showSizeNotice() {
    clearTimeout(this.sizeNoticeTimer);
    this.sizeControl.classList.add('is-adjusting');
    this.root.classList.add('is-size-adjusting');
    this.sizeNoticeTimer = setTimeout(() => {
      this.sizeControl.classList.remove('is-adjusting');
      this.root.classList.remove('is-size-adjusting');
    }, 700);
  }

  updateBrushCursor(event) {
    this.brushCursor.style.left = `${event.clientX}px`;
    this.brushCursor.style.top = `${event.clientY}px`;
    this.updateBrushCursorSize();
  }

  updateBrushCursorSize() {
    const diameter = `${this.size * this.zoom}px`;
    this.brushCursor.style.width = diameter;
    this.brushCursor.style.height = diameter;
  }

  setMode(mode, reset = true) {
    const previousMode = this.mode;
    this.mode = ['annotation', 'local-redraw', 'crop', 'expand'].includes(mode) ? mode : 'annotation';
    const localRedraw = this.mode === 'local-redraw';
    const crop = this.mode === 'crop' || this.mode === 'expand';
    const expand = this.mode === 'expand';
    this.root.classList.toggle('is-local-redraw', localRedraw);
    this.root.classList.toggle('is-crop', this.mode === 'crop');
    this.root.classList.toggle('is-expand', expand);
    this.modeButton.querySelector('.iae-mode-icon').classList.toggle('is-local-redraw', localRedraw);
    this.modeButton.querySelector('.iae-mode-icon').classList.toggle('is-crop', this.mode === 'crop');
    this.modeButton.querySelector('.iae-mode-icon').classList.toggle('is-expand', expand);
    this.modeButton.querySelector('span:nth-child(2)').textContent = expand ? '扩图' : crop ? '裁剪' : localRedraw ? '局部重绘' : '标注';
    const originalPreset = this.root.querySelector('[data-crop-preset="original"]');
    if (originalPreset) originalPreset.textContent = expand ? '原比例' : '原图';
    this.sizeRange.value = String(localRedraw ? this.localRedrawSize : this.annotationSize);
    this.updateSizeControl();
    this.applyLabel.textContent = crop || expand ? '应用' : localRedraw ? '生成遮罩' : '应用标注';
    this.root.querySelectorAll('[data-mode]').forEach((button) => {
      button.toggleAttribute('aria-current', button.dataset.mode === this.mode);
    });
    if (reset) {
      this.commitTextInput();
      this.operations = [];
      this.history = [[]];
      this.historyIndex = 0;
      this.renderAnnotations();
    }
    if (previousMode !== this.mode && ['crop', 'expand'].includes(this.mode)) this.cropRect = null;
    if (['crop', 'expand'].includes(this.mode)) this.initCropRect();
    this.setTool('brush');
    this.updateCropOverlay();
    this.updateControls();
    requestAnimationFrame(() => this.updateToolbarScrollControls());
  }

  setTool(tool) {
    this.commitTextInput();
    this.tool = tool;
    this.root.querySelectorAll('[data-tool]').forEach((button) => button.classList.toggle('is-active', button.dataset.tool === tool));
    this.root.dataset.tool = tool;
    this.root.classList.toggle('is-local-redraw-empty', this.mode === 'local-redraw' && !this.operations.length);
  }

  imagePoint(event) {
    const rect = this.previewCanvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(this.previewCanvas.width, (event.clientX - rect.left) / this.zoom)),
      y: Math.max(0, Math.min(this.previewCanvas.height, (event.clientY - rect.top) / this.zoom)),
    };
  }

  initCropRect() {
    if (!this.baseCanvas.width || this.cropRect) return;
    const expand = this.mode === 'expand';
    this.cropRect = expand ? {
      x: -this.baseCanvas.width * .25,
      y: -this.baseCanvas.height * .25,
      width: this.baseCanvas.width * 1.5,
      height: this.baseCanvas.height * 1.5,
    } : {
      x: this.baseCanvas.width * .1,
      y: this.baseCanvas.height * .1,
      width: this.baseCanvas.width * .8,
      height: this.baseCanvas.height * .8,
    };
    this.updateCropOverlay();
  }

  clampCropRect(rect) {
    const expand = this.mode === 'expand';
    if (expand) {
      const width = Math.max(this.baseCanvas.width + 1, rect.width);
      const height = Math.max(this.baseCanvas.height + 1, rect.height);
      return {
        x: Math.min(0, Math.max(this.baseCanvas.width - width, rect.x)),
        y: Math.min(0, Math.max(this.baseCanvas.height - height, rect.y)),
        width,
        height,
      };
    }
    const width = Math.max(20, Math.min(this.baseCanvas.width, rect.width));
    const height = Math.max(20, Math.min(this.baseCanvas.height, rect.height));
    return {
      x: Math.max(0, Math.min(this.baseCanvas.width - width, rect.x)),
      y: Math.max(0, Math.min(this.baseCanvas.height - height, rect.y)),
      width,
      height,
    };
  }

  setCropPreset(preset) {
    if (!['crop', 'expand'].includes(this.mode) || !this.cropRect) return;
    this.cropPreset = preset;
    this.root.querySelectorAll('[data-crop-preset]').forEach((button) => button.classList.toggle('is-active', button.dataset.cropPreset === preset));
    if (preset === 'free') return;
    const ratio = preset === 'original'
      ? this.baseCanvas.width / this.baseCanvas.height
      : ({ '1:1': 1, '4:3': 4 / 3, '3:4': 3 / 4, '16:9': 16 / 9, '9:16': 9 / 16 }[preset]);
    if (!ratio) return;
    const centerX = this.cropRect.x + this.cropRect.width / 2;
    const centerY = this.cropRect.y + this.cropRect.height / 2;
    let width = Math.sqrt(this.cropRect.width * this.cropRect.height * ratio);
    let height = width / ratio;
    const scale = this.mode === 'expand'
      ? Math.max(1, (this.baseCanvas.width + 1) / width, (this.baseCanvas.height + 1) / height)
      : Math.min(1, this.baseCanvas.width / width, this.baseCanvas.height / height);
    width *= scale;
    height *= scale;
    this.cropRect = this.clampCropRect({ x: centerX - width / 2, y: centerY - height / 2, width, height });
    this.updateCropOverlay();
  }

  updateCropOverlay() {
    if (!this.cropFrame) return;
    const visible = ['crop', 'expand'].includes(this.mode) && this.cropRect && !this.root.classList.contains('is-loading');
    this.cropFrame.classList.toggle('is-visible', Boolean(visible));
    if (!visible) return;
    const viewport = this.viewport.getBoundingClientRect();
    this.cropFrame.style.left = `${viewport.left + this.pan.x + this.cropRect.x * this.zoom}px`;
    this.cropFrame.style.top = `${viewport.top + this.pan.y + this.cropRect.y * this.zoom}px`;
    this.cropFrame.style.width = `${this.cropRect.width * this.zoom}px`;
    this.cropFrame.style.height = `${this.cropRect.height * this.zoom}px`;
    if (this.mode === 'expand') {
      this.cropFrame.style.backgroundImage = `url("${this.objectUrl}")`;
      this.cropFrame.style.backgroundSize = `${this.baseCanvas.width * this.zoom}px ${this.baseCanvas.height * this.zoom}px`;
      this.cropFrame.style.backgroundPosition = `${-this.cropRect.x * this.zoom}px ${-this.cropRect.y * this.zoom}px`;
    } else {
      this.cropFrame.style.backgroundImage = '';
    }
  }

  startCropDrag(event) {
    if (!['crop', 'expand'].includes(this.mode) || this.saving || event.button !== 0 || this.spaceDown) return;
    event.preventDefault();
    const handle = event.target.closest('[data-crop-handle]')?.dataset.cropHandle || 'move';
    this.cropDrag = {
      pointerId: event.pointerId,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      startRect: { ...this.cropRect },
    };
    this.cropFrame.setPointerCapture?.(event.pointerId);
  }

  resizeCropRect(start, handle, dx, dy, shift, alt) {
    if (handle === 'move') return this.clampCropRect({ ...start, x: start.x + dx, y: start.y + dy });
    let left = start.x;
    let right = start.x + start.width;
    let top = start.y;
    let bottom = start.y + start.height;
    if (handle.includes('w')) { left += dx; if (alt) right -= dx; }
    if (handle.includes('e')) { right += dx; if (alt) left -= dx; }
    if (handle.includes('n')) { top += dy; if (alt) bottom -= dy; }
    if (handle.includes('s')) { bottom += dy; if (alt) top -= dy; }
    if (shift) {
      const ratio = start.width / start.height;
      const corner = handle.length === 2;
      let width = Math.max(20, Math.abs(right - left));
      let height = Math.max(20, Math.abs(bottom - top));
      if (corner) {
        if (width / height > ratio) height = width / ratio;
        else width = height * ratio;
      } else if (handle === 'e' || handle === 'w') height = width / ratio;
      else width = height * ratio;
      if (handle.includes('w')) left = right - width; else right = left + width;
      if (handle.includes('n')) top = bottom - height; else bottom = top + height;
    }
    if (alt) {
      const centerX = start.x + start.width / 2;
      const centerY = start.y + start.height / 2;
      const width = Math.abs(right - left);
      const height = Math.abs(bottom - top);
      left = centerX - width / 2;
      right = centerX + width / 2;
      top = centerY - height / 2;
      bottom = centerY + height / 2;
    }
    return this.clampCropRect({ x: Math.min(left, right), y: Math.min(top, bottom), width: Math.abs(right - left), height: Math.abs(bottom - top) });
  }

  updateCropDrag(event) {
    const drag = this.cropDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const dx = (event.clientX - drag.startX) / this.zoom;
    const dy = (event.clientY - drag.startY) / this.zoom;
    this.cropRect = this.resizeCropRect(drag.startRect, drag.handle, dx, dy, event.shiftKey, event.altKey);
    this.updateCropOverlay();
  }

  endCropDrag(event) {
    if (!this.cropDrag || this.cropDrag.pointerId !== event.pointerId) return;
    this.cropFrame.releasePointerCapture?.(event.pointerId);
    this.cropDrag = null;
  }
  handlePanPointerDown(event) {
    if (this.saving || this.root.classList.contains('is-loading')) return;
    if (event.button !== 1 && !(event.button === 0 && this.spaceDown)) return;
    event.preventDefault();
    event.stopPropagation();
    this.panState = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: this.pan.x, panY: this.pan.y };
    this.root.setPointerCapture?.(event.pointerId);
    this.root.classList.add('is-panning');
  }

  handlePointerDown(event) {
    if (this.saving || this.root.classList.contains('is-loading')) return;
    if (event.button === 1 || (event.button === 0 && this.spaceDown)) {
      event.preventDefault();
      this.panState = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: this.pan.x, panY: this.pan.y };
      this.previewCanvas.setPointerCapture(event.pointerId);
      this.root.classList.add('is-panning');
      return;
    }
    if (this.mode === 'crop' || this.mode === 'expand') return;
    if (event.button !== 0) return;
    event.preventDefault();
    const point = this.imagePoint(event);
    if (this.tool === 'number') {
      this.addOperation({ type: 'number', ...point, number: this.nextNumber(), color: this.color, size: this.size });
      return;
    }
    if (this.tool === 'text') {
      this.showTextInput(point, event.clientX, event.clientY);
      return;
    }
    this.commitTextInput();
    this.drawState = {
      pointerId: event.pointerId,
      type: this.tool,
      start: point,
      end: point,
      points: [point],
      color: this.mode === 'local-redraw' ? '#ff3b30' : this.color,
      size: this.size,
    };
    this.previewCanvas.setPointerCapture(event.pointerId);
    this.renderPreview();
  }

  handlePointerMove(event) {
    if (this.panState?.pointerId === event.pointerId) {
      this.pan.x = this.panState.panX + event.clientX - this.panState.x;
      this.pan.y = this.panState.panY + event.clientY - this.panState.y;
      this.applyTransform();
      return;
    }
    if (this.drawState?.pointerId !== event.pointerId) return;
    const point = this.imagePoint(event);
    this.drawState.end = point;
    if (this.drawState.type === 'brush' || this.drawState.type === 'eraser') this.drawState.points.push(point);
    this.renderPreview();
  }

  handlePointerUp(event) {
    if (this.panState?.pointerId === event.pointerId) {
      this.panState = null;
      this.root.classList.remove('is-panning');
      return;
    }
    if (this.drawState?.pointerId !== event.pointerId) return;
    const state = this.drawState;
    this.drawState = null;
    this.previewContext.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
    // 画布已整体清空，脏区记录随之作废
    this.previewDirtyRect = null;
    if (state.type === 'brush' || state.type === 'eraser') {
      if (state.points.length) this.addOperation({ type: state.type, points: state.points, color: state.color, size: state.size });
      return;
    }
    if (Math.hypot(state.end.x - state.start.x, state.end.y - state.start.y) >= 2) {
      this.addOperation({ type: state.type, start: state.start, end: state.end, color: state.color, size: state.size });
    }
  }

  handleWheel(event) {
    event.preventDefault();
    const rect = this.viewport.getBoundingClientRect();
    const cursor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const point = { x: (cursor.x - this.pan.x) / this.zoom, y: (cursor.y - this.pan.y) / this.zoom };
    const next = Math.max(0.05, Math.min(8, this.zoom * Math.exp(-event.deltaY * 0.0015)));
    this.zoom = next;
    this.pan.x = cursor.x - point.x * next;
    this.pan.y = cursor.y - point.y * next;
    this.applyTransform();
  }

  fitToViewport() {
    if (!this.previewCanvas.width || !this.viewport.clientWidth) return;
    const frame = this.mode === 'expand' && this.cropRect ? this.cropRect : { x: 0, y: 0, width: this.previewCanvas.width, height: this.previewCanvas.height };
    const padding = 72;
    this.zoom = Math.min(1, (this.viewport.clientWidth - padding * 2) / frame.width, (this.viewport.clientHeight - padding * 2) / frame.height);
    this.zoom = Math.max(0.05, this.zoom);
    this.pan.x = (this.viewport.clientWidth - frame.width * this.zoom) / 2 - frame.x * this.zoom;
    this.pan.y = (this.viewport.clientHeight - frame.height * this.zoom) / 2 - frame.y * this.zoom;
    this.applyTransform();
  }

  applyTransform() {
    this.stage.style.transform = `translate3d(${this.pan.x}px, ${this.pan.y}px, 0) scale(${this.zoom})`;
    this.zoomButton.textContent = `${Math.round(this.zoom * 100)}%`;
    this.updateBrushCursorSize();
    this.updateCropOverlay();
  }

  /** [R-20] 当前笔画的包围盒（外扩线宽），用于把清屏范围从整图收敛到笔画区域。 */
  //
  // 必须对 start/end/points **取并集**：handlePointerDown 给所有工具都写 `points: [point]`，
  // 只有 brush/eraser 会在 pointermove 里继续 push。若优先只看 points，矩形/椭圆拖动时
  // 脏区就只剩"起点 ± pad"，上一帧轮廓清不掉 —— 拖影。
  strokeBounds(operation) {
    const pad = (Number(operation.size) || 0) / 2 + 2;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const add = (point) => {
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    };
    add(operation.start);
    add(operation.end);
    (operation.points || []).forEach(add);
    if (minX === Infinity) return null;
    return { x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 };
  }

  renderPreview() {
    // [R-20] 只清上一帧画过的区域。原实现每次 pointermove 都 clearRect 整张画布
    // （4000×3000 即 1200 万像素/帧），而预览层上只有当前这一笔，包围盒通常远小于整图。
    // 算不出包围盒时退化为整屏清 —— 宁可多清一次，也不能留下残影。
    const dirty = this.previewDirtyRect
      || { x: 0, y: 0, w: this.previewCanvas.width, h: this.previewCanvas.height };
    this.previewContext.clearRect(dirty.x, dirty.y, dirty.w, dirty.h);
    this.previewDirtyRect = null;
    if (!this.drawState) return;
    const operation = this.drawState.type === 'brush' || this.drawState.type === 'eraser'
      ? { ...this.drawState, points: this.drawState.points }
      : this.drawState;
    const painted = operation.type === 'eraser'
      ? { ...operation, type: 'brush', color: 'rgba(255,255,255,.82)' }
      : operation;
    this.drawAction(this.previewContext, painted);
    this.previewDirtyRect = this.strokeBounds(painted);
  }

  // [R-23] 复用的离屏遮罩画布。
  //
  // local-redraw 模式下原实现每次 renderAnnotations 都新建一张**与原图同尺寸**的 canvas
  // （4000×3000 即 48MB），而重绘在拖动/撤销时非常频繁 —— 等于反复分配并丢弃大对象，
  // 既触发 GC 抖动又推高峰值内存。改为复用一张，仅按需调整尺寸并 clearRect。
  maskCanvasFor(width, height) {
    if (!this.maskCanvas) this.maskCanvas = document.createElement('canvas');
    if (this.maskCanvas.width !== width || this.maskCanvas.height !== height) {
      // 赋 width/height 会顺带清空画布，无需额外 clearRect
      this.maskCanvas.width = width;
      this.maskCanvas.height = height;
    }
    const context = this.maskCanvas.getContext('2d');
    context.clearRect(0, 0, width, height);
    return this.maskCanvas;
  }

  renderAnnotations() {
    this.annotationContext.clearRect(0, 0, this.annotationCanvas.width, this.annotationCanvas.height);
    if (this.mode === 'local-redraw') {
      const mask = this.maskCanvasFor(this.annotationCanvas.width, this.annotationCanvas.height);
      const maskContext = mask.getContext('2d');
      this.operations.forEach((operation) => this.drawAction(maskContext, operation.type === 'eraser'
        ? operation
        : { ...operation, color: '#ffffff' }));
      this.annotationContext.fillStyle = 'rgba(255, 59, 48, .42)';
      this.annotationContext.fillRect(0, 0, this.annotationCanvas.width, this.annotationCanvas.height);
      this.annotationContext.globalCompositeOperation = 'destination-in';
      this.annotationContext.drawImage(mask, 0, 0);
      this.annotationContext.globalCompositeOperation = 'source-over';
    } else {
      this.operations.forEach((operation) => this.drawAction(this.annotationContext, operation));
    }
    this.updateControls();
  }

  drawAction(context, operation) {
    context.save();
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = operation.size;
    context.strokeStyle = operation.color;
    context.fillStyle = operation.color;
    if (operation.type === 'eraser') context.globalCompositeOperation = 'destination-out';

    if (operation.type === 'brush' || operation.type === 'eraser') {
      const points = operation.points || [];
      if (points.length === 1) {
        context.beginPath();
        context.arc(points[0].x, points[0].y, operation.size / 2, 0, Math.PI * 2);
        context.fill();
      } else if (points.length > 1) {
        context.beginPath();
        context.moveTo(points[0].x, points[0].y);
        points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
        context.stroke();
      }
    }

    if (operation.type === 'rectangle') {
      context.strokeRect(operation.start.x, operation.start.y, operation.end.x - operation.start.x, operation.end.y - operation.start.y);
    }

    if (operation.type === 'ellipse') {
      const x = (operation.start.x + operation.end.x) / 2;
      const y = (operation.start.y + operation.end.y) / 2;
      context.beginPath();
      context.ellipse(x, y, Math.abs(operation.end.x - operation.start.x) / 2, Math.abs(operation.end.y - operation.start.y) / 2, 0, 0, Math.PI * 2);
      context.stroke();
    }

    if (operation.type === 'number') {
      const radius = Math.max(12, operation.size * 1.6);
      context.beginPath();
      context.arc(operation.x, operation.y, radius, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = '#ffffff';
      context.font = `700 ${Math.round(radius * 1.15)}px Arial, sans-serif`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(String(operation.number), operation.x, operation.y + 0.5);
    }

    if (operation.type === 'text') {
      context.font = `600 ${operation.fontSize}px Arial, sans-serif`;
      context.textAlign = 'left';
      context.textBaseline = 'top';
      context.fillText(operation.text, operation.x, operation.y);
    }
    context.restore();
  }

  showTextInput(point, clientX, clientY) {
    this.commitTextInput();
    const input = document.createElement('input');
    input.className = 'iae-text-input';
    input.type = 'text';
    input.placeholder = '输入文字';
    input.style.left = `${clientX}px`;
    input.style.top = `${clientY}px`;
    input.style.color = this.color;
    input.style.fontSize = `${Math.max(14, Math.max(16, this.size * 3) * this.zoom)}px`;
    input.dataset.x = String(point.x);
    input.dataset.y = String(point.y);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.commitTextInput();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancelTextInput();
      }
    });
    input.addEventListener('blur', () => this.commitTextInput(), { once: true });
    document.body.appendChild(input);
    this.textInput = input;
    requestAnimationFrame(() => input.focus());
  }

  commitTextInput() {
    const input = this.textInput;
    if (!input) return;
    this.textInput = null;
    const text = input.value.trim();
    const x = Number(input.dataset.x);
    const y = Number(input.dataset.y);
    input.remove();
    if (text) this.addOperation({ type: 'text', text, x, y, color: this.color, fontSize: Math.max(16, this.size * 3) });
  }

  cancelTextInput() {
    this.textInput?.remove();
    this.textInput = null;
  }

  nextNumber() {
    return Math.max(0, ...this.operations.filter((operation) => operation.type === 'number').map((operation) => Number(operation.number) || 0)) + 1;
  }

  addOperation(operation) {
    this.operations.push(operation);
    this.pushHistory();
    this.renderAnnotations();
  }

  pushHistory() {
    this.history = this.history.slice(0, this.historyIndex + 1);
    this.history.push(clone(this.operations));
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.historyIndex = this.history.length - 1;
  }

  undo() {
    this.commitTextInput();
    if (this.historyIndex <= 0) return;
    this.historyIndex -= 1;
    this.operations = clone(this.history[this.historyIndex]);
    this.renderAnnotations();
  }

  redo() {
    this.commitTextInput();
    if (this.historyIndex >= this.history.length - 1) return;
    this.historyIndex += 1;
    this.operations = clone(this.history[this.historyIndex]);
    this.renderAnnotations();
  }

  clear() {
    this.commitTextInput();
    if (!this.operations.length) return;
    this.operations = [];
    this.pushHistory();
    this.renderAnnotations();
  }

  updateControls() {
    this.undoButton.disabled = this.historyIndex <= 0;
    this.redoButton.disabled = this.historyIndex >= this.history.length - 1;
    this.clearButton.disabled = !this.operations.length;
    this.colorSwatch.style.background = this.color;
  }

  setStatus(message, kind = '') {
    this.status.textContent = message;
    this.status.dataset.kind = kind;
    this.status.classList.toggle('is-visible', Boolean(message));
  }

  async apply() {
    const onApply = this.mode === 'local-redraw'
      ? this.context?.onApplyLocalRedraw || this.context?.onApply
      : this.mode === 'crop'
        ? this.context?.onApplyCrop || this.context?.onApply
        : this.mode === 'expand'
          ? this.context?.onApplyExpand || this.context?.onApply
          : this.context?.onApplyAnnotation || this.context?.onApply;
    if (this.saving || !onApply || !this.baseCanvas.width) return;
    this.commitTextInput();
    this.saving = true;
    this.root.classList.add('is-saving');
    this.applyButton.disabled = true;
    this.setStatus(this.mode === 'local-redraw' ? '正在生成遮罩…' : this.mode === 'crop' ? '正在裁剪图片…' : this.mode === 'expand' ? '正在扩展图片…' : '正在保存标注…', 'loading');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = this.baseCanvas.width;
      canvas.height = this.baseCanvas.height;
      const context = canvas.getContext('2d', { alpha: true });
      if (this.mode === 'local-redraw') {
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        const mask = document.createElement('canvas');
        mask.width = canvas.width;
        mask.height = canvas.height;
        const maskContext = mask.getContext('2d');
        this.operations.forEach((operation) => this.drawAction(maskContext, operation.type === 'eraser'
          ? operation
          : { ...operation, color: '#ffffff' }));
        context.globalCompositeOperation = 'destination-out';
        context.drawImage(mask, 0, 0);
        context.globalCompositeOperation = 'source-over';
      } else if (this.mode === 'expand') {
        const expand = this.clampCropRect(this.cropRect);
        const x = Math.round(expand.x);
        const y = Math.round(expand.y);
        const width = Math.max(1, Math.round(expand.width));
        const height = Math.max(1, Math.round(expand.height));
        canvas.width = width;
        canvas.height = height;
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        context.drawImage(this.baseCanvas, -x, -y);
      } else if (this.mode === 'crop') {
        const crop = this.clampCropRect(this.cropRect);
        const x = Math.round(crop.x);
        const y = Math.round(crop.y);
        const width = Math.max(1, Math.round(crop.width));
        const height = Math.max(1, Math.round(crop.height));
        canvas.width = width;
        canvas.height = height;
        context.clearRect(0, 0, width, height);
        context.globalCompositeOperation = 'copy';
        context.drawImage(this.baseCanvas, x, y, width, height, 0, 0, width, height);
      } else {
        context.drawImage(this.baseCanvas, 0, 0);
        context.drawImage(this.annotationCanvas, 0, 0);
      }
      const saved = await onApply({
        dataUrl: canvas.toDataURL('image/png'),
        width: canvas.width,
        height: canvas.height,
        mode: this.mode,
      });
      if (saved === false) throw new Error(this.mode === 'local-redraw' ? '遮罩生成失败，请重试' : this.mode === 'crop' ? '裁剪失败，请重试' : this.mode === 'expand' ? '扩图失败，请重试' : '标注保存失败，请重试');
      this.saving = false;
      this.root.classList.remove('is-saving');
      this.close();
    } catch (error) {
      this.saving = false;
      this.root.classList.remove('is-saving');
      this.applyButton.disabled = false;
      this.setStatus(error?.message || (this.mode === 'local-redraw' ? '遮罩生成失败，请重试' : this.mode === 'crop' ? '裁剪失败，请重试' : this.mode === 'expand' ? '扩图失败，请重试' : '标注保存失败，请重试'), 'error');
    }
  }
}
