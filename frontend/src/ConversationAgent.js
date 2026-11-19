import { AgentCore } from './AgentCore.js';
import { IMAGE_TIMEOUT_PARAMS, planImageCandidates } from './agentGenerationPolicy.js';

const copy = value => value === undefined ? undefined : structuredClone(value);
const stopped = () => new DOMException('会话已切换或客户端已停止', 'AbortError');

// Conversation host: durable CAS and source-bound transport. No canvas state or DOM.
export class ConversationAgent extends AgentCore {
  constructor(host, jobId, scope) {
    super();
    this.host = host;
    this.jobId = jobId;
    this.scope = scope;
    this.settings = copy(host.metadata(jobId)?.options || {});
    this.settings.ratioAuto = this.settings.ratioAuto !== false;
    this.controllers = new Map([[jobId, { signal: scope.signal }]]);
    this.busySessions = new Set();
    this.jobControllers = new Map();
    this.backgroundJobs = new Map();
    this.sessionRecord = { id: jobId, messages: [] };
    this.message = null;
    this.runner = null;
    this.savingError = null;
    this.recovered = false;
  }

  coreSessionId() { return this.jobId; }
  coreSession(id) { return id === this.jobId ? this.sessionRecord : null; }
  coreIsCurrent() { return this.host.live(this.scope); }
  coreNodeSnapshots() { return []; }
  coreBeginHistory() {}
  coreEndHistory() {}
  coreExecutionEffects() {}
  coreCanReportExecutionError() { return false; }
  coreValidateImageOutcomes(outcomes, slots) {
    if (outcomes.some((outcome, index) => outcome.status === 'rejected' && slots[index].confirmedFailure !== true)) throw new Error('图片操作结果未确认；保留原任务，未回执或重复执行');
  }
  coreImageFailureResult(result) { return result; }
  cancelJobRequest() { return Promise.resolve(); }
  coreImageSource() { return { conversationId: this.scope.id }; }
  coreActiveMessage() { return this.message; }
  corePersistImage(url) {
    if (typeof url !== 'string' || !url.startsWith(`/api/conversations/${this.scope.id}/assets/`)) throw new Error('图片资源来源无法确认');
    return url;
  }
  coreGenerationSize(data) { return this.host.dimensions(data); }
  loadReferenceImageDimensions() { return Promise.resolve([]); }
  generationSnapshot(prompt, params, refs, model) {
    return { createdAt: Date.now(), prompt, request: copy(params), refs: copy(refs), model: model.model, platformId: model.platformId };
  }
  activeAttachments() { return this.settings.attachments || []; }
  orderedModels() {
    return planImageCandidates([{ platformId: this.settings.imagePlatformId, model: this.settings.imageModel }, ...(this.settings.imageCandidates || [])], this.settings.autoModel === false ? 1 : IMAGE_TIMEOUT_PARAMS.maxPlatforms);
  }
  imageCandidates(override) { return override ? [override] : this.orderedModels(); }
  platformName(id) { return id; }
  resolveImageTimeouts() { return IMAGE_TIMEOUT_PARAMS; }
  setBusy(id, busy) { if (busy) this.busySessions.add(id); else this.busySessions.delete(id); }
  startExecutionClock() {}
  stopExecutionClock() {}
  render() {}
  revealMessage(message, content, id, signal) {
    if (signal.aborted) throw stopped();
    message.content = content;
  }
  rewriteImageOperations(operations) { return operations; }
  assertFresh() {}
  requiresConfirmation(operation) { return !['generate_images', 'plan_update', 'ask_user'].includes(operation.tool); }

