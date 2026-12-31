import { PREVIEW_COLUMNS, PREVIEW_MIN_COLUMNS, PREVIEW_TILE_SIZE, PREVIEW_GAP, PREVIEW_PADDING, PREVIEW_SECTION_GAP, PREVIEW_HEADER_HEIGHT, isPreviewNode } from './constants.js';
import { numericAttr } from './NodeSerializer.js';
import { escapeHtml } from './utils.js';
import { canvasImageAttributes } from './CanvasImageManager.js';

export class NodePreview {
  constructor(nodeManager) {
    this.nm = nodeManager;
    this.previewClickTimer = null;
  }

  renderPreviewBody(node) {
    const images = Array.isArray(node.data.images) ? node.data.images : [];
    const columns = Math.max(PREVIEW_MIN_COLUMNS, Number(node.data.columns) || PREVIEW_COLUMNS);
    const tiles = images.map((image, index) => {
      if (image.status === 'generating') {
        return `<div class="preview-image-tile is-generating" draggable="false" data-image-id="${escapeHtml(image.id)}" data-batch-id="${escapeHtml(image.batchId || '')}">${this.nm.renderGenerationTile(image, 'generating', image.elapsed, index)}</div>`;
      }
      if (image.status === 'error') {
        const title = image.layerName ? `<strong class="preview-error-title">${escapeHtml(image.layerName)}</strong>` : '';
        const errorText = image.error || '生成失败';
        const retryBtn = image.layerSplitRetry
          ? `<button class="preview-image-retry" type="button" data-image-id="${escapeHtml(image.id)}">重试</button>`
          : '';
        return `
          <div class="preview-image-tile is-error" draggable="false" data-image-id="${escapeHtml(image.id)}">
            <div class="preview-error-body">
              ${title}
              <p class="preview-error-message" title="${escapeHtml(errorText)}">${escapeHtml(errorText)}</p>
              ${retryBtn}
            </div>
            <button class="preview-image-delete" type="button" data-image-index="${index}" aria-label="删除图片">${this.nm.inlineIcon('template-delete')}</button>
          </div>
        `;
      }
      const imageWidth = numericAttr(image.width, 0);
      const imageHeight = numericAttr(image.height, 0);
      const ratio = imageWidth > 0 && imageHeight > 0 ? imageWidth / imageHeight : 1;
      const mediaWidth = numericAttr(Math.min(PREVIEW_TILE_SIZE, PREVIEW_TILE_SIZE * ratio), PREVIEW_TILE_SIZE);
      const mediaHeight = numericAttr(Math.min(PREVIEW_TILE_SIZE, PREVIEW_TILE_SIZE / ratio), PREVIEW_TILE_SIZE);
      return `
        <div class="preview-image-tile" draggable="true" data-image-id="${escapeHtml(image.id)}">
          <div class="preview-image-media" style="width:${mediaWidth}px;height:${mediaHeight}px">
            <img ${canvasImageAttributes(image.url, `preview:${image.id || image.url}`, imageWidth, imageHeight)} alt="预览图片 ${index + 1}" draggable="false" data-image-id="${escapeHtml(image.id)}" onmousedown="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}" onclick="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}">
          </div>
          <div class="preview-image-error"><span>${this.nm.inlineIcon('preview')}</span><span>图片加载失败</span></div>
          <span class="preview-image-elapsed">${this.nm.formatGenerationElapsed(image.elapsed)}</span>
          <button class="preview-image-delete" type="button" data-image-index="${index}" aria-label="删除图片">${this.nm.inlineIcon('template-delete')}</button>
        </div>
      `;
    }).join('');
    return `
      <div class="canvas-node-content canvas-preview-node-content">
        <div class="preview-node-header">
          <div class="preview-node-title-group">
            <span class="preview-node-title">预览</span>
            <span class="preview-node-count">${images.length}</span>
          </div>
          <div class="preview-columns-control">
            <span>自定义列数</span>
            <div class="preview-columns-stepper">
              <button class="preview-columns-button" type="button" data-preview-columns="decrement" aria-label="减少列数">${this.nm.inlineIcon('previewArrowLeft')}</button>
              <span class="preview-columns-value">${columns}</span>
              <button class="preview-columns-button" type="button" data-preview-columns="increment" aria-label="增加列数">${this.nm.inlineIcon('previewArrowRight')}</button>
            </div>
          </div>
        </div>
        ${images.length ? `<div class="preview-image-grid" style="grid-template-columns:repeat(${columns}, ${PREVIEW_TILE_SIZE}px); gap:${PREVIEW_GAP}px">${tiles}</div>` : '<div class="preview-empty">连接图片节点后，生成结果会自动添加到这里</div>'}
      </div>
    `;
  }

