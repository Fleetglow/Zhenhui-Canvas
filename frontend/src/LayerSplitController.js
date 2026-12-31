import { IMAGE_GENERATION_TYPE, LAYER_SPLIT_TYPE, MAX_SPLIT_LAYERS, NODE_CONFIG } from './constants.js';
import { errorHandler, responseErrorMessage } from './ErrorHandler.js';
import { escapeHtml } from './utils.js';

const LAYER_BACKGROUNDS = ['transparent', 'opaque'];
const LAYER_BACKGROUND_PROMPTS = {
  transparent: '目标以外的像素必须真正透明，禁止绘制白底、纯色底或棋盘格。',
  opaque: '保留该层所需的原有底色、纹理和环境，填满画幅，输出不透明图像。',
};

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

function planPrompt({ manual, crop, count, regions, requirement }) {
  let scope;
  if (crop) {
    scope = `你收到 ${regions.length} 张裁剪图，第 N 张对应区域 N。按图片顺序为每个区域输出一层。只描述该张图内需要保留的内容，以及它在该张图内的位置、大小、颜色和光影。仅应用明确针对该区域的要求及适用于所有区域的要求。每层的 name 和 description 只写本区域的生成指令，避免提到其他区域或框外内容。`;
  } else if (manual) {
    scope = `第一张图是原图，第二张图标有 ${regions.length} 个编号区域。每个框输出一层，id 与区域编号一致，按编号递增。先结合用户要求识别各框中要保留的内容，红框和编号只是定位标记。`;
  } else {
    scope = `${count ? `必须拆成 ${count} 层。` : `根据画面决定拆成 2–${MAX_SPLIT_LAYERS} 层。`}按从前到后的叠放顺序列出图层。如果实际存在需要独立保存的背景，最后一层为唯一的背景层。`;
  }
  return `${scope}
用简体中文给每层命名并描述其内容、位置、大小和颜色。kind 表示图层内容，只能是 foreground 或 background。
为每层单独决定 background（输出画面的透明设置）。完整底图、需要保留底色或环境的场景和填满画幅的区域用 opaque。只有独立人物、文字、物件等需要抠出并叠放时才用 transparent。结合图片和用户要求判断，前景也可以是 opaque。
只返回 JSON 对象，包含 layers 数组。每项包含 id（从 1 开始连续编号）、name、description、kind 和 background（只能是 transparent 或 opaque）。
拆分要求：${requirement || (crop ? '按各张裁剪图的内容拆分' : '按画面内容拆分')}`;
}

