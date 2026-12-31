import {
  IMAGE_GENERATION_TYPE,
  LAYER_SPLIT_TYPE,
  MAX_SPLIT_LAYERS,
  NODE_CONFIG,
  PREVIEW_COLUMNS,
} from './constants.js';
import { apiErrorMessage, errorHandler, localizeGenerationError, responseErrorMessage } from './ErrorHandler.js';
import { escapeHtml } from './utils.js';

const LAYER_BACKGROUNDS = ['transparent', 'opaque'];
const LAYER_BACKGROUND_PROMPTS = {
  transparent: '目标以外的像素必须真正透明，禁止绘制白底、纯色底或棋盘格。',
  opaque: '保留该层所需的原有底色、纹理和环境，填满画幅，输出不透明图像。',
};
const RESOLUTION_LIMITS = {
  '1K': { longSide: 1024, pixelLimit: 1024 * 1024 },
  '2K': { longSide: 2048, pixelLimit: 2048 * 2048 },
  '4K': { longSide: 4096, pixelLimit: 4096 * 4096 },
};
const POLL_BACKOFF_INITIAL = 1000;
const POLL_BACKOFF_MAX = 5000;

export function layerGenerationPrompt(prompt, background) {
  const content = prompt
    .replace('只保留这一层的目标内容，其余像素必须真正透明。禁止绘制白底、纯色底或棋盘格。', '只保留这一层的目标内容。')
    .replace(LAYER_BACKGROUND_PROMPTS.transparent, '')
    .replace(LAYER_BACKGROUND_PROMPTS.opaque, '')
    .trimEnd();
  return `${content}\n${LAYER_BACKGROUND_PROMPTS[background]}`;
}

export function imageNodeHasSource(node, url) {
  return Boolean(url && node?.type === IMAGE_GENERATION_TYPE && (node.data.image === url
    || node.data.results?.some((result) => result?.status === 'success' && result.url === url)));
}

function clampBounds(raw, naturalWidth, naturalHeight) {
  const full = { x: 0, y: 0, width: naturalWidth, height: naturalHeight };
  if (!raw || typeof raw !== 'object') return full;
  let x = Number(raw.x);
  let y = Number(raw.y);
  let width = Number(raw.width);
  let height = Number(raw.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return full;
  // 兼容模型偶尔返回 0–1 归一化坐标的情况
  if (x >= 0 && y >= 0 && width <= 1 && height <= 1 && (x + width) <= 1.01 && (y + height) <= 1.01
    && (naturalWidth > 10 || naturalHeight > 10)) {
    x *= naturalWidth;
    y *= naturalHeight;
    width *= naturalWidth;
    height *= naturalHeight;
  }
  x = Math.max(0, Math.min(naturalWidth - 2, Math.round(x)));
  y = Math.max(0, Math.min(naturalHeight - 2, Math.round(y)));
  width = Math.max(2, Math.min(naturalWidth - x, Math.round(width)));
  height = Math.max(2, Math.min(naturalHeight - y, Math.round(height)));
  return { x, y, width, height };
}

function planPrompt({ manual, count, regions, requirement, width, height }) {
  const scope = manual
    ? `第一张图是原图（${width}×${height} 像素），第二张图标有 ${regions.length} 个编号区域。每个框输出一层，id 与区域编号一致，按编号递增。先结合用户要求识别各框中要保留的内容，红框和编号只是定位标记。`
    : `这是一张 ${width}×${height} 像素的原图。${count ? `必须拆成 ${count} 层。` : `根据画面决定拆成 2–${MAX_SPLIT_LAYERS} 层。`}按从前到后的叠放顺序列出图层。如果实际存在需要独立保存的背景，最后一层为唯一的背景层。为每层返回原图像素坐标 bounds（包含 x、y、width、height，紧贴该元素在原图中的可见区域，背景层如覆盖整图则返回 {"x":0,"y":0,"width":${width},"height":${height}}）。`;
  return `${scope}
用简体中文给每层命名并描述其外观、内容、位置、大小、颜色和遮挡关系。kind 表示图层内容，只能是 foreground 或 background。
为每层单独决定 background（输出画面的透明设置）。完整底图、需要保留底色或环境的场景和填满画幅的区域用 opaque。只有独立人物、文字、物件等需要抠出并叠放时才用 transparent。结合图片和用户要求判断，前景也可以是 opaque。
只返回 JSON 对象，包含 layers 数组。每项包含 id（从 1 开始连续编号）、name、description、kind、background（只能是 transparent 或 opaque）${manual ? '' : '和 bounds（{"x":数字,"y":数字,"width":数字,"height":数字}）'}。
拆分要求：${requirement || '按画面内容拆分'}`;
}

export function parseLayerPlan(text, { manual, count, regions, width = 1024, height = 1024 }) {
  let layers;
  try {
    ({ layers } = JSON.parse(String(text ?? '').trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')));
  } catch {
    throw new Error('视觉模型没有返回可读取的分层方案，请重试');
  }
  const expected = manual ? regions.length : count;
  if (!Array.isArray(layers) || layers.length < (manual ? 1 : 2) || layers.length > MAX_SPLIT_LAYERS
    || (expected && layers.length !== expected)) {
    throw new Error(expected ? `视觉模型返回的图层数与要求的 ${expected} 层不一致，请重试` : `视觉模型需返回 2–${MAX_SPLIT_LAYERS} 个图层，请重试`);
  }
  return layers.map((layer, index) => {
    const name = typeof layer?.name === 'string' ? layer.name.trim() : '';
    const description = typeof layer?.description === 'string' ? layer.description.trim() : '';
    const kind = layer?.kind;
    if (layer?.id !== index + 1 || !name || name.length > 100 || !description || description.length > 1000
      || !['foreground', 'background'].includes(kind)
      || (!manual && kind === 'background' && index !== layers.length - 1)) {
      throw new Error('视觉模型返回的图层编号、描述或前后顺序有误，请重试');
    }
    const background = layer.background;
    if (!LAYER_BACKGROUNDS.includes(background)) throw new Error('视觉模型没有明确每层是否透明，请重试');
    const bounds = manual && regions[index]
      ? clampBounds(regions[index], width, height)
      : clampBounds(layer.bounds, width, height);
    return { id: layer.id, name, description, kind, background, bounds, checked: true, visible: true };
  });
}

function referenceCanvas(image, regions, crop) {
  const bounds = crop ? regions[0] : { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight };
  const scale = Math.min(1, 1536 / Math.max(bounds.width, bounds.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bounds.width * scale));
  canvas.height = Math.max(1, Math.round(bounds.height * scale));
  const brush = canvas.getContext('2d');
  brush.drawImage(image, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, canvas.width, canvas.height);
  if (!crop) {
    const badge = Math.min(canvas.width, canvas.height, Math.max(12, Math.round(Math.max(canvas.width, canvas.height) / 55)));
    const step = badge + 2;
    const placed = [];
    brush.strokeStyle = '#e7000b';
    brush.lineWidth = Math.max(2, badge / 10);
    brush.font = `bold ${Math.round(badge * 0.7)}px sans-serif`;
    brush.textAlign = 'center';
    brush.textBaseline = 'middle';
    for (const { id, x, y, width, height } of regions) {
      const left = x * scale;
      const top = y * scale;
      const limitX = canvas.width - badge;
      const limitY = canvas.height - badge;
      const anchor = { x: Math.min(left, limitX), y: Math.min(top, limitY) };
      let position = anchor;
      let distance = Infinity;
      for (let dy = -regions.length; dy <= regions.length; dy++) {
        for (let dx = -regions.length; dx <= regions.length; dx++) {
          const box = {
            x: Math.max(0, Math.min(limitX, anchor.x + dx * step)),
            y: Math.max(0, Math.min(limitY, anchor.y + dy * step)),
          };
          const offset = (box.x - anchor.x) ** 2 + (box.y - anchor.y) ** 2;
          if (offset >= distance || placed.some((other) => Math.abs(other.x - box.x) < badge && Math.abs(other.y - box.y) < badge)) continue;
          position = box;
          distance = offset;
        }
      }
      brush.strokeRect(left, top, width * scale, height * scale);
      if (position.x !== left || position.y !== top) {
        brush.beginPath();
        brush.moveTo(left, top);
        brush.lineTo(position.x + badge / 2, position.y + badge / 2);
        brush.stroke();
      }
      placed.push({ ...position, id });
    }
    for (const { x, y, id } of placed) {
      brush.fillStyle = '#e7000b';
      brush.fillRect(x, y, badge, badge);
      brush.fillStyle = '#fff';
      brush.fillText(String(id), x + badge / 2, y + badge / 2);
    }
  }
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('无法创建框选参考图'));
  }, 'image/png'));
}

