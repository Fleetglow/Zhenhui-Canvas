import { apiErrorMessage, localizeGenerationError, responseErrorMessage } from './ErrorHandler.js';
import { MAX_REFERENCE_IMAGES, isGenerationNode } from './constants.js';

// 与 AgentPanel.pollAgentJob 相同的轮询退避策略：任务可能长时间处于 generating，
// 固定 1s 轮询会持续压后端；退避到上限 5s 既保证响应性又避免无意义的请求风暴。
const POLL_BACKOFF_INITIAL = 1000;
const POLL_BACKOFF_MAX = 5000;
// 后端会保留终态任务 24 小时，超过该窗口不能安全地用旧 ID 补交。
const GENERATION_JOB_RETENTION_MS = 24 * 60 * 60 * 1000;

export class GenerationController {
  constructor({ nodeManager, state }) {
    this.nodeManager = nodeManager;
    this.state = state;
    this.timers = new Map();
    this.tickerRunning = false;
  }

  clearGenerationTimer(id) {
    const timers = this.timers.get(id);
    if (!timers) return;
    timers.controller?.abort();
    this.timers.delete(id);
  }

  startGenerationTimer(node, controller) {
    this.timers.set(node.id, { controller });
    if (this.tickerRunning) return;
    this.tickerRunning = true;
    const tick = () => {
      if (!this.timers.size) {
        this.tickerRunning = false;
        return;
      }
      for (const id of this.timers.keys()) {
        const n = this.nodeManager.nodes.get(id);
        if (!n || !isGenerationNode(n)) continue;
        const data = this.nodeManager.ensureGenerationData(n);
        if (data.status !== 'generating') continue;
        const elapsed = this.generationElapsed(data);
        this.nodeManager.updateGenerationElapsed(n, data.generationBatchId, data.generationPreviewIds, elapsed);
      }
      setTimeout(tick, 500);
    };
    tick();
  }

  generationElapsed(data) {
    if (!data?.generationStartedAt) return Number(data?.elapsed) || 0;
    return Math.max(0, (Date.now() - Number(data.generationStartedAt)) / 1000);
  }

  recordGenerationFailure(node, data, batchId, startedAt, error) {
    const message = localizeGenerationError(error?.message || String(error || '上游生图接口错误，请重试'));
    const createdAt = Date.now();
    data.elapsed = startedAt ? Math.max(0, (Date.now() - Number(startedAt)) / 1000) : this.generationElapsed(data);
    data.status = 'error';
    data.error = message;
    delete data.generationPendingSubmission;
    data.generationJobId = '';
    data.generationStartedAt = 0;
    const snapshot = data.generationSnapshot || this.nodeManager.getGenerationSnapshot(node, data, createdAt);
    data.generationRequest = null;
    data.generationSnapshot = null;
    const resultCount = data.results.length || Math.max(1, Number(data.count) || 1);
    data.results = Array.from({ length: resultCount }, (_, index) => {
      const existing = data.results[index];
      return existing?.status === 'success' ? existing : {
        id: `${batchId}-error-${index}`,
        index,
        status: 'error',
        elapsed: data.elapsed,
        error: message,
      };
    });
    this.state.generationLog?.add({
      ...snapshot,
      batchId,
      resultIndex: null,
      resultCount,
      status: 'failed',
      error: message,
      outputs: [],
    });
    this.nodeManager.applyGenerationRatio(node);
    this.nodeManager.refreshGenerationNode(node);
  }