  async patchTask(makePatch) {
    this.host.check(this.scope);
    return this.host.serialize(this.scope, latest => {
      const existing = latest.draft?.clientTasks?.[this.jobId] || latest.messages?.find(item => item.jobId === this.jobId && item.clientTask)?.clientTask || {};
      return { draft: { ...latest.draft, clientTasks: { ...latest.draft?.clientTasks,
        [this.jobId]: { ...existing, kind: 'agent', ...makePatch(existing) } } } };
    });
  }
  snapshot() {
    const message = this.message;
    return { execution: copy(message), pendingSync: copy(message.pendingSync || []),
      executingOperation: message.executingOperation ? copy(Array.isArray(message.executingOperation) ? message.executingOperation : [message.executingOperation]) : [], appliedStep: message.appliedStep };
  }
  persist() {
    // Noncritical UI writes may queue. Paid boundaries await their own latest-based CAS.
    if (!this.message || !this.coreIsCurrent()) return;
    const snapshot = this.snapshot();
    void this.patchTask(() => snapshot).catch(error => { this.savingError = error; });
  }
  async coreBeforeExecute() {
    await this.patchTask(() => this.snapshot());
    this.host.check(this.scope);
  }
  async coreSaveResults() {
    await this.patchTask(() => this.snapshot());
    this.host.check(this.scope);
    return true;
  }
  queueOperationResult(message, operation, executionId, success, result) {
    (message.pendingSync ||= []).push({ operation: copy(operation), executionId, success, result: copy(result), phase: 'save' });
    message.status = 'sync_pending';
    delete message.completion;
  }
  async corePrepareImageJob(job, slot) {
    if (this.recovered) throw new Error('恢复观察不创建新图片任务');
    job.parentJobId = this.jobId;
    await this.host.serialize(this.scope, latest => ({ jobIds: [...new Set([...(latest.jobIds || []), job.jobId])],
      draft: { ...latest.draft, clientTasks: { ...latest.draft?.clientTasks,
        [job.jobId]: { kind: 'image', parentJobId: this.jobId, request: copy(job.request), index: slot.index, snapshot: copy(job.snapshot) } } } }));
    this.host.check(this.scope);
    this.host.updateJob({ jobId: job.jobId, kind: 'image', parentJobId: this.jobId, conversationId: this.scope.id, status: 'generating' }, this.scope);
  }
  async authorizeAgentOperation(message, operation, approved) {
    if (['plan_update', 'ask_user'].includes(operation.tool)) return null;
    if (this.recovered) throw new Error('已核对原任务；恢复观察不授权新操作');
    if (operation.tool !== 'generate_images') throw new Error(`独立会话不执行工具：${operation.tool}`);
    if (!operation.operationId) throw new Error('缺少操作 ID，已停止执行');
    const task = this.host.metadata(this.jobId);
    if (task?.authorizationIntent || task?.executingOperation?.some(marker => marker.operationId === operation.operationId) || task?.pendingSync?.length) throw new Error('操作授权或执行状态未确认，已冻结；请核对原任务');
    await this.patchTask(() => ({ authorizationIntent: { operationId: operation.operationId, approved: true }, ...this.snapshot() }));
    const permit = await this.host.request(`/api/agent/chat/jobs/${encodeURIComponent(this.jobId)}/operations`, this.scope, 'POST', {
      operationId: operation.operationId, approved: true, canvasContext: this.host.context(this.scope.id),
    });
    this.host.check(this.scope);
    if (permit.ok !== true || !permit.executionId || (permit.operation?.operationId && permit.operation.operationId !== operation.operationId) || permit.operation?.tool !== 'generate_images') throw new Error('服务端操作授权无效，已冻结');
    await this.patchTask(existing => ({ authorizationIntent: null,
      executingOperation: [...(existing.executingOperation || []), { operationId: operation.operationId, executionId: permit.executionId }] }));
    return permit;
  }
  async reportAgentOperation(message, operation, executionId, success, result) {
    // Persist exact complete result and phase before sending an idempotent receipt.
    if (this.recovered && (!this.hasCompletePendingSync(message) || !message.pendingSync.some(entry =>
      entry.executionId === executionId && entry.operation.operationId === operation.operationId && entry.success === success
      && JSON.stringify(entry.result) === JSON.stringify(result)))) throw new Error('恢复观察仅补报完整旧执行结果');
    await this.patchTask(() => this.snapshot());
    await this.host.request(`/api/agent/chat/jobs/${encodeURIComponent(this.jobId)}/operations/result`, this.scope, 'POST', {
      operationId: operation.operationId, executionId, success, result, canvasContext: this.host.context(this.scope.id),
    });
  }
  async syncOperationResults(message) {
    const synced = await super.syncOperationResults(message);
    await this.patchTask(() => this.snapshot());
    if (!synced && this.coreIsCurrent()) throw new Error(message.operationError || '结果回执未确认，已冻结');
    return synced;
  }
  requestReadScope() { return { allowedNodeIds: [] }; }
  async executeOperation(operation, refs, allowed, session, override) {
    if (operation.tool === 'generate_images') return this.generateImages(operation.args || {}, session, override);
    if (operation.tool === 'plan_update') return { plan: copy(operation.args?.items || []) };
    if (operation.tool === 'ask_user') return copy(operation.args || {});
    throw new Error(`独立会话不执行工具：${operation.tool}`);
  }
  coreValidateAgentPayload(payload) { this.host.source(payload, this.scope); }
  async httpFetch(url, init = {}) {
    this.host.check(this.scope);
    const method = init.method || 'GET';
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    if (this.recovered && method !== 'GET') throw new Error('恢复观察只查询原任务');
    if (method === 'POST' && url.includes('/generate/image/jobs/')) {
      for (const ref of body.referenceImages || []) this.corePersistImage(ref);
      if (body.conversationId !== this.scope.id || body.projectId) throw new Error('图片请求来源无法确认');
    }
    const payload = await this.host.request(url, { ...this.scope, signal: init.signal || this.scope.signal }, method, body);
    if (!url.endsWith('/operations') && !url.endsWith('/operations/result')) {
      this.host.source(payload, this.scope);
      if (payload.jobId !== decodeURIComponent(url.split('/').at(-1))) throw new Error('任务 ID 与原请求不匹配');
      const kind = url.includes('/generate/image/') ? 'image' : 'agent';
      this.host.adoptJob(payload, kind, this.scope);
    }
    return { ok: true, status: 200, json: async () => payload };
  }