function isFullFrame(bounds, width, height) {
  return bounds.x <= 2 && bounds.y <= 2
    && bounds.width >= width - 4 && bounds.height >= height - 4;
}

export function expandBounds(bounds, imgW, imgH, padRatio = 0.08) {
  const padX = Math.max(8, Math.round(bounds.width * padRatio));
  const padY = Math.max(8, Math.round(bounds.height * padRatio));
  const left = Math.max(0, bounds.x - padX);
  const top = Math.max(0, bounds.y - padY);
  const right = Math.min(imgW, bounds.x + bounds.width + padX);
  const bottom = Math.min(imgH, bounds.y + bounds.height + padY);
  return {
    x: left,
    y: top,
    width: Math.max(2, right - left),
    height: Math.max(2, bottom - top),
  };
}

async function composeLayerToFullCanvas(croppedUrl, cropBounds, fullWidth, fullHeight, targetWidth, targetHeight) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = croppedUrl;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  const sx = targetWidth / fullWidth;
  const sy = targetHeight / fullHeight;
  const dx = Math.round(cropBounds.x * sx);
  const dy = Math.round(cropBounds.y * sy);
  const dw = Math.max(1, Math.round(cropBounds.width * sx));
  const dh = Math.max(1, Math.round(cropBounds.height * sy));
  ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, dx, dy, dw, dh);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('无法合成原位图层'));
  }, 'image/png'));
}

function layerPrompt(split, plan, layer, { cropped = false, hasBoxRef = false } = {}) {
  const output = layer.kind === 'background'
    ? '只生成描述中的背景，移除前景并补全被遮挡的背景。'
    : '保留这一层描述的内容。';
  if (cropped) {
    return `以这张裁剪图为准，保持其画幅和构图。\n目标「${layer.name}」：${layer.description}\n${output}\n保持目标在裁剪画面中的位置、大小、颜色和光影。输出一张 PNG，不添加额外元素。`;
  }
  const reference = hasBoxRef
    ? `第一张参考图是原图，第二张图中的红框 ${layer.id} 仅用于定位。保持与原图相同的画幅。`
    : '第一张参考图是原图，保持与原图相同的画幅。';
  return `${reference}\n整图分层方案：\n${plan.map((item) => `${item.id}. ${item.name}：${item.description}`).join('\n')}\n当前只输出第 ${layer.id} 层「${layer.name}」：${layer.description}。${output}\n保持目标的位置、大小、颜色、光影和清晰度，输出一张 PNG，不添加框线、编号或额外元素。${split.requirement ? `\n用户的拆分要求：${split.requirement}` : ''}`;
}

