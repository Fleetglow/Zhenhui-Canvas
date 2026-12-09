import { escapeHtml, isVisibleImageTrigger } from './utils.js';
import { trapFocus } from './focusTrap.js';
import { downloadImage } from './imageDownload.js';
import { generationDisplayNames } from './PlatformResolver.js';
import { mountLightboxCompare } from './ImageCompare';
import { playDrag } from './click-sfx.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function gcd(a, b) {
  return b ? gcd(b, a % b) : a;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`;
}

function formatCreatedAt(value) {
  if (!value) return '';
  return new Date(value).toLocaleString('zh-CN', { hour12: false }).replace(/\s+/g, ' ');
}

function normalizeFormat(value) {
  const format = String(value || '').toLowerCase().replace(/^image\//, '').replace('svg+xml', 'svg');
  return format === 'jpeg' ? 'jpg' : format;
}

function themedIcon(svgText) {
  if (!svgText) return '';
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.nodeName.toLowerCase() !== 'svg') return '';
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.querySelectorAll('[fill], [stroke]').forEach((element) => {
    for (const attribute of ['fill', 'stroke']) {
      const value = element.getAttribute(attribute) || '';
      if (/^(#1C2024|#1F2533)$/i.test(value) || /--Colors-Neutral-Neutral-(?:1|12)\b/.test(value)) {
        element.setAttribute(attribute, 'currentColor');
      }
    }
  });
  return svg.outerHTML;
}

export class ImageLightbox {
  constructor({ icons, onAction, state, getPlatforms, allowedActions, actionContent }) {
    this.events = new AbortController();
    this.allowedActions = allowedActions;
    this.actionContent = actionContent;
    this.icons = icons;
    this.onAction = onAction;
    this.getPlatforms = getPlatforms || (() => state?.nodeManager?.apiSettings?.platforms || []);
    this.root = null;
    this.nodeId = null;
    this.images = [];
    this.index = 0;
    this.compare = false;
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.resultBase = { x: 0, y: 0 };
    this.panDrag = null;
    this.panelResizeDrag = null;
    this.returnFocus = null;
    this.renderVersion = 0;
    this.copyNoticeTimer = null;
    this.deleteConfirmation = false;
  }

  updateGenerationNames(meta) {
    const { platform, model, modelId } = generationDisplayNames(this.getPlatforms(), meta);
    for (const [key, value] of Object.entries({ platform, model })) {
      const element = this.elements[key];
      element.textContent = value;
      element.parentElement.hidden = !value;
      element.title = key === 'model' && model && model !== modelId ? `${model} (${modelId})` : value;
    }
    return Boolean(platform || model);
  }

  refreshGenerationNames() {
    if (this.root?.classList.contains('is-open')) this.updateGenerationNames(this.currentImage()?.meta || {});
  }

  updateFavorite(id, favorite) {
    const image = this.images.find((entry) => entry.id === id);
    if (!image) return;
    image.favorite = favorite;
    if (this.isOpen() && this.currentImage() === image) this.renderFavorite();
  }

  icon(name) {
    return themedIcon(this.icons[name]);
  }

  ensureRoot() {
    if (this.root) return;
    this.root = document.createElement('div');
    this.root.className = 'il-root';
    this.root.innerHTML = `
      <div class="il-shell" role="dialog" aria-modal="true" aria-label="图片预览">
        <section class="il-stage">
          <div class="il-image-compare"></div>
          <div class="il-meta-pill"><span data-il="resolution">--</span><span class="il-separator" data-il="elapsed-separator">丨</span><span data-il="elapsed">0s</span></div>
          <div class="il-stage-actions">
            <button class="il-compare-button" type="button" hidden aria-pressed="false">${this.icon('compare')}<span>对比</span></button>
            <button class="il-favorite inspiration-preview-fav" type="button" hidden>${this.icon('inspiration-favorite')}</button>
            <button class="il-download" type="button">${this.icon('preview-download')}<span>下载</span></button>
          </div>
          <button class="il-nav il-prev" type="button" aria-label="上一张" title="上一张" hidden>${this.icon('previewArrowLeft')}</button>
          <button class="il-nav il-next" type="button" aria-label="下一张" title="下一张" hidden>${this.icon('previewArrowRight')}</button>
          <div class="il-map-pill">
            <div class="il-pager" role="group" aria-label="图片页码" hidden>
              <span class="il-counter"><span data-il="page">1</span><span>/</span><span data-il="total">1</span></span>
            </div>
            <button class="il-zoom" type="button" data-il="zoom" title="恢复到原图实际比例">100%</button>
            <button class="il-fit" type="button" title="最长边铺满画布" aria-label="最大化显示">${this.icon('preview-fit')}</button>
          </div>
        </section>
        <aside class="il-panel">
          <header class="il-panel-header">
            <button class="il-close" type="button" aria-label="关闭">${this.icon('template-close')}</button>
          </header>
          <div class="il-panel-resize-handle"></div>
          <div class="il-panel-body">
            <section class="il-section il-prompt-section">
              <div class="il-section-title"><span>提示词</span><button class="il-copy" type="button" aria-label="复制提示词">${this.icon('template-copy')}</button><span class="il-copy-notice" role="status"></span></div>
              <div class="il-prompt-wrap">
                <div class="il-prompt" data-il="prompt"></div>
                <button class="il-expand" type="button">展开</button>
              </div>
            </section>
            <section class="il-section il-refs-section">
              <div class="il-section-title">参考图</div>
              <div class="il-refs" data-il="refs"></div>
            </section>
            <section class="il-section il-params-section">
              <div class="il-section-title">参数配置</div>
              <div class="il-params">
                <div><span>平台</span><strong data-il="platform">--</strong></div>
                <div><span>模型</span><strong data-il="model">--</strong></div>
                <div><span>尺寸</span><strong data-il="size">--</strong></div>
                <div><span>质量</span><strong data-il="quality">--</strong></div>
                <div><span>比例</span><strong data-il="ratio">--</strong></div>
                <div><span>格式</span><strong data-il="format">--</strong></div>
              </div>
            </section>
            <div class="il-created" data-il="created"></div>
            <p class="il-action-error" data-il="action-error" role="alert" hidden></p>
            <div class="il-actions">
              <button type="button" data-action="rerun">${this.icon('template-replace')}<span>再次运行</span></button>
              <button type="button" data-action="img2img">${this.icon('img2img')}<span>用做参考图</span></button>
              <button type="button" data-action="source" hidden>${this.icon('agent-locate')}<span>打开来源</span></button>
              <button type="button" data-action="send">${this.icon('preview-send')}<span>发送到画布</span></button>
              <button type="button" data-action="delete">${this.icon('template-delete')}<span>彻底删除</span></button>
            </div>
          </div>
        </aside>
        <section class="prompt-delete-popover il-delete-popover" hidden role="alertdialog" aria-labelledby="il-delete-title">
          <h3 id="il-delete-title">彻底删除生成记录</h3>
          <p>将同时删除日志、本地图片和画布引用，删除后无法恢复。</p>
          <div class="prompt-confirm-actions">
            <button class="prompt-danger-button" type="button" data-action="confirm-delete">彻底删除</button>
            <button class="prompt-secondary-button" type="button" data-action="cancel-delete-confirmation">取消</button>
          </div>
        </section>
      </div>
    `;
    document.body.appendChild(this.root);
    this.elements = Object.fromEntries(Array.from(this.root.querySelectorAll('[data-il]')).map((element) => [element.dataset.il, element]));
    this.stage = this.root.querySelector('.il-stage');
    if (this.actionContent) {
      const main = document.createElement('div');
      main.className = 'il-stage-with-content';
      this.stage.before(main);
      main.append(this.stage, this.actionContent);
      this.stageResize = new ResizeObserver(() => {
        if (!this.isOpen()) return;
        this.applyResultGeometry(this.currentImage());
        this.applyTransform();
      });
      this.stageResize.observe(this.stage);
    }
    this.favoriteButton = this.root.querySelector('.il-favorite');
    this.pager = this.stage.querySelector('.il-pager');
    this.prevButton = this.stage.querySelector('.il-prev');
    this.nextButton = this.stage.querySelector('.il-next');
    const compare = mountLightboxCompare(this.stage.querySelector('.il-image-compare'));
    this.renderCompare = compare.render;
    this.unmountCompare = compare.unmount;
    this.result = this.stage.querySelector('.il-result');
    this.original = this.stage.querySelector('.il-original');
    this.compareButton = this.root.querySelector('.il-compare-button');
    this.prompt = this.elements.prompt;
    this.promptSection = this.root.querySelector('.il-prompt-section');
    this.refsSection = this.root.querySelector('.il-refs-section');
    this.paramsSection = this.root.querySelector('.il-params-section');
    this.expandButton = this.root.querySelector('.il-expand');
    this.copyButton = this.root.querySelector('.il-copy');
    this.copyNotice = this.root.querySelector('.il-copy-notice');
    this.deletePopover = this.root.querySelector('.il-delete-popover');
    this.bindEvents();
  }

  bindEvents() {
    this.root.addEventListener('pointerdown', (event) => {
      if (event.target === this.root) this.close();
    });
    this.root.querySelector('.il-close').addEventListener('click', () => this.close());
    this.prevButton.addEventListener('click', () => {
      playDrag();
      this.navigate(-1);
    });
    this.nextButton.addEventListener('click', () => {
      playDrag();
      this.navigate(1);
    });
    this.favoriteButton.addEventListener('click', () => this.runAction('favorite', this.favoriteButton));
    this.root.querySelector('.il-download').addEventListener('click', () => this.download());
    this.root.querySelector('.il-copy').addEventListener('click', () => this.copyPrompt());
    this.expandButton.addEventListener('click', () => this.togglePrompt());
    this.elements.zoom.addEventListener('click', () => this.setNaturalZoom());
    this.root.querySelector('.il-fit').addEventListener('click', () => this.fitToStage());
    this.compareButton.addEventListener('pointerdown', (event) => event.stopPropagation());
    this.compareButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this.toggleCompare();
    });
    this.root.querySelector('.il-actions').addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      if (button.dataset.action === 'delete') return this.showDeleteConfirmation(button);
      this.runAction(button.dataset.action, button);
    });
    this.deletePopover.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      if (button.dataset.action === 'cancel-delete-confirmation') return this.hideDeleteConfirmation();
      if (button.dataset.action === 'confirm-delete') {
        this.hideDeleteConfirmation();
        this.runAction('delete', button);
      }
    });
    this.stage.addEventListener('wheel', (event) => this.handleWheel(event), { passive: false });
    this.stage.addEventListener('pointerdown', (event) => this.startPan(event));
    this.stage.addEventListener('pointermove', (event) => this.movePan(event));
    this.stage.addEventListener('pointerup', (event) => this.endPan(event));
    this.stage.addEventListener('pointercancel', (event) => this.endPan(event));
    const resizeHandle = this.root.querySelector('.il-panel-resize-handle');
    resizeHandle.addEventListener('pointerdown', (event) => this.startPanelResize(event));
    const { signal } = this.events;
    document.addEventListener('pointermove', (event) => this.movePanelResize(event), { signal });
    document.addEventListener('pointerup', (event) => this.endPanelResize(event), { signal });
    document.addEventListener('pointercancel', (event) => this.endPanelResize(event), { signal });
    document.addEventListener('keydown', (event) => this.handleKeydown(event), { capture: true, signal });
  }

  destroy() {
    this.close();
    this.events.abort();
    this.stageResize?.disconnect();
    this.unmountCompare?.();
    this.root?.remove();
    this.root = null;
    this.images = [];
  }

  isOpen() {
    return Boolean(this.root?.classList.contains('is-open'));
  }

  open({ nodeId, imageId, images, compare = false, trigger = null, returnFocusFallback = null, allowedActions = this.allowedActions }) {
    if (this.isOpen()) return;
    this.ensureRoot();
    this.openActions = allowedActions;
    this.nodeId = nodeId;
    this.images = Array.isArray(images) ? images : [];
    this.index = Math.max(0, this.images.findIndex((image) => String(image.id) === String(imageId)));
    this.returnFocus = trigger;
    this.returnFocusFallback = returnFocusFallback;
    this.root.classList.add('is-open');
    // [7.6 / WCAG 2.4.3 A] 让 aria-modal="true" 名副其实：背景 inert + Tab 圈在模态内。
    // restoreFocus:false —— 本类已用 returnFocus 归还焦点。
    this.focusTrap = trapFocus(this.root, { restoreFocus: false });
    this.renderCurrent(compare);
    requestAnimationFrame(() => { if (this.isOpen()) this.root.querySelector('.il-close')?.focus(); });
  }

  close() {
    if (!this.root?.classList.contains('is-open')) return;
    this.root.classList.remove('is-open', 'is-compare', 'is-panning');
    if (this.actionContent) this.actionContent.hidden = true;
    this.focusTrap?.release();
    this.focusTrap = null;
    clearTimeout(this.copyNoticeTimer);
    this.copyNoticeTimer = null;
    this.copyNotice?.classList.remove('is-visible');
    this.copyButton?.classList.remove('is-success');
    this.hideDeleteConfirmation();
    if (this.copyNotice) this.copyNotice.textContent = '';
    this.result.onload = null;
    this.result.onerror = null;
    this.result.removeAttribute('src');
    this.original.removeAttribute('src');
    this.original.alt = '';
    this.renderCompare(false, ++this.renderVersion);
    const focusTarget = isVisibleImageTrigger(this.returnFocus) ? this.returnFocus : this.returnFocusFallback?.();
    this.returnFocus = null;
    this.returnFocusFallback = null;
    this.images = [];
    if (isVisibleImageTrigger(focusTarget)) focusTarget.focus();
  }

  currentImage() {
    return this.images[this.index] || null;
  }

  renderCurrent(compare) {
    const image = this.currentImage();
    if (!image?.url) return this.close();
    const refs = image.meta?.refs?.length
      ? image.meta.refs
      : image.compareUrl
        ? [{ url: image.compareUrl, name: '参考图1' }]
        : [];
    this.compare = Boolean(compare && refs[0]?.url);
    this.root.classList.toggle('is-compare', this.compare);
    this.compareButton.hidden = !refs[0]?.url;
    this.compareButton.setAttribute('aria-pressed', String(this.compare));
    this.pager.hidden = this.prevButton.hidden = this.nextButton.hidden = this.images.length < 2;
    this.applyResultGeometry(image, false);
    this.resetView();
    const version = ++this.renderVersion;
    this.result.onload = () => {
      if (version !== this.renderVersion) return;
      this.renderMeasuredData();
      this.updateZoomReadout();
    };
    this.result.onerror = () => {
      if (version === this.renderVersion) this.showActionError('图片加载失败，请重新打开预览');
    };
    this.renderCompare(this.compare, version);
    if (this.compare) {
      this.original.alt = '参考图';
      this.original.src = refs[0].url;
    } else {
      this.original.src = '';
      this.original.alt = '';
    }
    this.elements.page.textContent = String(this.index + 1);
    this.elements.total.textContent = String(this.images.length);
    this.elements.resolution.textContent = '--';
    const hasElapsed = Number(image.elapsed) > 0;
    this.elements.elapsed.textContent = hasElapsed ? formatDuration(image.elapsed) : '';
    this.elements.elapsed.hidden = !hasElapsed;
    if (this.elements['elapsed-separator']) this.elements['elapsed-separator'].hidden = !hasElapsed;
    this.renderInfo(image, version);
    this.result.src = image.url;
    if (this.result.complete && this.result.naturalWidth) this.result.onload();
  }

  renderFavorite() {
    const favorite = Boolean(this.currentImage()?.favorite);
    this.favoriteButton.hidden = !this.openActions?.includes('favorite');
    this.favoriteButton.setAttribute('aria-pressed', String(favorite));
    this.favoriteButton.title = this.favoriteButton.ariaLabel = favorite ? '取消收藏' : '收藏';
  }

  renderInfo(image, version) {
    this.renderFavorite();
    this.showActionError('');
    clearTimeout(this.copyNoticeTimer);
    this.copyNoticeTimer = null;
    this.copyNotice.classList.remove('is-visible');
    this.copyButton.classList.remove('is-success');
    this.copyNotice.textContent = '';
    const meta = image.meta || {};
    const prompt = meta.prompt || '';
    const refs = meta.refs?.length
      ? meta.refs
      : image.compareUrl
        ? [{ url: image.compareUrl, name: '参考图1' }]
        : [];
    this.prompt.textContent = prompt || '无提示词';
    this.prompt.classList.remove('is-expanded');
    this.expandButton.textContent = '展开';
    this.promptSection.hidden = !prompt;
    this.elements.refs.innerHTML = refs.map((ref) => `<img src="${escapeHtml(ref.url)}" alt="${escapeHtml(ref.name || '参考图')}" title="${escapeHtml(ref.name || '')}">`).join('');
    this.refsSection.hidden = !refs.length;
    this.compareButton.hidden = !refs.length;
    
    // 上传的图片没有生成参数，不显示"再次运行"和"发送到画布"按钮
    const hasGenerationMeta = Boolean(meta.platform || meta.model || meta.request?.platformId || meta.request?.model);
    for (const button of this.root.querySelectorAll('.il-actions [data-action]')) {
      const action = button.dataset.action;
      button.hidden = Boolean((action === 'rerun' || action === 'send') && !hasGenerationMeta
        || action === 'source' && !this.openActions?.includes('source')
        || this.openActions && !this.openActions.includes(action));
    }
    const hasGenerationNames = this.updateGenerationNames(meta);
    const params = {
      quality: meta.request?.quality || meta.quality || '',
      format: image.format || '',
    };
    Object.entries(params).forEach(([key, value]) => {
      const element = this.elements[key];
      element.textContent = value;
      element.parentElement.hidden = !value;
    });
    
    // 尺寸和比例
    const width = image.width || meta.request?.width || 0;
    const height = image.height || meta.request?.height || 0;
    if (width && height) {
      this.elements.size.textContent = `${width}x${height}`;
      // 复用模块级 gcd（本文件顶部已定义）；此前这里又定义了一份局部箭头函数把它遮蔽，
      // 属重复实现（新报告 L9），行为一致但易漂移。
      const divisor = gcd(width, height);
      this.elements.ratio.textContent = `${width / divisor}:${height / divisor}`;
      this.elements.size.parentElement.hidden = false;
      this.elements.ratio.parentElement.hidden = false;
    } else {
      this.elements.size.textContent = '--';
      this.elements.ratio.textContent = '--';
      this.elements.size.parentElement.hidden = true;
      this.elements.ratio.parentElement.hidden = true;
    }
    this.paramsSection.hidden = !hasGenerationNames && !Object.values(params).some(Boolean) && !width && !height;
    const created = formatCreatedAt(meta.createdAt || image.receivedAt);
    const elapsed = Number(image.elapsed) > 0 ? `耗时${formatDuration(image.elapsed)}` : '';
    this.elements.created.textContent = [created && `创建于 ${created}`, elapsed].filter(Boolean).join(' · ');
    this.elements.created.hidden = !this.elements.created.textContent;
    requestAnimationFrame(() => {
      if (version !== this.renderVersion) return;
      this.expandButton.hidden = this.prompt.scrollHeight <= this.prompt.clientHeight + 1;
    });
    this.detectFormat(image).then((format) => {
      if (version !== this.renderVersion || !format) return;
      image.format = format;
      this.elements.format.textContent = format;
      this.elements.format.parentElement.hidden = false;
      this.paramsSection.hidden = false;
    });
  }

  renderMeasuredData() {
    const image = this.currentImage();
    const [width, height] = this.resultDimensions(image);
    if (!width || !height) return;
    if (!(Number(image?.width) > 0 && Number(image?.height) > 0)) {
      this.applyResultGeometry(image);
      this.applyTransform();
    }
    const divisor = gcd(width, height);
    const size = `${width}x${height}`;
    const ratio = `${width / divisor}:${height / divisor}`;
    this.elements.size.parentElement.hidden = false;
    this.elements.ratio.parentElement.hidden = false;
    this.elements.resolution.textContent = size;
    this.elements.size.textContent = size;
    this.elements.ratio.textContent = ratio;
  }

  resultDimensions(image, measured = true) {
    const width = Number(image?.width);
    const height = Number(image?.height);
    if (width > 0 && height > 0) return [width, height];
    // Before assigning the new src, natural dimensions still belong to the previous image.
    return measured && this.result.complete ? [this.result.naturalWidth, this.result.naturalHeight] : [0, 0];
  }

  applyResultGeometry(image, measured = true) {
    const rect = this.stage.getBoundingClientRect();
    const [width, height] = this.resultDimensions(image, measured);
    const ratio = width && height ? width / height : 1;
    const stageRatio = rect.width / rect.height;
    const displayWidth = stageRatio > ratio ? rect.height * ratio : rect.width;
    const displayHeight = stageRatio > ratio ? rect.height : rect.width / ratio;
    this.resultBase = {
      x: (rect.width - displayWidth) / 2,
      y: (rect.height - displayHeight) / 2,
    };
    Object.assign(this.result.style, {
      width: `${displayWidth}px`,
      height: `${displayHeight}px`,
      left: `${this.resultBase.x}px`,
      top: `${this.resultBase.y}px`,
      right: 'auto',
      bottom: 'auto',
      objectFit: 'fill',
    });
  }

  toggleCompare() {
    const image = this.currentImage();
    const refs = image?.meta?.refs?.length
      ? image.meta.refs
      : image?.compareUrl
        ? [{ url: image.compareUrl, name: '参考图1' }]
        : [];
    if (!refs[0]?.url) return;
    this.compare = !this.compare;
    this.root.classList.toggle('is-compare', this.compare);
    this.compareButton.setAttribute('aria-pressed', String(this.compare));
    this.renderCompare(this.compare, this.renderVersion);
    if (this.compare) {
      this.original.alt = '参考图';
      this.original.src = refs[0].url;
    } else {
      this.original.src = '';
      this.original.alt = '';
    }
    this.applyTransform();
  }

  navigate(direction) {
    if (this.images.length < 2) return;
    const sliderFocused = document.activeElement?.matches('.cmp-grip') && this.stage.contains(document.activeElement);
    this.index = (this.index + direction + this.images.length) % this.images.length;
    this.renderCurrent(false);
    if (sliderFocused) (this.compareButton.hidden ? this.nextButton : this.compareButton).focus();
  }

  resetView() {
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.applyTransform();
  }

  fitScale() {
    const [width, height] = this.resultDimensions(this.currentImage());
    const rect = this.stage.getBoundingClientRect();
    return width && height && rect.width && rect.height ? Math.min(rect.width / width, rect.height / height) : 1;
  }

  updateZoomReadout() {
    this.elements.zoom.textContent = `${Math.round(this.fitScale() * this.zoom * 100)}%`;
  }

  applyTransform() {
    const resultX = this.pan.x + (this.zoom - 1) * this.resultBase.x;
    const resultY = this.pan.y + (this.zoom - 1) * this.resultBase.y;
    this.result.style.transform = `translate(${resultX}px, ${resultY}px) scale(${this.zoom})`;
    this.original.style.transform = `translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom})`;
    this.result.style.transformOrigin = '0 0';
    this.original.style.transformOrigin = '0 0';
    this.updateZoomReadout();
  }

  handleWheel(event) {
    if (!this.root.classList.contains('is-open') || !this.result.naturalWidth) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = this.stage.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    const beforeX = (localX - this.pan.x) / this.zoom;
    const beforeY = (localY - this.pan.y) / this.zoom;
    const fit = this.fitScale();
    const currentPercent = fit * this.zoom * 100;
    const nextPercent = clamp(currentPercent * (event.deltaY > 0 ? 0.9 : 1.1), 10, 800);
    this.zoom = nextPercent / (fit * 100);
    this.pan = { x: localX - beforeX * this.zoom, y: localY - beforeY * this.zoom };
    this.applyTransform();
  }

  setNaturalZoom() {
    const fit = this.fitScale();
    if (!fit) return;
    const rect = this.stage.getBoundingClientRect();
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const baseCenterX = this.resultBase.x + parseFloat(this.result.style.width) / 2;
    const baseCenterY = this.resultBase.y + parseFloat(this.result.style.height) / 2;
    this.zoom = 1 / fit;
    this.pan = {
      x: centerX - baseCenterX * this.zoom,
      y: centerY - baseCenterY * this.zoom,
    };
    this.applyTransform();
  }

  fitToStage() {
    const image = this.currentImage();
    if (!image) return;
    this.applyResultGeometry(image);
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.applyTransform();
  }

  startPan(event) {
    if (event.button !== 0 || event.target.closest('button, .cmp-grip, .il-map-pill')) return;
    this.panDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: this.pan.x, panY: this.pan.y };
    this.stage.setPointerCapture(event.pointerId);
    this.root.classList.add('is-panning');
    event.preventDefault();
  }

  movePan(event) {
    if (!this.panDrag || event.pointerId !== this.panDrag.pointerId) return;
    this.pan = {
      x: this.panDrag.panX + event.clientX - this.panDrag.x,
      y: this.panDrag.panY + event.clientY - this.panDrag.y,
    };
    this.applyTransform();
  }

  endPan(event) {
    if (!this.panDrag || event.pointerId !== this.panDrag.pointerId) return;
    if (this.stage.hasPointerCapture(event.pointerId)) this.stage.releasePointerCapture(event.pointerId);
    this.panDrag = null;
    this.root.classList.remove('is-panning');
  }

  startPanelResize(event) {
    if (event.button !== 0) return;
    const panel = this.root.querySelector('.il-panel');
    if (!panel) return;
    this.panelResizeDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: panel.offsetWidth,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }

  movePanelResize(event) {
    if (!this.panelResizeDrag || event.pointerId !== this.panelResizeDrag.pointerId) return;
    const panel = this.root.querySelector('.il-panel');
    if (!panel) return;
    const dx = this.panelResizeDrag.startX - event.clientX;
    const maxWidth = Math.min(800, window.innerWidth - 240);
    const newWidth = Math.max(240, Math.min(maxWidth, this.panelResizeDrag.startWidth + dx));
    panel.style.flex = `0 0 ${newWidth}px`;
    panel.style.width = `${newWidth}px`;
  }

  endPanelResize(event) {
    if (!this.panelResizeDrag || event.pointerId !== this.panelResizeDrag.pointerId) return;
    this.panelResizeDrag = null;
  }

  togglePrompt() {
    const expanded = this.prompt.classList.toggle('is-expanded');
    this.expandButton.textContent = expanded ? '收起' : '展开';
  }

  async copyPrompt() {
    const text = this.currentImage()?.meta?.prompt || '';
    if (!text) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.select();
      copied = document.execCommand('copy');
      textarea.remove();
    }
    if (!copied) return;
    clearTimeout(this.copyNoticeTimer);
    this.copyNotice.textContent = '已复制';
    this.copyButton.classList.add('is-success');
    this.copyNotice.classList.add('is-visible');
    this.copyNoticeTimer = setTimeout(() => {
      this.copyButton.classList.remove('is-success');
      this.copyNotice.classList.remove('is-visible');
      this.copyNotice.textContent = '';
      this.copyNoticeTimer = null;
    }, 3000);
  }

  async detectFormat(image) {
    if (image.format) return image.format;
    const dataMime = image.url.match(/^data:image\/([a-z0-9.+-]+)/i)?.[1];
    if (dataMime) return normalizeFormat(dataMime);
    const cleanUrl = image.url.split(/[?#]/)[0];
    const extension = cleanUrl.match(/\.([a-z0-9]+)$/i)?.[1];
    if (extension && /^(png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(extension)) return normalizeFormat(extension);
    try {
      const response = await fetch(image.url, { signal: this.events.signal });
      if (!response.ok) return '';
      return normalizeFormat((await response.blob()).type);
    } catch {
      return '';
    }
  }

  showActionError(message) {
    const notice = this.elements['action-error'];
    notice.textContent = message;
    notice.hidden = !message;
  }

  async download() {
    const image = this.currentImage();
    if (!image?.url) return;
    this.showActionError('');
    try {
      await downloadImage(image.url, this.events.signal);
    } catch (error) {
      if (this.isOpen() && this.currentImage() === image) this.showActionError('图片下载失败，请重试');
    }
  }

  showDeleteConfirmation(trigger) {
    const rect = trigger.getBoundingClientRect();
    const width = 280;
    const estimatedHeight = 170;
    const margin = 8;
    const left = Math.min(window.innerWidth - width - margin, Math.max(margin, rect.right - width));
    const above = rect.bottom + margin + estimatedHeight > window.innerHeight && rect.top > estimatedHeight;
    this.deletePopover.hidden = false;
    this.deletePopover.classList.toggle('is-above', above);
    this.deletePopover.style.left = `${left}px`;
    this.deletePopover.style.top = `${above ? rect.top - margin : rect.bottom + margin}px`;
    this.deleteConfirmation = true;
  }

  hideDeleteConfirmation() {
    if (!this.deletePopover) return;
    this.deletePopover.hidden = true;
    this.deletePopover.classList.remove('is-above');
    this.deleteConfirmation = false;
  }

  async runAction(action, button) {
    const image = this.currentImage();
    if (!image || typeof this.onAction !== 'function' || this.openActions && !this.openActions.includes(action)) return;
    button.disabled = true;
    this.showActionError('');
    try {
      const completed = await this.onAction(action, {
        nodeId: this.nodeId,
        image,
        trigger: button,
        naturalWidth: Number(image.width) || this.result.naturalWidth,
        naturalHeight: Number(image.height) || this.result.naturalHeight,
      });
      if (completed !== false) this.close();
    } catch (error) {
      if (this.isOpen() && this.currentImage() === image) {
        const message = error.name === 'TimeoutError' ? '操作超时，请重试' : error instanceof TypeError ? '连接失败，请重试' : error.message;
        this.showActionError(message || '操作失败，请重试');
      }
    } finally {
      button.disabled = false;
      if (action === 'favorite' && this.isOpen()) this.renderFavorite();
    }
  }

  handleKeydown(event) {
    if (!this.root?.classList.contains('is-open')) return;
    if (this.actionContent?.contains(event.target)
        && (event.key !== 'Escape' || event.target.closest('details[open]'))) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.close();
      return;
    }
    if (event.key.startsWith('Arrow') && event.target?.closest?.('.cmp-grip')) return;
    const key = event.key.toLowerCase();
    const plainKey = event.ctrlKey || event.metaKey || event.altKey ? '' : key;
    const direction = ['arrowleft', 'arrowup', 'a', 'w'].includes(plainKey)
      ? -1
      : ['arrowright', 'arrowdown', 'd', 's'].includes(plainKey)
        ? 1
        : 0;
    if (!direction) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.navigate(direction);
  }
}