  getPreviewWidth(columns) {
    const count = Math.max(PREVIEW_MIN_COLUMNS, Number(columns) || PREVIEW_COLUMNS);
    return PREVIEW_PADDING * 2 + count * PREVIEW_TILE_SIZE + (count - 1) * PREVIEW_GAP;
  }

  getPreviewHeight(node) {
    const columns = Math.max(PREVIEW_MIN_COLUMNS, Number(node.data.columns) || PREVIEW_COLUMNS);
    const images = Array.isArray(node.data.images) ? node.data.images : [];
    const rows = Math.max(1, Math.ceil(images.length / columns));
    return PREVIEW_PADDING * 2
      + PREVIEW_HEADER_HEIGHT
      + PREVIEW_SECTION_GAP
      + rows * PREVIEW_TILE_SIZE
      + (rows - 1) * PREVIEW_GAP;
  }

  updatePreviewSize(node) {
    if (!isPreviewNode(node)) return;
    node.h = this.getPreviewHeight(node);
  }

  fitPreviewSize(node) {
    if (!isPreviewNode(node)) return;
    node.w = node.data.images?.length ? this.getPreviewWidth(node.data.columns) : 512;
    node.h = this.getPreviewHeight(node);
    node.container.style.width = `${node.w}px`;
    node.container.style.height = `${node.h}px`;
    this.nm.state.connectionManager?.redraw();
    this.nm.requestMinimapRender();
    this.nm.scheduleHistory();
  }

  setPreviewColumns(id, value) {
    const node = this.nm.nodes.get(id);
    if (!isPreviewNode(node)) return;
    node.data.columns = Math.max(PREVIEW_MIN_COLUMNS, Number(value) || PREVIEW_COLUMNS);
    node.w = this.getPreviewWidth(node.data.columns);
    this.updatePreviewSize(node);
    this.nm.refreshNode(node);
    this.nm.scheduleHistory();
  }

  commitPreviewImageOrder(id, grid) {
    const node = this.nm.nodes.get(id);
    if (!isPreviewNode(node) || !grid) return false;
    const images = Array.isArray(node.data.images) ? node.data.images : [];
    const imageById = new Map(images.map((image) => [String(image.id), image]));
    const orderedIds = Array.from(grid.querySelectorAll('.preview-image-tile')).map((tile) => tile.dataset.imageId);
    if (orderedIds.length !== images.length || orderedIds.some((imageId) => !imageById.has(imageId))) return false;
    const nextImages = orderedIds.map((imageId) => imageById.get(imageId));
    const changed = nextImages.some((image, index) => image !== images[index]);
    if (changed) {
      node.data.images = nextImages;
      this.nm.scheduleHistory();
    }
    return changed;
  }

  removePreviewImage(id, index, { refresh = true } = {}) {
    const node = typeof id === 'object' ? id : this.nm.nodes.get(id);
    if (!isPreviewNode(node)) return;
    node.data.images.splice(index, 1);
    if (!node.data.images.length) node.w = 512;
    this.updatePreviewSize(node);
    if (refresh) {
      this.nm.refreshNode(node);
      this.nm.scheduleHistory();
    }
  }

  openPreviewImage(nodeId, imageId, compare, trigger, resolveTrigger) {
    const node = this.nm.nodes.get(nodeId);
    if (!isPreviewNode(node)) return false;
    const image = node.data.images?.find((item) => String(item.id) === String(imageId));
    if (!image?.url) return false;
    const currentTrigger = () => {
      const current = this.nm.nodes.get(nodeId);
      if (current !== node || !current.data.images?.some((item) => String(item.id) === String(imageId))) return null;
      if (resolveTrigger) return resolveTrigger();
      return current.container?.querySelector(`.preview-image-tile[data-image-id="${CSS.escape(String(imageId))}"]`);
    };
    this.nm.state.imageLightbox?.open({
      nodeId,
      imageId,
      images: node.data.images,
      compare: Boolean(compare && (image.compareUrl || image.meta?.refs?.[0]?.url)),
      trigger,
      resolveTrigger: trigger ? currentTrigger : undefined,
      returnFocusFallback: currentTrigger,
    });
    return true;
  }

  clearPreviewClickTimer() {
    clearTimeout(this.previewClickTimer);
    this.previewClickTimer = null;
  }

  setPreviewClickTimer(timer) {
    this.previewClickTimer = timer;
  }
}