function computeLayerDimensions(ratioW, ratioH, resolution) {
  const w = Math.max(1, Number(ratioW) || 1);
  const h = Math.max(1, Number(ratioH) || 1);
  const limits = RESOLUTION_LIMITS[resolution] || RESOLUTION_LIMITS['2K'];
  const scale = Math.min(limits.longSide / Math.max(w, h), Math.sqrt(limits.pixelLimit / (w * h)));
  return {
    width: Math.max(16, Math.floor(w * scale / 16) * 16),
    height: Math.max(16, Math.floor(h * scale / 16) * 16),
  };
}

function nextFreeY(nodes, { x, y, w, h }) {
  const column = nodes.filter((item) => item.x < x + w + 32 && item.x + item.w + 32 > x);
  for (const item of column.sort((a, b) => a.y - b.y)) {
    if (item.y >= y + h + 36) break;
    if (item.y + item.h + 36 > y) y = item.y + item.h + 36;
  }
  return y;
}

function waitAbortable(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('已停止', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class LayerSplitController {
  constructor(nodeManager) {
    this.nm = nodeManager;
    this.runs = new Map();
    this.retryRuns = new Map();
  }

  resolveVisionCandidates() {
    const candidates = [];
    const seen = new Set();
    const add = (platformId, model) => {
      if (!platformId || !model) return;
      const key = `${platformId}::${model}`;
      if (seen.has(key)) return;
      const models = this.nm.platforms.platformModels(platformId, 'text');
      if (!models.includes(model)) return;
      if (this.nm.textConfigError({ platformId, model })) return;
      seen.add(key);
      candidates.push({ platformId, model });
    };
    const priority = this.nm.modelPreferences?.priority;
    if (Array.isArray(priority)) {
      for (const entry of priority) add(entry?.platformId, entry?.modelId);
    }
    for (const platform of this.nm.platforms.platformsForKind('text')) {
      for (const model of this.nm.platforms.platformModels(platform.id, 'text')) {
        add(platform.id, model);
      }
    }
    return candidates;
  }

  async open(node, source, trigger) {
    try {
      const { openLayerSplitEditor } = await import('./LayerSplitEditor.js');
      if (this.nm.nodes.get(node.id) !== node || document.querySelector('.layer-split-editor[open]')) return;
      if (this.nm.annotationSource(node)?.url !== source.url) return;
      if (this.nm.apiSettings.pending) throw new Error('正在读取模型配置，请稍后重试');
      openLayerSplitEditor({
        url: source.url,
        icon: (name) => this.nm.inlineIcon(name),
        resolver: this.nm.platforms,
        defaults: { image: this.nm.getNewNodeSettings('image') },
        onAnalyze: (params, image, signal) => this.analyze({ ...params, sourceUrl: source.url, image, signal }),
        onExecute: (payload, image) => this.execute({ sourceNode: node, sourceUrl: source.url, image, ...payload }),
        onClose: () => {
          this.nm.updateFloatingToolbar();
          if (this.nm.selectedId === node.id) trigger?.focus({ preventScroll: true });
        },
      });
    } catch (error) {
      errorHandler.show(error.message || '拆分图层面板打开失败');
    }
  }

  async openExisting(nodeId) {
    const splitNode = this.nm.nodes.get(nodeId);
    const split = splitNode?.data?.layerSplit;
    if (!splitNode || splitNode.type !== LAYER_SPLIT_TYPE || !split) return;
    try {
      const { openLayerSplitEditor } = await import('./LayerSplitEditor.js');
      if (document.querySelector('.layer-split-editor[open]')) return;
      if (this.nm.apiSettings.pending) throw new Error('正在读取模型配置，请稍后重试');
      const incoming = this.nm.state.connectionManager
        .getIncomingSources(nodeId)
        .find((candidate) => candidate.type === IMAGE_GENERATION_TYPE);
      const sourceUrl = incoming ? (this.nm.annotationSource(incoming)?.url || split.sourceUrl) : split.sourceUrl;
      if (!sourceUrl) throw new Error('找不到原图，请先重新连接原图节点');
      openLayerSplitEditor({
        url: sourceUrl,
        icon: (name) => this.nm.inlineIcon(name),
        resolver: this.nm.platforms,
        defaults: { image: split.generation?.platformId ? split.generation : this.nm.getNewNodeSettings('image') },
        initialState: {
          manual: Boolean(split.manual),
          count: Number(split.count) || 0,
          requirement: split.requirement || '',
          boundary: split.boundary || (split.crop ? 'crop' : 'original'),
          crop: Boolean(split.crop),
          resolution: split.resolution || '2K',
          generation: split.generation,
          layers: Array.isArray(split.plan) ? split.plan.map((item) => ({
            ...item,
            checked: item.checked !== false,
            visible: item.visible !== false,
            bounds: item.bounds ? { ...item.bounds } : { x: 0, y: 0, width: split.width || 1024, height: split.height || 1024 },
          })) : [],
        },
        onAnalyze: (params, image, signal) => this.analyze({ ...params, sourceUrl, image, signal }),
        onExecute: (payload, image) => this.execute({
          existingNodeId: nodeId,
          sourceNode: incoming || null,
          sourceUrl,
          image,
          ...payload,
        }),
        onClose: () => {
          this.nm.updateFloatingToolbar();
        },
      });
    } catch (error) {
      errorHandler.show(error.message || '拆分图层面板打开失败');
    }
  }

  async saveReference(image, regions, crop, signal) {
    const blob = await referenceCanvas(image, regions, crop);
    signal?.throwIfAborted();
    const url = await this.nm.state.persistAsset(blob, 'input', 'layer-split-reference.png');
    signal?.throwIfAborted();
    if (!url) throw new Error('框选参考图保存失败，请重试');
    return url;
  }

  async analyze({ sourceUrl, image, manual, count, regions, requirement, signal }) {
    const candidates = this.resolveVisionCandidates();
    if (!candidates.length) {
      throw new Error('请先在设置的“偏好 → 模型优先级”或“供应商”中配置可用的文本模型');
    }
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    let imageUrls = [sourceUrl];
    if (manual) {
      const regionMap = await this.saveReference(image, regions, false, signal);
      imageUrls = [sourceUrl, regionMap];
    }
    const prompt = planPrompt({ manual, count, regions, requirement, width, height });
    let lastError = null;
    for (const candidate of candidates) {
      signal?.throwIfAborted();
      try {
        const response = await fetch('/api/generate/text', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            projectId: this.nm.state.projectId,
            platformId: candidate.platformId,
            model: candidate.model,
            prompt,
            imageUrls,
          }),
        });
        if (!response.ok) {
          lastError = new Error(await responseErrorMessage(response, '图片分析失败，请重试'));
          continue;
        }
        const payload = await response.json();
        signal?.throwIfAborted();
        return parseLayerPlan(payload.text, { manual, count, regions, width, height });
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError || new Error('图片分析失败，请重试');
  }

  execute({ existingNodeId, sourceNode, sourceUrl, image, manual, count, requirement, layers, boundary, crop, generation, resolution }) {
    const selected = layers.filter((layer) => layer.checked !== false);
    if (!selected.length) throw new Error('请至少勾选一个分层元素');
    const configError = this.nm.generationConfigError(generation);
    if (configError) throw new Error(configError);
    const { state } = this.nm;
    let splitNode = existingNodeId != null ? this.nm.nodes.get(existingNodeId) : null;
    const width = image?.naturalWidth || splitNode?.data?.layerSplit?.width || 1024;
    const height = image?.naturalHeight || splitNode?.data?.layerSplit?.height || 1024;
    const normalizedPlan = layers.map((layer, index) => ({
      id: index + 1,
      name: layer.name,
      description: layer.description,
      kind: layer.kind,
      background: layer.background,
      bounds: clampBounds(layer.bounds, width, height),
      checked: layer.checked !== false,
      visible: layer.visible !== false,
    }));

    state.beginHistoryBatch?.();
    let previewNode;
    try {
      if (!splitNode) {
        if (!sourceNode || this.nm.nodes.get(sourceNode.id) !== sourceNode) {
          throw new Error('原图片节点已不存在');
        }
        const { w, h } = NODE_CONFIG[LAYER_SPLIT_TYPE];
        const x = sourceNode.x + sourceNode.w + 80;
        const y = nextFreeY([...this.nm.nodes.values()], { x, y: sourceNode.y + (sourceNode.h - h) / 2, w, h });
        const id = this.nm.createNode(LAYER_SPLIT_TYPE, x, y, { history: false, select: false });
        splitNode = this.nm.nodes.get(id);
        if (!state.connectionManager.createConnection(sourceNode.id, id, false)) {
          this.nm.removeNodeRecord(splitNode);
          throw new Error('无法连接原图与拆分图层节点');
        }
        this.nm.inheritCollectionMembership(sourceNode.id, [id]);
      }

      const resolvedBoundary = boundary || (crop ? 'crop' : 'original');
      const splitData = {
        manual: Boolean(manual),
        count: Number(count) || 0,
        requirement: requirement || '',
        boundary: resolvedBoundary,
        crop: resolvedBoundary === 'crop',
        resolution: resolution || '2K',
        generation: { ...generation },
        sourceUrl,
        sourceNodeId: sourceNode?.id ?? splitNode.data?.layerSplit?.sourceNodeId ?? null,
        width,
        height,
        plan: normalizedPlan,
        status: 'generating',
        totalCount: selected.length,
        completedCount: 0,
        failedCount: 0,
        error: '',
      };
      splitNode.data.layerSplit = splitData;

      // 每次执行拆分都新创建一个预览节点，不追加到之前的预览节点
      const previewCfg = NODE_CONFIG.preview;
      const previewX = splitNode.x + splitNode.w + 88;
      const previewY = nextFreeY([...this.nm.nodes.values()], {
        x: previewX,
        y: splitNode.y + (splitNode.h - previewCfg.h) / 2,
        w: previewCfg.w,
        h: previewCfg.h,
      });
      previewNode = this.nm.createNodeFromSnapshot({
        type: 'preview',
        w: previewCfg.w,
        h: previewCfg.h,
        minW: 300,
        minH: previewCfg.h,
        data: { columns: PREVIEW_COLUMNS, images: [], receivedBatches: [] },
      }, previewX, previewY);
      if (!state.connectionManager.createConnection(splitNode.id, previewNode.id, false)) {
        this.nm.removeNodeRecord(previewNode);
        throw new Error('无法连接拆分图层节点与预览节点');
      }
      this.nm.inheritCollectionMembership(splitNode.id, [previewNode.id]);
      this.nm.selectNode(previewNode.id);
      state.connectionManager.redraw();
      this.nm.requestMinimapRender();
    } finally {
      state.endHistoryBatch?.();
    }

    void this.runSplitBatch(splitNode.id, previewNode.id, image);
  }

  async runSplitBatch(splitNodeId, previewNodeId, sourceImage) {
    const nm = this.nm;
    const { state } = nm;
    const splitNode = nm.nodes.get(splitNodeId);
    const previewNode = nm.nodes.get(previewNodeId);
    const split = splitNode?.data?.layerSplit;
    if (!splitNode || !previewNode || !split) return;

    this.cancel(splitNodeId);
    const controller = new AbortController();
    const { signal } = controller;
    const run = { node: splitNode, controller };
    this.runs.set(splitNodeId, run);
    nm.refreshNode(splitNode);

    const active = () => !signal.aborted && nm.nodes.get(splitNodeId) === splitNode && nm.nodes.get(previewNodeId) === previewNode;
    const selectedLayers = split.plan.filter((layer) => layer.checked !== false);
    const batchId = `layer-split-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = Date.now();

    let image = sourceImage?.complete && sourceImage.naturalWidth > 0 ? sourceImage : null;
    if (!image) {
      try {
        image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = split.sourceUrl;
        await image.decode();
      } catch {
        if (!active()) return;
        split.status = 'error';
        split.error = '原图载入失败，请双击查看详情后重试';
        nm.refreshNode(splitNode);
        return;
      }
    }
    if (!active()) return;

    // 先把本批勾选图层的生成中占位格写入新建的预览节点
    const entries = selectedLayers.map((layer, index) => {
      const ratioW = split.crop ? layer.bounds.width : split.width;
      const ratioH = split.crop ? layer.bounds.height : split.height;
      const dims = computeLayerDimensions(ratioW, ratioH, split.resolution);
      return {
        layer,
        index,
        imageId: `${batchId}-${index}`,
        width: dims.width,
        height: dims.height,
      };
    });

    previewNode.data.images = entries.map((entry) => {
      const boundary = split.boundary || (split.crop ? 'crop' : 'original');
      return {
        id: entry.imageId,
        batchId,
        status: 'generating',
        url: '',
        width: entry.width,
        height: entry.height,
        elapsed: 0,
        layerName: entry.layer.name,
        layerSplitRetry: {
          splitNodeId,
          layer: { ...entry.layer, bounds: { ...entry.layer.bounds } },
          boundary,
          resolution: split.resolution,
          generation: { ...split.generation },
          sourceUrl: split.sourceUrl,
          width: split.width,
          height: split.height,
          requirement: split.requirement || '',
          plan: split.plan.map((item) => ({ ...item, bounds: { ...item.bounds } })),
          targetWidth: entry.width,
          targetHeight: entry.height,
        },
      };
    });
    nm.fitPreviewSize?.(previewNode);
    nm.refreshNode(previewNode);
    void state.saveProject?.(true);

    // 定时刷新耗时显示
    const ticker = setInterval(() => {
      if (!active()) {
        clearInterval(ticker);
        return;
      }
      const elapsed = Math.max(0, (Date.now() - startedAt) / 1000);
      let hasPending = false;
      for (const item of previewNode.data.images || []) {
        if (item.status === 'generating') {
          item.elapsed = elapsed;
          hasPending = true;
        }
      }
      if (!hasPending) {
        clearInterval(ticker);
        return;
      }
      nm.updateGenerationElapsed(splitNode, batchId, [previewNodeId], elapsed);
    }, 500);

    const runOneLayer = async (entry) => {
      const { layer, imageId, width, height } = entry;
      const boundary = split.boundary || (split.crop ? 'crop' : 'original');
      const retryBase = {
        splitNodeId,
        layer: { ...layer, bounds: { ...layer.bounds } },
        boundary,
        resolution: split.resolution,
        generation: { ...split.generation },
        sourceUrl: split.sourceUrl,
        width: split.width,
        height: split.height,
        requirement: split.requirement || '',
        plan: split.plan.map((item) => ({ ...item, bounds: { ...item.bounds } })),
        targetWidth: width,
        targetHeight: height,
      };
      try {
        const prepared = await this.prepareLayerJob({
          image,
          layer,
          boundary,
          resolution: split.resolution,
          generation: split.generation,
          sourceUrl: split.sourceUrl,
          fullWidth: split.width,
          fullHeight: split.height,
          targetWidth: width,
          targetHeight: height,
          requirement: split.requirement || '',
          plan: split.plan,
          signal,
        });
        if (!active()) return;
        const target = (previewNode.data.images || []).find((item) => item.id === imageId);
        if (target) {
          target.layerSplitJob = { ...retryBase, ...prepared, batchId, startedAt };
          void state.saveProject?.(true);
        }
        const result = await this.finishLayerJob({ ...retryBase, ...prepared, startedAt, signal, create: true });
        if (!active()) return;
        if (target) {
          delete target.layerSplitJob;
          delete target.layerSplitRetry;
          Object.assign(target, result);
        }
        split.completedCount += 1;
        nm.refreshNode(previewNode);
        nm.refreshNode(splitNode);
      } catch (error) {
        if (error?.name === 'AbortError' || signal.aborted || !active()) return;
        const message = localizeGenerationError(error?.message || String(error || '图层生成失败'));
        split.failedCount += 1;
        split.error = `${layer.name}：${message}`;
        const target = (previewNode.data.images || []).find((item) => item.id === imageId);
        if (target) {
          delete target.layerSplitJob;
          Object.assign(target, {
            status: 'error',
            error: message,
            layerSplitRetry: retryBase,
          });
        }
        nm.refreshNode(previewNode);
        nm.refreshNode(splitNode);
      }
    };

    try {
      await Promise.all(entries.map((entry) => runOneLayer(entry)));
      if (!active()) return;
      this.syncSplitNodeStatus(splitNode, previewNode, true);
      nm.scheduleHistory();
      void state.saveProject?.(true);
    } finally {
      clearInterval(ticker);
      if (this.runs.get(splitNodeId) === run) this.runs.delete(splitNodeId);
    }
  }

  syncSplitNodeStatus(splitNode, previewNode, notify = false) {
    const split = splitNode?.data?.layerSplit;
    if (!split) return;
    const images = Array.isArray(previewNode?.data?.images) ? previewNode.data.images : [];
    const pending = images.filter((item) => item.status === 'generating').length;
    const succeeded = images.filter((item) => item.status === 'success').length;
    const failed = images.filter((item) => item.status === 'error').length;
    split.completedCount = succeeded;
    split.failedCount = failed;
    if (pending > 0) {
      split.status = 'generating';
    } else if (failed > 0 && succeeded === 0) {
      split.status = 'error';
      if (notify) errorHandler.show(split.error || '图层拆分失败，可在预览卡片中点击重试');
    } else if (failed > 0) {
      split.status = 'ready';
      if (notify) errorHandler.show(`已完成 ${succeeded}/${split.totalCount} 层，${failed} 层生成失败，可在预览卡片中单独重试`);
    } else {
      split.status = 'ready';
      split.error = '';
    }
    this.nm.refreshNode(splitNode);
    if (previewNode) this.nm.refreshNode(previewNode);
  }

  async prepareLayerJob({
    image,
    layer,
    boundary,
    resolution,
    sourceUrl,
    fullWidth,
    fullHeight,
    targetWidth,
    targetHeight,
    requirement,
    plan,
    signal,
  }) {
    const useCropCompose = boundary === 'crop-compose'
      && layer.kind !== 'background'
      && !isFullFrame(layer.bounds, fullWidth, fullHeight);

    let referenceImages;
    let hasBoxRef = false;
    let requestWidth = targetWidth;
    let requestHeight = targetHeight;
    let composeBounds = null;
    if (boundary === 'crop') {
      const croppedUrl = await this.saveReference(image, [layer.bounds], true, signal);
      referenceImages = [croppedUrl];
    } else if (useCropCompose) {
      composeBounds = expandBounds(layer.bounds, fullWidth, fullHeight);
      const croppedUrl = await this.saveReference(image, [composeBounds], true, signal);
      referenceImages = [croppedUrl];
      const cropDims = computeLayerDimensions(composeBounds.width, composeBounds.height, resolution);
      requestWidth = cropDims.width;
      requestHeight = cropDims.height;
    } else if (layer.kind === 'background' && isFullFrame(layer.bounds, fullWidth, fullHeight)) {
      referenceImages = [sourceUrl];
    } else {
      const boxUrl = await this.saveReference(image, [{ ...layer.bounds, id: layer.id }], false, signal);
      referenceImages = [sourceUrl, boxUrl];
      hasBoxRef = true;
    }

    const prompt = layerGenerationPrompt(
      layerPrompt({ requirement }, plan, layer, { cropped: boundary === 'crop' || useCropCompose, hasBoxRef }),
      layer.background,
    );
    const jobId = crypto.randomUUID?.() || `ls-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return {
      jobId,
      referenceImages,
      requestWidth,
      requestHeight,
      useCropCompose,
      composeBounds,
      prompt,
    };
  }

  async finishLayerJob({
    jobId,
    layer,
    generation,
    sourceUrl,
    width: fullWidth,
    height: fullHeight,
    targetWidth,
    targetHeight,
    requestWidth,
    requestHeight,
    useCropCompose,
    composeBounds,
    referenceImages,
    prompt,
    startedAt,
    signal,
    create = true,
  }) {
    const nm = this.nm;
    const { state } = nm;
    const resultImage = await this.submitAndPollImageJob(jobId, create ? {
      projectId: state.projectId,
      platformId: generation.platformId,
      model: generation.model,
      prompt,
      count: 1,
      width: requestWidth,
      height: requestHeight,
      quality: '自动',
      background: layer.background,
      layerOutput: layer.kind,
      referenceImages,
    } : null, signal, create);

    let finalUrl = state.persistImageUrl
      ? await state.persistImageUrl(resultImage.url, 'output')
      : resultImage.url;
    let finalWidth = Math.max(1, Number(resultImage.width) || requestWidth);
    let finalHeight = Math.max(1, Number(resultImage.height) || requestHeight);
    if (useCropCompose && composeBounds) {
      const composedBlob = await composeLayerToFullCanvas(finalUrl, composeBounds, fullWidth, fullHeight, targetWidth, targetHeight);
      signal.throwIfAborted();
      const composedUrl = await state.persistAsset(composedBlob, 'output', `layer-${layer.id}.png`);
      if (!composedUrl) throw new Error('合成原位图层保存失败');
      finalUrl = composedUrl;
      finalWidth = targetWidth;
      finalHeight = targetHeight;
    }

    const elapsed = Math.max(0, Number(resultImage.elapsed) || (Date.now() - startedAt) / 1000);
    const platformName = nm.platformById(generation.platformId)?.name || '';
    return {
      status: 'success',
      error: '',
      url: finalUrl,
      width: finalWidth,
      height: finalHeight,
      elapsed,
      receivedAt: Date.now(),
      meta: {
        createdAt: Date.now(),
        status: 'success',
        platform: platformName,
        platformId: generation.platformId,
        nodeType: LAYER_SPLIT_TYPE,
        model: generation.model,
        prompt,
        layerName: layer.name,
        refs: useCropCompose
          ? [{ url: sourceUrl, name: '原图' }, ...referenceImages.map((url) => ({ url, name: '裁剪区域' }))]
          : referenceImages.map((url, idx) => ({ url, name: idx === 0 ? '原图' : `定位框 ${layer.id}` })),
        runMs: Math.round(elapsed * 1000),
      },
    };
  }

  resumeGenerations() {
    for (const node of this.nm.nodes.values()) {
      if (node.type !== 'preview' || !Array.isArray(node.data?.images)) continue;
      let dirty = false;
      for (const item of node.data.images) {
        if (item?.status !== 'generating') continue;
        if (item.layerSplitJob?.jobId) {
          void this.resumePreviewImage(node.id, item.id);
        } else if (item.layerSplitRetry) {
          item.status = 'error';
          item.error = '任务尚未提交成功，请点击重试';
          dirty = true;
        }
      }
      if (dirty) this.nm.refreshNode(node);
    }
  }

  async resumePreviewImage(previewNodeId, imageId) {
    const nm = this.nm;
    const { state } = nm;
    const previewNode = nm.nodes.get(previewNodeId);
    const target = (previewNode?.data?.images || []).find((item) => String(item.id) === String(imageId));
    const job = target?.layerSplitJob;
    if (!previewNode || !target || !job?.jobId) return;

    const retryKey = `${previewNodeId}:${imageId}`;
    if (this.retryRuns.has(retryKey)) return;
    const controller = new AbortController();
    const { signal } = controller;
    this.retryRuns.set(retryKey, controller);

    const startedAt = Number(job.startedAt) || Date.now();
    const batchId = target.batchId || job.batchId || '';
    const splitNode = job.splitNodeId != null ? nm.nodes.get(job.splitNodeId) : null;
    if (splitNode?.data?.layerSplit) {
      splitNode.data.layerSplit.status = 'generating';
      nm.refreshNode(splitNode);
    }

    const ticker = setInterval(() => {
      if (signal.aborted || nm.nodes.get(previewNodeId) !== previewNode || target.status !== 'generating') {
        clearInterval(ticker);
        return;
      }
      const elapsed = Math.max(0, (Date.now() - startedAt) / 1000);
      target.elapsed = elapsed;
      nm.updateGenerationElapsed(previewNode, batchId, [previewNodeId], elapsed);
    }, 500);

    try {
      const result = await this.finishLayerJob({ ...job, startedAt, signal, create: false });
      if (signal.aborted || nm.nodes.get(previewNodeId) !== previewNode) return;
      delete target.layerSplitJob;
      delete target.layerSplitRetry;
      Object.assign(target, result);
      if (splitNode) this.syncSplitNodeStatus(splitNode, previewNode, false);
      else nm.refreshNode(previewNode);
      nm.scheduleHistory();
      void state.saveProject?.(true);
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted || nm.nodes.get(previewNodeId) !== previewNode) return;
      const message = localizeGenerationError(error?.message || String(error || '图层生成失败'));
      delete target.layerSplitJob;
      target.status = 'error';
      target.error = message;
      target.layerSplitRetry = {
        splitNodeId: job.splitNodeId,
        layer: job.layer,
        boundary: job.boundary,
        resolution: job.resolution,
        generation: job.generation,
        sourceUrl: job.sourceUrl,
        width: job.width,
        height: job.height,
        requirement: job.requirement,
        plan: job.plan,
        targetWidth: job.targetWidth,
        targetHeight: job.targetHeight,
      };
      if (splitNode) this.syncSplitNodeStatus(splitNode, previewNode, false);
      else nm.refreshNode(previewNode);
      void state.saveProject?.(true);
    } finally {
      clearInterval(ticker);
      if (this.retryRuns.get(retryKey) === controller) this.retryRuns.delete(retryKey);
    }
  }

  async retryPreviewImage(previewNodeId, imageId) {
    const nm = this.nm;
    const { state } = nm;
    const previewNode = nm.nodes.get(previewNodeId);
    const target = (previewNode?.data?.images || []).find((item) => String(item.id) === String(imageId));
    const retry = target?.layerSplitRetry;
    if (!previewNode || !target || !retry || target.status === 'generating') return;
    const configError = nm.generationConfigError(retry.generation);
    if (configError) {
      errorHandler.show(configError);
      return;
    }

    const retryKey = `${previewNodeId}:${imageId}`;
    this.retryRuns.get(retryKey)?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    this.retryRuns.set(retryKey, controller);

    const batchId = `layer-retry-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const startedAt = Date.now();
    target.status = 'generating';
    target.error = '';
    target.batchId = batchId;
    target.elapsed = 0;
    nm.refreshNode(previewNode);

    const ticker = setInterval(() => {
      if (signal.aborted || nm.nodes.get(previewNodeId) !== previewNode || target.status !== 'generating') {
        clearInterval(ticker);
        return;
      }
      const elapsed = Math.max(0, (Date.now() - startedAt) / 1000);
      target.elapsed = elapsed;
      nm.updateGenerationElapsed(previewNode, batchId, [previewNodeId], elapsed);
    }, 500);

    try {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.src = retry.sourceUrl;
      await image.decode();
      signal.throwIfAborted();

      const prepared = await this.prepareLayerJob({
        image,
        layer: retry.layer,
        boundary: retry.boundary,
        resolution: retry.resolution,
        sourceUrl: retry.sourceUrl,
        fullWidth: retry.width,
        fullHeight: retry.height,
        targetWidth: retry.targetWidth,
        targetHeight: retry.targetHeight,
        requirement: retry.requirement,
        plan: retry.plan,
        signal,
      });
      if (signal.aborted || nm.nodes.get(previewNodeId) !== previewNode) return;
      target.layerSplitJob = { ...retry, ...prepared, batchId, startedAt };
      void state.saveProject?.(true);

      const result = await this.finishLayerJob({ ...retry, ...prepared, startedAt, signal, create: true });
      if (signal.aborted || nm.nodes.get(previewNodeId) !== previewNode) return;

      delete target.layerSplitJob;
      delete target.layerSplitRetry;
      Object.assign(target, result);
      const splitNode = retry.splitNodeId != null ? nm.nodes.get(retry.splitNodeId) : null;
      if (splitNode) this.syncSplitNodeStatus(splitNode, previewNode, false);
      else nm.refreshNode(previewNode);
      nm.scheduleHistory();
      void state.saveProject?.(true);
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted || nm.nodes.get(previewNodeId) !== previewNode) return;
      const message = localizeGenerationError(error?.message || String(error || '图层生成失败'));
      delete target.layerSplitJob;
      target.status = 'error';
      target.error = message;
      nm.refreshNode(previewNode);
      errorHandler.show(`${retry.layer.name}：${message}`);
      void state.saveProject?.(true);
    } finally {
      clearInterval(ticker);
      if (this.retryRuns.get(retryKey) === controller) this.retryRuns.delete(retryKey);
    }
  }

  async submitAndPollImageJob(jobId, request, signal, create = true) {
    let createJob = create;
    let backoff = POLL_BACKOFF_INITIAL;
    const url = `/api/generate/image/jobs/${encodeURIComponent(jobId)}`;
    while (!signal.aborted) {
      let response;
      let payload;
      try {
        response = await fetch(url, {
          method: createJob ? 'POST' : 'GET',
          headers: createJob ? { 'Content-Type': 'application/json' } : undefined,
          signal,
          body: createJob ? JSON.stringify(request) : undefined,
        });
        if (response.ok) payload = await response.json();
      } catch (error) {
        if (!(error instanceof TypeError) || signal.aborted) throw error;
        await waitAbortable(backoff, signal);
        backoff = Math.min(backoff * 2, POLL_BACKOFF_MAX);
        continue;
      }
      if ([408, 502, 503, 504].includes(response.status)) {
        await waitAbortable(backoff, signal);
        backoff = Math.min(backoff * 2, POLL_BACKOFF_MAX);
        continue;
      }
      if (response.status === 404 && !createJob) {
        throw new Error('生成任务不存在，请点击重试');
      }
      if (!response.ok) {
        throw new Error(await responseErrorMessage(response, `图片生成请求失败（HTTP ${response.status}）`));
      }
      if (signal.aborted) throw new DOMException('已停止', 'AbortError');
      if (!payload || typeof payload !== 'object') throw new Error('图片生成响应无效');
      if (payload.status === 'generating') {
        createJob = false;
        await waitAbortable(backoff, signal);
        backoff = Math.min(backoff * 2, POLL_BACKOFF_MAX);
        continue;
      }
      if (payload.status === 'success' && Array.isArray(payload.images) && payload.images[0]?.url) {
        return payload.images[0];
      }
      throw new Error(apiErrorMessage(payload, '图片生成响应无效'));
    }
    throw new DOMException('已停止', 'AbortError');
  }

  render(node) {
    const split = node.data.layerSplit;
    const running = this.runs.get(node.id)?.node === node
      || [...this.retryRuns.keys()].some((key) => {
        const [previewId] = key.split(':');
        const preview = this.nm.nodes.get(Number(previewId));
        return preview?.data?.images?.some((item) => item.layerSplitJob?.splitNodeId === node.id && item.status === 'generating');
      });
    const generating = split?.status === 'generating' && running;
    const total = Number(split?.totalCount) || (Array.isArray(split?.plan) ? split.plan.filter((l) => l.checked !== false).length : 0);
    const completed = Number(split?.completedCount) || 0;
    const failed = Number(split?.failedCount) || 0;
    let status;
    if (generating) {
      status = `正在拆分 ${completed}/${total}`;
    } else if (split?.status === 'ready') {
      status = failed > 0 ? `已拆分 ${completed}/${total} 层（${failed} 失败）` : `已拆分为 ${completed || total} 层`;
    } else if (split?.status === 'generating') {
      status = '拆分任务已中断';
    } else {
      status = split?.error || '待拆分';
    }
    return `<div class="canvas-layer-split">
      <div class="canvas-layer-split-header">
        <span class="canvas-layer-split-icon">${this.nm.inlineIcon('layer-split')}</span>
        <strong class="canvas-layer-split-title">拆分图层</strong>
      </div>
      <div class="canvas-layer-split-state">
        ${generating ? '<span class="canvas-layer-split-spinner" aria-hidden="true"></span>' : ''}
        <span role="status" title="${escapeHtml(status)}">${escapeHtml(status)}</span>
      </div>
      <span class="canvas-layer-split-hint">双击查看详情</span>
    </div>`;
  }

  cancel(id) {
    this.runs.get(id)?.controller.abort();
    this.runs.delete(id);
  }

  reset() {
    for (const id of this.runs.keys()) this.cancel(id);
    for (const controller of this.retryRuns.values()) controller.abort();
    this.retryRuns.clear();
  }
}
