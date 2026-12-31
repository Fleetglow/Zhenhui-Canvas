import { PREVIEW_COLUMNS, isGenerationNode, isPreviewNode } from './constants.js';
import { readSetting } from './settingsStore.js';
import { layerGenerationPrompt } from './LayerSplitController.js';

export class GenerationResultManager {
  constructor(nodeManager) {
    this.nm = nodeManager;
    this.generationResultMenu = null;
  }

  openGenerationResult(nodeId, resultIndex, trigger, resolveTrigger) {
    const node = this.nm.nodes.get(nodeId);
    if (!isGenerationNode(node)) return false;
    const data = this.nm.ensureGenerationData(node);
    const selected = data.results[resultIndex];
    if (selected?.status !== 'success' || !selected.url) return false;
    const createdAt = selected.receivedAt || Date.now();
    const fallbackMeta = this.getGenerationSnapshot(node, data, createdAt);
    const images = data.results
      .filter((result) => result?.status === 'success' && result.url)
      .map((result) => ({
        id: result.id,
        url: result.url,
        width: Number(result.width) || Number(data.customWidth) || 1,
        height: Number(result.height) || Number(data.customHeight) || 1,
        elapsed: Number(result.elapsed) || Number(data.elapsed) || 0,
        receivedAt: result.receivedAt || createdAt,
        sourceNodeId: node.id,
        sourceResultId: result.id,
        logId: result.logId,
        logOutputId: result.logId ? result.id : undefined,
        meta: result.meta || fallbackMeta,
      }));
    if (!images.some((image) => String(image.id) === String(selected.id))) return false;
    const currentTrigger = () => {
      const current = this.nm.nodes.get(nodeId);
      if (current !== node) return null;
      const index = current.data.results?.findIndex((result) => result?.id === selected.id && result.status === 'success' && result.url === selected.url);
      if (!(index >= 0)) return null;
      if (resolveTrigger) return resolveTrigger();
      return current.container?.querySelector(`.generation-tile-success[data-result-index="${index}"]`);
    };
    this.nm.state.imageLightbox?.open({
      nodeId,
      imageId: selected.id,
      images,
      compare: false,
      trigger,
      resolveTrigger: trigger ? currentTrigger : undefined,
      returnFocusFallback: currentTrigger,
    });
    return true;
  }

  getGenerationSnapshot(node, data, createdAt) {
    const inputs = this.nm.getGenerationInputs(node);
    const refs = [];
    const addRef = (url, name) => {
      if (url && !refs.some((ref) => ref.url === url)) refs.push({ url, name });
    };
    // 拆分节点按固定顺序使用参考图。手动整图模式先放原图，再放编号框选图。
    if (!data.layerOutput) {
      addRef(data.image, '参考图1');
      (data.localReferences || []).forEach((url, index) => addRef(url, `参考图${index + 1}`));
    }
    inputs.filter((input) => input.kind === 'image').forEach((input) => addRef(input.value, input.label));
    const request = this.nm.getGenerationSettings(data);
    if (!data.layerOutput && data.localRedraw) request.localRedraw = { ...data.localRedraw };
    const prompt = data.layerOutput
      ? layerGenerationPrompt(this.nm.getGenerationPrompt(node), data.background === 'transparent' ? 'transparent' : 'opaque')
      : this.nm.getGenerationPrompt(node);
    const platformName = this.nm.platformById(data.platformId)?.name || data.platform || '';
    return {
      createdAt,
      status: 'success',
      platform: platformName,
      platformId: data.platformId || '',
      nodeType: node.type,
      model: data.model || '',
      request,
      prompt,
      refs,
      runMs: Math.round((Number(data.elapsed) || 0) * 1000),
      run: {
        nodeType: node.type,
        node: { ...request, type: node.type },
        prompt,
        refs,
        taskLabel: data.model || '',
      },
    };
  }

  prepareGenerationPreviewTargets(node) {
    if (!isGenerationNode(node)) return [];
    const connected = this.nm.state.connectionManager?.getDownstreamPreviews(node.id) || [];
    if (connected.length) return connected;
    if (!readSetting('outputToPreview')) return [];
    const preview = this.nm.createNodeFromSnapshot({
      type: 'preview',
      w: 512,
      h: 264,
      minW: 300,
      minH: 264,
      data: { columns: PREVIEW_COLUMNS, images: [], receivedBatches: [] },
    }, node.x + node.w + 80, node.y);
    this.nm.state.connectionManager?.createConnection(node.id, preview.id);
    this.nm.inheritCollectionMembership(node.id, [preview.id]);
    this.nm.state.connectionManager?.redraw();
    this.nm.requestMinimapRender();
    return [preview.id];
  }