export function parseLayerPlan(text, { manual, count, regions }) {
  let layers;
  try {
    ({ layers } = JSON.parse(String(text ?? '').trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')));
  } catch {
    throw new Error('视觉模型没有返回可读取的分层方案，请重试');
  }
  const expected = manual ? regions.length : count;
  if (!Array.isArray(layers) || layers.length < (manual ? 1 : 2) || layers.length > MAX_SPLIT_LAYERS
    || (expected && layers.length !== expected)) {
    throw new Error(expected ? `视觉模型返回的图层数与要求的 ${expected} 层不一致，请重试` : '视觉模型需返回 2–8 个图层，请重试');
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
    return { id: layer.id, name, description, kind, background };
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
      // 在框角附近给每个编号留出独立位置，再画引线指回所属的框。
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

function layerPrompt(split, plan, layer) {
  const output = layer.kind === 'background'
    ? '只生成描述中的背景，移除前景并补全被遮挡的背景。'
    : '保留这一层描述的内容。';
  if (split.crop) {
    return `以这张裁剪图为准，保持其画幅和构图。\n目标「${layer.name}」：${layer.description}\n${output}\n保持目标在裁剪画面中的位置、大小、颜色和光影。输出一张 PNG，不添加额外元素。`;
  }
  const reference = split.manual
    ? `第一张参考图是原图，第二张图中的红框 ${layer.id} 仅用于定位。保持与原图相同的画幅。`
    : '第一张参考图是原图，保持与原图相同的画幅。';
  return `${reference}\n整图分层方案：\n${plan.map((item) => `${item.id}. ${item.name}：${item.description}`).join('\n')}\n当前只输出第 ${layer.id} 层「${layer.name}」：${layer.description}。${output}\n保持目标的位置、大小、颜色、光影和清晰度，输出一张 PNG，不添加框线、编号或额外元素。${split.requirement ? `\n用户的拆分要求：${split.requirement}` : ''}`;
}

function nextFreeY(nodes, { x, y, w, h }) {
  const column = nodes.filter((item) => item.x < x + w + 32 && item.x + item.w + 32 > x);
  for (const item of column.sort((a, b) => a.y - b.y)) {
    if (item.y >= y + h + 36) break;
    if (item.y + item.h + 36 > y) y = item.y + item.h + 36;
  }
  return y;
}

export class LayerSplitController {
  constructor(nodeManager) {
    this.nm = nodeManager;
    this.runs = new Map();
  }

  async open(node, source, trigger) {
    try {
      const { openLayerSplitEditor } = await import('./LayerSplitEditor.js');
      if (this.nm.nodes.get(node.id) !== node || this.nm.selectedId !== node.id || document.querySelector('.layer-split-editor[open]')) return;
      if (this.nm.annotationSource(node)?.url !== source.url) return;
      if (this.nm.apiSettings.pending) throw new Error('正在读取模型配置，请稍后重试');
      openLayerSplitEditor({
        url: source.url,
        icon: (name) => this.nm.inlineIcon(name),
        resolver: this.nm.platforms,
        defaults: { text: this.nm.getNewNodeSettings('text'), image: this.nm.getNewNodeSettings('image') },
        onStart: (settings, image) => this.start(node, source.url, settings, image),
        onClose: () => {
          this.nm.updateFloatingToolbar();
          if (this.nm.selectedId === node.id) trigger?.focus({ preventScroll: true });
        },
      });
    } catch (error) {
      errorHandler.show(error.message || '拆分图层面板打开失败');
    }
  }

  start(source, sourceUrl, settings, image) {
    const { state } = this.nm;
    if (this.nm.nodes.get(source.id) !== source) throw new Error('原图片节点已不存在');
    const configError = this.nm.textConfigError(settings.vision) || this.nm.generationConfigError(settings.generation);
    if (configError) throw new Error(configError);
    state.beginHistoryBatch?.();
    let node;
    try {
      const { w, h } = NODE_CONFIG[LAYER_SPLIT_TYPE];
      const x = source.x + source.w + 80;
      const y = nextFreeY([...this.nm.nodes.values()], { x, y: source.y + (source.h - h) / 2, w, h });
      const id = this.nm.createNode(LAYER_SPLIT_TYPE, x, y, { history: false, select: false });
      node = this.nm.nodes.get(id);
      node.data.layerSplit = { ...settings, sourceUrl, sourceNodeId: source.id, width: image.naturalWidth, height: image.naturalHeight, status: 'pending' };
      if (!state.connectionManager.createConnection(source.id, id, false)) {
        this.nm.removeNodeRecord(node);
        throw new Error('无法连接原图与拆分图层节点');
      }
      this.nm.inheritCollectionMembership(source.id, [id]);
      this.nm.selectNode(id);
      state.focusSelection?.();
      void this.run(id, image);
    } finally {
      state.endHistoryBatch?.();
    }
  }

  render(node) {
    const split = node.data.layerSplit;
    const analyzing = split?.status === 'analyzing' && this.runs.get(node.id)?.node === node;
    const ready = split?.status === 'ready' && Array.isArray(split.plan);
    const status = analyzing ? '正在分析' : ready ? `已拆分为 ${split.plan.length} 层`
      : split?.status === 'analyzing' ? '图片分析已中断' : split?.error || '等待分析';
    return `<div class="canvas-layer-split">
      <strong class="canvas-layer-split-title">拆分图层</strong>
      <div class="canvas-layer-split-state">
        ${analyzing ? '<span class="canvas-layer-split-spinner" aria-hidden="true"></span>' : ''}
        <span role="status" title="${escapeHtml(status)}">${escapeHtml(status)}</span>
      </div>
      ${split && !analyzing && !ready ? '<button type="button" class="canvas-layer-split-retry">重试分析</button>' : ''}
    </div>`;
  }

  cancel(id) {
    this.runs.get(id)?.controller.abort();
    this.runs.delete(id);
  }

  reset() {
    for (const id of this.runs.keys()) this.cancel(id);
  }

  async saveReference(image, regions, crop, signal) {
    const blob = await referenceCanvas(image, regions, crop);
    signal.throwIfAborted();
    const url = await this.nm.state.persistAsset(blob, 'input', 'layer-split-reference.png');
    signal.throwIfAborted();
    if (!url) throw new Error('框选参考图保存失败，请重试');
    return url;
  }

  async prepareRegionReferences(split, image, signal) {
    split.references ||= [];
    for (const [index, region] of split.regions.entries()) {
      signal.throwIfAborted();
      split.references[index] ||= await this.saveReference(image, [region], split.crop, signal);
    }
  }

  async run(id, image) {
    const nm = this.nm;
    const { state } = nm;
    const node = nm.nodes.get(id);
    const split = node?.data.layerSplit;
    if (!split || split.status === 'ready' || this.runs.has(id)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const run = { node, controller };
    this.runs.set(id, run);
    const current = () => !signal.aborted && nm.nodes.get(id) === node;
    split.status = 'analyzing';
    split.error = '';
    nm.refreshNode(node);
    try {
      const source = state.connectionManager.getIncomingSources(id).find((candidate) => candidate.type === IMAGE_GENERATION_TYPE);
      if (!source) throw new Error('请先连接原图');
      const sourceConnected = () => state.connectionManager.getIncomingSources(id).some((candidate) => imageNodeHasSource(candidate, split.sourceUrl));
      const configError = nm.textConfigError(split.vision) || nm.generationConfigError(split.generation);
      if (configError) throw new Error(configError);
      const wasReconnected = split.sourceNodeId != null && split.sourceNodeId !== source.id;
      if (wasReconnected || !imageNodeHasSource(source, split.sourceUrl)) {
        const replacement = nm.annotationSource(source);
        if (!replacement) throw new Error('连接的节点没有可拆分的图片');
        if (replacement.url !== split.sourceUrl) {
          if (split.manual) throw new Error('原图已更换，请从新图打开拆分面板并重新框选');
          image = new Image();
          image.crossOrigin = 'anonymous';
          image.src = replacement.url;
          await image.decode();
          if (!current()) return;
          Object.assign(split, { sourceUrl: replacement.url, width: image.naturalWidth, height: image.naturalHeight });
          delete split.plan;
        }
      }
      if (!sourceConnected()) throw new Error('原图已断开，请重新连接后重试');
      split.sourceNodeId = source.id;
      if (await state.saveProject?.(true) === false) throw new Error('画布保存失败，请重试分析');
      if (!current()) return;
      const missingRegionReferences = split.manual && split.regions.some((_, index) => !split.references?.[index]);
      const needsRegionMap = split.manual && !split.crop && !split.regionMap;
      if (!image && (needsRegionMap || missingRegionReferences)) {
        image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = split.sourceUrl;
        await image.decode();
        if (!current()) return;
      }
      if (split.crop) await this.prepareRegionReferences(split, image, signal);
      if (needsRegionMap) split.regionMap = await this.saveReference(image, split.regions, false, signal);
      if (!current()) return;
      // 旧方案可能没有逐层设置透明度，或用整图分析裁剪区域。
      const hasBackgroundPlan = Array.isArray(split.plan) && split.plan.length > 0
        && split.plan.every((layer) => LAYER_BACKGROUNDS.includes(layer?.background));
      if (!hasBackgroundPlan || (split.crop && !split.planFromCrops)) {
        const imageUrls = split.crop ? split.regions.map((_, index) => split.references[index])
          : split.manual ? [split.sourceUrl, split.regionMap] : [split.sourceUrl];
        const response = await fetch('/api/generate/text', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
          body: JSON.stringify({ projectId: state.projectId, ...split.vision, prompt: planPrompt(split), imageUrls }),
        });
        if (!response.ok) throw new Error(await responseErrorMessage(response, '图片分析失败，请重试'));
        const payload = await response.json();
        if (!current()) return;
        split.plan = parseLayerPlan(payload.text, split);
        if (split.crop) split.planFromCrops = true;
      }
      if (split.manual && !split.crop) await this.prepareRegionReferences(split, image, signal);
      if (!current()) return;
      if (!sourceConnected()) throw new Error('原图已断开，请重新连接后重试');
      const children = this.createChildren(node, split);
      if (!current()) return;
      if (await state.saveProject?.(true) === false) {
        if (current()) errorHandler.show('图层节点保存失败，保存后可手动生成');
        return;
      }
      if (!current() || !sourceConnected()) return;
      // 刷新会恢复已提交的任务，未提交的图层可手动生成。
      const runnable = children.filter((child) => nm.nodes.get(child.id) === child && child.data.status === 'idle'
        && state.connectionManager.getIncomingSources(child.id).includes(node));
      await Promise.all(runnable.map((child) => nm.runGeneration(child.id)));
    } catch (error) {
      if (!current()) return;
      if (split.status === 'ready') {
        errorHandler.show('部分图层未能自动生成，可在对应节点手动生成');
        return;
      }
      split.status = 'error';
      split.error = error.message || '图片分析失败，请重试';
      nm.refreshNode(node);
      nm.scheduleHistory();
    } finally {
      if (this.runs.get(id) === run) this.runs.delete(id);
    }
  }

  createChildren(node, split) {
    const nm = this.nm;
    const { state } = nm;
    const children = [];
    const x = node.x + node.w + 88;
    const occupied = [...nm.nodes.values()];
    state.beginHistoryBatch?.();
    try {
      for (const [index, layer] of split.plan.entries()) {
        const id = nm.createNode(IMAGE_GENERATION_TYPE, x, node.y, { usePreferences: false, history: false, select: false });
        const child = nm.nodes.get(id);
        children.push(child);
        const { width, height } = split.crop ? split.regions[index] : split;
        Object.assign(child.data, split.generation, {
          count: 1,
          resolution: split.resolution,
          prompt: layerGenerationPrompt(layerPrompt(split, split.plan, layer), layer.background),
          layerOutput: {
            kind: layer.kind, cropped: split.crop, referenceCount: split.manual && !split.crop ? 2 : 1,
            ...(!split.crop ? { sourceUrl: split.sourceUrl } : {}),
            ...(split.manual ? { referenceUrl: split.references[index] } : {}),
          },
          localReferences: split.manual ? [split.references[index]] : [],
          background: layer.background,
          ratio: '自定义', customRatioWidth: width, customRatioHeight: height, fitImage: true, ratioManuallySet: true,
        });
        nm.calculateGenerationSize(child);
        nm.applyGenerationRatio(child, { refresh: false });
      }
      const gap = 54;
      const height = children.reduce((total, child) => total + child.h, gap * (children.length - 1));
      let y = node.y + (node.h - height) / 2;
      for (const child of children) {
        child.y = nextFreeY(occupied, { ...child, y });
        if (!state.connectionManager.createConnection(node.id, child.id, false)) throw new Error('图层节点连线失败，请重试');
        nm.refreshGenerationNode(child);
        y = child.y + child.h + gap;
      }
      split.status = 'ready';
      split.childIds = children.map((child) => child.id);
      nm.inheritCollectionMembership(node.id, split.childIds);
      nm.refreshNode(node);
      return children;
    } catch (error) {
      for (const child of children) nm.removeNodeRecord(child, false);
      throw error;
    } finally {
      state.endHistoryBatch?.();
    }
  }
}