  // 可中断 sleep：与 AgentPanel.pollAgentJob 内联实现同一模式（abort 时立即以 AbortError 退出），
  // 避免轮询在停止生成后还要等满一个退避周期才结束。
  waitForNextPoll(ms, controller) {
    controller.signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('已停止', 'AbortError'));
      };
      const timer = setTimeout(() => {
        controller.signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async pollGenerationJob(id, controller, request, batchId, previewIds, snapshot, create = false) {
    const node = this.nodeManager.nodes.get(id);
    const data = node && this.nodeManager.ensureGenerationData(node);
    if (!node || !data?.generationJobId) return;
    let createJob = create;
    let backoff = POLL_BACKOFF_INITIAL;
    const canSubmit = () => {
      const age = Date.now() - Number(data.generationStartedAt);
      return age >= 0 && age < GENERATION_JOB_RETENTION_MS;
    };
    const wait = async () => {
      await this.waitForNextPoll(backoff, controller);
      backoff = Math.min(backoff * 2, POLL_BACKOFF_MAX);
    };
    while (!controller.signal.aborted && this.nodeManager.nodes.has(id)) {
      if (createJob && !canSubmit()) {
        throw new Error('生成任务待提交时间过长，请手动重试');
      }
      const url = `/api/generate/image/jobs/${encodeURIComponent(data.generationJobId)}`;
      let response;
      let payload;
      try {
        response = await fetch(url, {
          method: createJob ? 'POST' : 'GET',
          headers: createJob ? { 'Content-Type': 'application/json' } : undefined,
          signal: controller.signal,
          body: createJob ? JSON.stringify(request) : undefined,
        });
        if (response.ok) payload = await response.json();
      } catch (error) {
        if (!(error instanceof TypeError) || controller.signal.aborted) throw error;
        await wait();
        continue;
      }
      if ([408, 502, 503, 504].includes(response.status)) {
        await wait();
        continue;
      }
      if (response.status === 404) {
        if (!createJob && data.generationPendingSubmission && canSubmit()) {
          // 刷新前的快照可能只保存了任务 ID。后端用同一个 ID 保证只执行一次。
          createJob = true;
          continue;
        }
        throw new Error('生成任务不存在，请手动重试');
      }
      if (!response.ok) {
        throw new Error(await responseErrorMessage(response, `图片生成请求失败（HTTP ${response.status}）`));
      }
      if (controller.signal.aborted) return;
      if (!payload || typeof payload !== 'object') throw new Error('图片生成响应无效');
      // Backend owns final prompt composition; never feed this field into replay inputs.
      if (typeof payload.actualPrompt === 'string') {
        snapshot.actualPrompt = payload.actualPrompt;
        data.generationSnapshot = snapshot;
      }
      if (Array.isArray(payload.images) && payload.images.length) {
        await this.applyGenerationProgress(id, controller, payload.images, batchId, previewIds, snapshot);
      }
      if (payload.status === 'generating') {
        createJob = false;
        if (data.generationPendingSubmission) {
          delete data.generationPendingSubmission;
          void this.state.saveProject?.();
        }
        await wait();
        continue;
      }
      if (payload.status === 'success' && Array.isArray(payload.images)) {
        await this.finishGenerationSuccess(id, controller, payload, batchId, previewIds, snapshot);
        return;
      }
      throw new Error(apiErrorMessage(payload, '图片生成响应无效'));
    }
  }

  async applyGenerationProgress(id, controller, images, batchId, previewIds, snapshot) {
    const node = this.nodeManager.nodes.get(id);
    const data = node && this.nodeManager.ensureGenerationData(node);
    if (!node || !data || this.timers.get(id)?.controller !== controller) return;
    let changed = false;
    for (const image of images) {
      const index = Number(image.index);
      if (!Number.isInteger(index) || data.results[index]?.status === 'success') continue;
      const url = this.state.persistImageUrl ? await this.state.persistImageUrl(image.url, 'output') : image.url;
      if (!this.nodeManager.nodes.has(id) || controller.signal.aborted || this.timers.get(id)?.controller !== controller) return;
      const result = {
        id: `${batchId}-${index}`,
        index,
        status: 'success',
        elapsed: Math.max(0, Number(image.elapsed) || this.generationElapsed(data)),
        url,
        width: Math.max(1, Number(image.width) || Number(data.customWidth) || 1),
        height: Math.max(1, Number(image.height) || Number(data.customHeight) || 1),
        receivedAt: Date.now(),
        meta: snapshot,
      };
      data.results[index] = result;
      const log = this.state.generationLog?.add({
        ...snapshot,
        batchId,
        resultIndex: result.index,
        resultCount: data.results.length,
        outputs: [{ id: result.id, url: result.url, width: result.width, height: result.height, elapsed: result.elapsed, receivedAt: result.receivedAt }],
      });
      if (log) result.logId = log.id;
      changed = true;
    }
    if (!changed) return;
    this.nodeManager.applyGenerationRatio(node);
    this.nodeManager.refreshGenerationNode(node);
    this.nodeManager.updateFloatingToolbar();
    this.nodeManager.syncGenerationResultsToPreviews(node, batchId, previewIds);
    this.nodeManager.scheduleHistory();
    void this.state.saveProject?.();
  }

  async finishGenerationSuccess(id, controller, payload, batchId, previewIds, snapshot) {
    const node = this.nodeManager.nodes.get(id);
    const data = node && this.nodeManager.ensureGenerationData(node);
    if (!node || !data || this.timers.get(id)?.controller !== controller) return;
    const outputUrls = await Promise.all(payload.images.map(async (image) => {
      const existing = data.results[Number(image.index)];
      if (existing?.status === 'success' && existing.url) return existing.url;
      return this.state.persistImageUrl ? this.state.persistImageUrl(image.url, 'output') : image.url;
    }));
    if (!this.nodeManager.nodes.has(id) || controller.signal.aborted || this.timers.get(id)?.controller !== controller) return;

    this.timers.delete(id);
    data.elapsed = this.generationElapsed(data);
    data.status = 'success';
    data.error = '';
    delete data.generationPendingSubmission;
    data.generationJobId = '';
    data.generationStartedAt = 0;
    data.generationRequest = null;
    data.generationSnapshot = null;
    const createdAt = Date.now();
    data.selectedResultIndex = -1;
    // [R27] 部分失败契约：成功与失败都写入 result.index 对应的定长槽位，
    // 避免「成功项压实 + 失败项追加」导致瓦片顺序与原始序号错位。
    const failedList = Array.isArray(payload.failed) ? payload.failed : [];
    const successResults = payload.images.map((image, position) => {
      const index = Number(image.index);
      const existing = data.results[index];
      return existing?.status === 'success' ? existing : {
        id: `${id}-${createdAt}-${index}`,
        index,
        status: 'success',
        elapsed: Math.max(0, Number(image.elapsed) || data.elapsed),
        url: outputUrls[position],
        width: Math.max(1, Number(image.width) || Number(data.customWidth) || 1),
        height: Math.max(1, Number(image.height) || Number(data.customHeight) || 1),
        receivedAt: createdAt,
        meta: snapshot,
      };
    });
    const failedResults = [];
    for (const item of failedList) {
      const index = Number(item.index);
      if (!Number.isInteger(index)) continue;
      failedResults[index] = {
        id: `${batchId}-error-${index}`,
        index,
        status: 'error',
        elapsed: data.elapsed,
        error: item.reason || '图片生成失败',
      };
    }
    const slotCount = Math.max(
      data.results.length,
      ...successResults.map((result) => result.index + 1),
      failedResults.length,
      1,
    );
    const nextResults = new Array(slotCount);
    successResults.forEach((result) => { nextResults[result.index] = result; });
    failedResults.forEach((result, index) => { if (result) nextResults[index] = result; });
    // 后端未提及的槽位（理论上不存在）兜底为失败占位，保证格子数与请求数一致
    for (let index = 0; index < slotCount; index += 1) {
      if (nextResults[index]) continue;
      const existing = data.results[index];
      nextResults[index] = existing?.status === 'success' ? existing : {
        id: `${batchId}-error-${index}`,
        index,
        status: 'error',
        elapsed: data.elapsed,
        error: '图片生成失败',
      };
    }
    data.results = nextResults;
    [...data.results].filter((result) => result.status === 'success').reverse().forEach((result) => {
      if (result.logId) return;
      const log = this.state.generationLog?.add({
        ...snapshot,
        batchId,
        resultIndex: result.index,
        resultCount: data.results.length,
        outputs: [{ id: result.id, url: result.url, width: result.width, height: result.height, elapsed: result.elapsed, receivedAt: result.receivedAt }],
      });
      if (log) result.logId = log.id;
    });
    if (failedList.length) {
      this.state.generationLog?.add({
        ...snapshot,
        batchId,
        resultIndex: null,
        resultCount: data.results.length,
        status: 'failed',
        error: failedList.map((item) => `第 ${Number(item.index) + 1} 张：${item.reason || '生成失败'}`).join('；'),
        outputs: [],
      });
    }
    this.nodeManager.applyGenerationRatio(node);
    this.nodeManager.refreshGenerationNode(node);
    this.nodeManager.syncGenerationResultsToPreviews(node, batchId, previewIds);
    this.nodeManager.scheduleHistory();
    
    if (typeof window.playSuccessSound === 'function') {
      window.playSuccessSound();
    }
  }

  async stopGeneration(id) {
    const node = this.nodeManager.nodes.get(id);
    if (!node || !isGenerationNode(node)) return false;
    const data = this.nodeManager.ensureGenerationData(node);
    const jobId = data.generationJobId;
    this.clearGenerationTimer(node.id);
    if (jobId) {
      // [§3.2] 此前是 `try { await fetch(...) } catch {}`：本地 catch 会把异常**吃掉**，
      // 因此连全局 `unhandledrejection` 兜底（ErrorHandler.bindGlobalHandlers）都接不住
      // —— 这是全项目唯一一个「真静默」的取消路径。取消失败的后果不只是少一条日志：
      // 后端任务仍在跑、仍在消耗额度，稍后还会把结果推回这个已被置为 idle 的节点。
      // 与 AgentPanel.cancelJobRequest 同一取舍（warn 留痕、404 视为正常、刻意不弹 toast）：
      // stopGeneration 会被 AgentPanel 的「停止全部」循环逐节点调用，逐节点弹窗会刷屏。
      // 停止任务必须调用后端 DELETE，避免仅清理本地计时器而遗漏远端取消。
      try {
        const response = await fetch(`/api/generate/image/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
        if (!response.ok && response.status !== 404) {
          console.warn(`[generation] 停止生成失败（HTTP ${response.status}），后端任务可能仍在运行并继续消耗额度`);
        }
      } catch (error) {
        console.warn('[generation] 停止生成请求失败，后端任务可能仍在运行并继续消耗额度：', error);
      }
    }
    data.results = (data.results || []).filter((result) => result?.status === 'success');
    data.status = data.results.length ? 'success' : 'idle';
    data.error = '';
    delete data.generationPendingSubmission;
    data.generationJobId = '';
    data.generationStartedAt = 0;
    data.generationRequest = null;
    data.generationSnapshot = null;
    this.nodeManager.applyGenerationRatio(node);
    this.nodeManager.refreshGenerationNode(node);
    this.nodeManager.scheduleHistory();
    void this.state.saveProject?.(true);
    return true;
  }

  resumeGenerations() {
    this.nodeManager.nodes.forEach((node) => {
      if (!isGenerationNode(node)) return;
      const data = this.nodeManager.ensureGenerationData(node);
      if (data.status !== 'generating' || !data.generationJobId || !data.generationRequest || this.timers.has(node.id)) return;
      const batchId = data.generationBatchId || `${node.id}-${data.generationStartedAt || Date.now()}`;
      const previewIds = [...new Set([
        ...(Array.isArray(data.generationPreviewIds) ? data.generationPreviewIds : []),
        ...this.nodeManager.prepareGenerationPreviewTargets(node),
      ])];
      data.generationBatchId = batchId;
      data.generationPreviewIds = previewIds;
      data.elapsed = this.generationElapsed(data);
      if (!data.results.length) {
        data.results = Array.from({ length: Math.max(1, Number(data.count) || 1) }, (_, index) => ({
          id: `${batchId}-generating-${index}`,
          index,
          status: 'generating',
          elapsed: data.elapsed,
        }));
      } else {
        data.results.forEach((result) => {
          if (result?.status === 'generating') result.elapsed = data.elapsed;
        });
      }
      this.nodeManager.applyGenerationRatio(node);
      this.nodeManager.refreshGenerationNode(node);
      this.nodeManager.syncGenerationResultsToPreviews(node, batchId, previewIds);
      const controller = new AbortController();
      this.startGenerationTimer(node, controller);
      this.pollGenerationJob(node.id, controller, data.generationRequest, batchId, previewIds, data.generationSnapshot || this.nodeManager.getGenerationSnapshot(node, data, Date.now()))
        .catch((error) => {
          if (error?.name === 'AbortError' || controller.signal.aborted || !this.nodeManager.nodes.has(node.id)) return;
          if (this.timers.get(node.id)?.controller === controller) this.clearGenerationTimer(node.id);
          this.recordGenerationFailure(node, data, batchId, data.generationStartedAt, error);
          this.nodeManager.syncGenerationResultsToPreviews(node, batchId, previewIds);
          this.nodeManager.scheduleHistory();
        });
    });
  }

  async runGeneration(id) {
    const node = this.nodeManager.nodes.get(id);
    if (!node || !isGenerationNode(node)) return;
    const data = this.nodeManager.ensureGenerationData(node);
    if (data.status === 'generating' || this.timers.has(id)) return;
    node.container?.querySelectorAll('.generation-run-btn').forEach((button) => { button.disabled = true; });
    const startedAt = Date.now();
    const batchId = `${id}-${startedAt}`;
    let previewIds = [];
    let controller = null;
    try {
      const configError = this.nodeManager.generationConfigError(data);
      if (configError) throw new Error(configError);
      controller = new AbortController();
      this.timers.set(id, { controller });
      const automaticRatio = await this.nodeManager.resolveAutomaticGenerationRatio(node);
      if (!this.nodeManager.nodes.has(id) || controller.signal.aborted || this.timers.get(id)?.controller !== controller) return;
      if (automaticRatio) {
        data.automaticRatioWidth = automaticRatio.width;
        data.automaticRatioHeight = automaticRatio.height;
        this.nodeManager.calculateGenerationSize(node);
      }
      if (!data.layerOutput && data.localRedraw) {
        const { sourceUrl, maskUrl } = data.localRedraw;
        const currentReferences = [data.image, ...(data.localReferences || []),
          ...this.nodeManager.getGenerationInputs(node).filter((input) => input.kind === 'image').map((input) => input.value)];
        if (!sourceUrl || !maskUrl || sourceUrl === maskUrl || !currentReferences.includes(sourceUrl) || !currentReferences.includes(maskUrl)) {
          data.localRedraw = null;
        }
      }
      const snapshot = this.nodeManager.getGenerationSnapshot(node, data, Date.now());
      const capabilities = this.nodeManager.platforms.imageCapabilities(data);
      const layerOutput = data.layerOutput?.kind;
      let references = snapshot.refs.map((ref) => ref.url);
      if (layerOutput && references.length !== data.layerOutput.referenceCount) {
        throw new Error('图层缺少原图或框选参考图，请重新连接');
      }
      let mask;
      if (!layerOutput && data.localRedraw) {
        const { sourceUrl, maskUrl } = data.localRedraw;
        const extraReferences = references.filter((url) => url !== maskUrl && url !== sourceUrl);
        references = capabilities.mask ? [sourceUrl, ...extraReferences] : [sourceUrl, maskUrl, ...extraReferences];
        if (capabilities.mask) mask = maskUrl;
      }
      if (references.length > MAX_REFERENCE_IMAGES) throw new Error(`参考图最多支持 ${MAX_REFERENCE_IMAGES} 张，当前 ${references.length} 张，请先移除多余图片`);
      if (snapshot.prompt.length > 20000) throw new Error('提示词最多支持 20000 字，请先缩短内容');
      previewIds = this.nodeManager.prepareGenerationPreviewTargets(node);
      const previousSuccessResults = (data.results || []).filter((result) => result?.status === 'success' && result.url && !result.logId);
      if (previousSuccessResults.length > 0) {
        const oldSnapshot = this.nodeManager.getGenerationSnapshot(node, data, Date.now());
        previousSuccessResults.forEach((result) => {
          const log = this.state.generationLog?.add({
            ...(result.meta || oldSnapshot),
            batchId: data.generationBatchId || `${id}-${Date.now()}`,
            resultIndex: result.index,
            resultCount: data.results.length,
            outputs: [{ id: result.id, url: result.url, width: result.width, height: result.height, elapsed: result.elapsed, receivedAt: result.receivedAt }],
          });
          if (log) result.logId = log.id;
        });
      }
      data.generationDisplayWidth = 0;
      data.status = 'generating';
      data.elapsed = 0;
      const request = {
        projectId: this.state.projectId,
        platformId: data.platformId,
        model: data.model,
        prompt: mask ? this.nodeManager.nativeRedrawPrompt(snapshot.prompt) : snapshot.prompt,
        count: Number(data.count),
        width: Number(data.customWidth),
        height: Number(data.customHeight),
        quality: data.quality,
        background: layerOutput ? (data.background === 'transparent' ? 'transparent' : 'opaque')
          : data.background === 'transparent' ? 'transparent' : undefined,
        ...(layerOutput ? { layerOutput } : {}),
        mask,
        size: data.ratio === '自动' && !automaticRatio ? 'auto' : undefined,
        referenceImages: references,
      };
      data.generationJobId = globalThis.crypto?.randomUUID?.() || `${id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      data.generationStartedAt = startedAt;
      if (layerOutput) data.generationPendingSubmission = true;
      data.generationBatchId = batchId;
      data.generationPreviewIds = previewIds;
      data.generationRequest = request;
      data.generationSnapshot = snapshot;
      data.results = Array.from({ length: Math.max(1, Number(data.count) || 1) }, (_, index) => ({
        id: `${batchId}-generating-${index}`,
        index,
        status: 'generating',
        elapsed: 0,
      }));
      data.error = '';
      this.nodeManager.applyGenerationRatio(node);
      this.nodeManager.refreshGenerationNode(node);
      this.nodeManager.syncGenerationResultsToPreviews(node, batchId, previewIds);
      this.startGenerationTimer(node, controller);
      this.nodeManager.scheduleHistory();
      const saved = await this.state.saveProject?.(true);
      if (layerOutput && saved === false) throw new Error('图层任务保存失败，请重试');
      if (controller.signal.aborted) return;
      await this.pollGenerationJob(id, controller, request, batchId, previewIds, snapshot, true);
    } catch (error) {
      if (controller?.signal.aborted || (controller && this.timers.get(id)?.controller !== controller) || (controller && !this.nodeManager.nodes.has(id))) return;
      if (error?.name === 'AbortError') return;
      if (controller && this.timers.get(id)?.controller === controller) this.clearGenerationTimer(id);
      this.recordGenerationFailure(node, data, batchId, startedAt, error);
      this.nodeManager.syncGenerationResultsToPreviews(node, batchId, previewIds);
      this.nodeManager.scheduleHistory();
    }
  }
}