  run(initial, recovered = false) {
    if (this.runner) return this.runner;
    this.runner = this.observe(initial, recovered).finally(() => { this.runner = null; });
    return this.runner;
  }
  async observe(initial, recovered) {
    this.recovered = recovered;
    const task = this.host.metadata(this.jobId) || {};
    this.message = { id: this.jobId, role: 'assistant', content: '', operations: [], results: [], images: [],
      ...copy(task.execution || {}), agentJobId: this.jobId,
      agentRequest: { protocolVersion: 3, message: '', ...copy(task.request || {}) } };
    const previousImages = this.host.previousImages();
    this.sessionRecord.messages = [{ role: 'assistant', images: previousImages },
      { role: 'user', content: task.request?.message || '', attachments: this.settings.attachments || [] }, this.message];
    const message = this.message;
    this.setBusy(this.jobId, true);
    try {
      if (recovered) {
        message.pendingSync = copy(task.pendingSync || message.pendingSync || []);
        const markers = task.executingOperation || message.executingOperation;
        message.executingOperation = markers?.length === 0 ? undefined : copy(markers);
        const recoveredReceipt = this.hasCompletePendingSync(message);
        if (recoveredReceipt) await this.syncOperationResults(message);
        if ((!recoveredReceipt && initial?.status === 'waiting_client') || task.authorizationIntent || message.executingOperation) throw new Error('已核对原任务；操作授权或执行状态未确认，未自动执行');
        if (initial?.status === 'waiting_user') delete message.appliedStep;
      }
      if (initial && ['success', 'error', 'cancelled', 'interrupted'].includes(initial.status)) { await this.host.refresh(this.scope); return; }
      await this.runAgentLoop(this.sessionRecord, message, message.agentRequest, { signal: this.scope.signal }, false);
      if (message.status === 'waiting_user') {
        this.host.updateJob({ jobId: this.jobId, question: { conversationId: this.scope.id, jobId: this.jobId, ...copy(message.question) } }, this.scope);
        this.host.onQuestion?.({ conversationId: this.scope.id, jobId: this.jobId, ...copy(message.question) });
      }
      await this.patchTask(() => this.snapshot());
      await this.host.refresh(this.scope);
    } finally { this.setBusy(this.jobId, false); }
  }
}