  syncGenerationResultsToPreviews(node, batchId, previewIds = []) {
    if (!isGenerationNode(node)) return;
    const generationData = this.nm.ensureGenerationData(node);
    const createdAt = Date.now();
    const snapshot = this.getGenerationSnapshot(node, generationData, createdAt);
    const resultWidth = Math.max(1, Number(generationData.customWidth) || 1);
    const resultHeight = Math.max(1, Number(generationData.customHeight) || 1);
    previewIds
      .map((id) => this.nm.nodes.get(id))
      .filter(isPreviewNode)
      .forEach((preview) => {
        preview.data.images ||= [];
        const batchIndex = preview.data.images.findIndex((image) => image.batchId === batchId);
        const results = generationData.results
          .filter((result) => result?.status === 'generating' || (result?.status === 'success' && result.url))
          .map((result) => {
            const meta = {
              ...snapshot,
              ...result.meta,
              request: result.meta?.request ?? snapshot.request,
              refs: result.meta?.refs ?? snapshot.refs,
              run: {
                ...snapshot.run,
                ...result.meta?.run,
                prompt: result.meta?.run?.prompt ?? result.meta?.prompt ?? snapshot.run.prompt,
                node: result.meta?.run?.node ?? snapshot.run.node,
                refs: result.meta?.run?.refs ?? result.meta?.refs ?? snapshot.run.refs,
              },
            };
            return {
              id: `${batchId}-${result.index}`,
              batchId,
              status: result.status,
              url: result.url || '',
              width: Math.max(1, Number(result.width) || resultWidth),
              height: Math.max(1, Number(result.height) || resultHeight),
              elapsed: Number(result.elapsed) || Number(generationData.elapsed) || 0,
              sourceNodeId: node.id,
              sourceResultId: result.id,
              logId: result.logId,
              logOutputId: result.logId ? result.id : undefined,
              receivedAt: createdAt,
              compareUrl: meta.refs[0]?.url || '',
              meta: {
                ...meta,
                request: { ...meta.request },
                refs: meta.refs.map((ref) => ({ ...ref })),
                run: {
                  ...meta.run,
                  node: { ...meta.run.node },
                  refs: meta.run.refs.map((ref) => ({ ...ref })),
                },
              },
            };
          });
        if (batchIndex < 0 && !results.length) return;
        preview.data.images = preview.data.images.filter((image) => image.batchId !== batchId);
        if (results.length) preview.data.images.splice(batchIndex < 0 ? preview.data.images.length : batchIndex, 0, ...results);
        preview.data.receivedBatches ||= [];
        if (generationData.status === 'success' && !preview.data.receivedBatches.includes(batchId)) preview.data.receivedBatches.push(batchId);
        preview.w = preview.data.images.length ? this.nm.getPreviewWidth(preview.data.columns) : 512;
        this.nm.updatePreviewSize(preview);
        this.nm.refreshNode(preview);
      });
  }

  async splitGenerationResult(nodeId, index, position = null) {
    const node = this.nm.nodes.get(nodeId);
    const result = isGenerationNode(node) ? this.nm.ensureGenerationData(node).results[index] : null;
    if (!result?.url) return false;
    return this.nm.createPreviewDerivedNode({
      id: result.id,
      url: result.url,
      width: result.width,
      height: result.height,
      elapsed: result.elapsed,
      meta: result.meta,
    }, 'split', { position, sourceNodeId: nodeId });
  }

  async splitAllGenerationResults(nodeId) {
    if (this.nm.state.cleaningUnusedGenerationLogs) return false;
    const node = this.nm.nodes.get(nodeId);
    const results = isGenerationNode(node)
      ? this.nm.ensureGenerationData(node).results.filter((result) => result?.url)
      : [];
    if (!results.length) return false;
    this.nm.state.beginHistoryBatch?.();
    try {
      const measuredResults = await Promise.all(results.map(async (result) => {
        const size = await this.nm.measureImageSize(result.url, result.width, result.height);
        return { ...result, width: size.width, height: size.height };
      }));
      if (this.nm.nodes.get(nodeId) !== node) return false;
      const sizes = measuredResults.map((result) => this.nm.getIdleGenerationSize(result.width, result.height));
      const cellWidth = Math.max(...sizes.map((size) => size.width));
      const cellHeight = Math.max(...sizes.map((size) => size.height));
      const gap = 32;
      const columns = Math.min(2, measuredResults.length);
      const start = { x: node.x + node.w + 80, y: node.y };
      for (const [index, result] of measuredResults.entries()) {
        if (this.nm.nodes.get(nodeId) !== node) return false;
        const derivedId = await this.nm.createPreviewDerivedNode(result, 'split', {
          sourceNodeId: nodeId,
          position: {
            x: start.x + (index % columns) * (cellWidth + gap),
            y: start.y + Math.floor(index / columns) * (cellHeight + gap),
          },
        });
        if (!derivedId) return false;
      }
      await this.nm.state.saveProject?.(true);
      return true;
    } finally {
      this.nm.state.endHistoryBatch?.();
    }
  }

  showGenerationResultMenu(x, y, nodeId, index) {
    this.closeGenerationResultMenu();
    const menu = document.createElement('div');
    menu.className = 'generation-result-context-menu';
    menu.innerHTML = `<button type="button" data-action="split-one"><span class="menu-icon"><span class="ui-icon">${this.nm.inlineIcon('split')}</span></span><span>拆分</span></button><button type="button" data-action="split-all"><span class="menu-icon"><span class="ui-icon">${this.nm.inlineIcon('split')}</span></span><span>全部拆分</span></button>`;
    menu.style.left = `${Math.min(x, window.innerWidth - 176)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 88)}px`;
    menu.addEventListener('click', async (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      this.closeGenerationResultMenu();
      if (button.dataset.action === 'split-all') await this.splitAllGenerationResults(nodeId);
      else await this.splitGenerationResult(nodeId, index);
    });
    document.body.appendChild(menu);
    this.generationResultMenu = menu;
    requestAnimationFrame(() => document.addEventListener('pointerdown', this.closeGenerationResultMenuOnOutside, true));
  }

  closeGenerationResultMenuOnOutside = (event) => {
    if (!this.generationResultMenu?.contains(event.target)) this.closeGenerationResultMenu();
  };

  closeGenerationResultMenu() {
    document.removeEventListener('pointerdown', this.closeGenerationResultMenuOnOutside, true);
    this.generationResultMenu?.remove();
    this.generationResultMenu = null;
  }
}
