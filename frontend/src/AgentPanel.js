const MAX_OPERATIONS = 60;
const MAX_CREATED_NODES = 24;
const AGENT_JOB_POLL_MS = 800;
const GENERATION_KEYS = new Set([
  'count', 'quality', 'resolution', 'ratio', 'fitImage', 'customRatioWidth',
  'customRatioHeight', 'customWidth', 'customHeight', 'alignTo16',
]);
const GENERATION_RATIOS = new Set(['自动', '1:1', '2:3', '3:2', '4:3', '3:4', '16:9', '9:16', '21:9', '9:21', '3:1', '1:3', '自定义']);
const GENERATION_RESOLUTIONS = new Set(['1K', '2K', '4K']);
const GENERATION_QUALITIES = new Set(['自动', '低', '中', '高']);
const LAYOUT_ACTIONS = new Set([
  'left', 'right', 'top', 'bottom', 'center-x', 'center-y',
  'distribute-x', 'distribute-y', 'arrange',
]);

const clone = (value) => JSON.parse(JSON.stringify(value));
const uid = (prefix) => `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
const text = (value, limit = 20000) => String(value ?? '').slice(0, limit);

const OPERATION_LABELS = {
  create_node: '创建节点',
  update_node: '修改节点',
  duplicate_nodes: '复制节点',
  delete_nodes: '删除节点',
  move_nodes: '移动节点',
  resize_node: '调整节点尺寸',
  connect_nodes: '创建连线',
  disconnect_nodes: '删除连线',
  layout_nodes: '排列节点',
  focus_nodes: '定位节点',
  run_text_generation: '运行文本生成',
  run_image_generation: '运行图片生成',
  stop_generation: '停止生成',
  retry_generation: '重试生成',
};

export class AgentPanel {
  constructor(state, icons = {}) {
    this.state = state;
    this.icons = icons;
    this.apiSettings = { activePlatformId: '', platforms: [] };
    this.settings = { mode: 'ask', textPlatformId: '', textModel: '', imagePlatformId: '', imageModel: '' };
    this.draftAttachments = [];
    this.busySessions = new Set();
    this.controllers = new Map();
    this.activeGenerationIds = new Map();
    this.deleteSessionId = '';
    this.sessionMenuOpen = false;
    this.resumingMessages = new Set();
    this.createRoot();
    this.bind();
    void this.loadSettings();
  }

  createRoot() {
    const root = document.createElement('aside');
    root.id = 'agent-panel';
    root.hidden = true;
    root.innerHTML = `
      <header class="agent-header">
        <button class="agent-icon-button" type="button" data-agent-action="sessions" aria-label="会话列表" title="会话列表">☰</button>
        <h2>Agent</h2>
        <button class="agent-icon-button" type="button" data-agent-action="new-session" aria-label="新建会话" title="新建会话">＋</button>
        <button class="agent-icon-button" type="button" data-agent-action="close" aria-label="关闭" title="关闭">×</button>
      </header>
      <div class="agent-session-menu" hidden></div>
      <div class="agent-messages" aria-live="polite"></div>
      <form class="agent-compose">
        <div class="agent-attachments"></div>
        <div class="agent-input-row">
          <textarea class="agent-input" rows="2" maxlength="20000" placeholder="描述创作需求，或让 Agent 操作已发送的节点" aria-label="发送给 Agent"></textarea>
          <button class="agent-send" type="submit">发送</button>
        </div>
        <footer class="agent-footer">
          <label><span class="sr-only">执行模式</span><select class="agent-mode" aria-label="执行模式"><option value="ask">询问执行</option><option value="auto">自动执行</option></select></label>
          <div class="agent-models">
            <label><span>文本</span><select class="agent-text-model" aria-label="Agent 文本模型"></select></label>
            <label><span>图片</span><select class="agent-image-model" aria-label="Agent 图片模型"></select></label>
          </div>
        </footer>
      </form>`;
    document.getElementById('ui-overlay')?.appendChild(root);
    this.root = root;
    this.messagesEl = root.querySelector('.agent-messages');
    this.attachmentsEl = root.querySelector('.agent-attachments');
    this.input = root.querySelector('.agent-input');
    this.sendButton = root.querySelector('.agent-send');
    this.sessionMenu = root.querySelector('.agent-session-menu');
    this.modeSelect = root.querySelector('.agent-mode');
    this.textModelSelect = root.querySelector('.agent-text-model');
    this.imageModelSelect = root.querySelector('.agent-image-model');
  }

  bind() {
    this.root.addEventListener('pointerdown', (event) => event.stopPropagation());
    this.root.addEventListener('click', (event) => this.handleClick(event));
    this.root.querySelector('.agent-compose').addEventListener('submit', (event) => {
      event.preventDefault();
      if (this.isBusy()) this.stop();
      else if (!this.hasPendingPlan()) void this.send();
    });
    this.input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey) return;
      event.preventDefault();
      if (!this.isBusy() && !this.hasPendingPlan()) void this.send();
    });
    this.modeSelect.addEventListener('change', () => {
      this.settings.mode = this.modeSelect.value;
      void this.saveSettings();
    });
    this.textModelSelect.addEventListener('change', () => {
      [this.settings.textPlatformId, this.settings.textModel] = this.decodeModel(this.textModelSelect.value);
      void this.saveSettings();
    });
    this.imageModelSelect.addEventListener('change', () => {
      [this.settings.imagePlatformId, this.settings.imageModel] = this.decodeModel(this.imageModelSelect.value);
      void this.saveSettings();
    });
    document.querySelector('[data-action="toggle-agent"]')?.addEventListener('click', () => this.toggle());
  }

  open() {
    this.root.hidden = false;
    document.querySelector('[data-action="toggle-agent"]')?.classList.add('is-active');
    this.render();
    this.input.focus();
  }

  close() {
    this.root.hidden = true;
    this.sessionMenuOpen = false;
    document.querySelector('[data-action="toggle-agent"]')?.classList.remove('is-active');
  }

  toggle() {
    if (this.root.hidden) this.open();
    else this.close();
  }

  loadProject(sessions = [], activeId = '') {
    this.state.agentSessions = Array.isArray(sessions) ? clone(sessions) : [];
    if (!this.state.agentSessions.length) this.state.agentSessions.push(this.newSession());
    this.state.activeAgentSessionId = this.state.agentSessions.some((item) => item.id === activeId)
      ? activeId
      : this.state.agentSessions[0].id;
    this.draftAttachments = [];
    this.render();
  }

  resumeTasks() {
    let changed = false;
    for (const session of this.state.agentSessions || []) {
      for (const message of session.messages || []) {
        if (['thinking', 'responding', 'stopping'].includes(message.status)) {
          if (message.agentJobId && message.agentRequest) {
            if (!this.resumingMessages.has(message.id)) void this.resumeAgentChatTask(session, message);
          } else {
            message.status = 'error';
            message.content += `${message.content ? '\n\n' : ''}上次对话无法恢复，请重新发送。`;
            changed = true;
          }
          continue;
        }
        if (message.status !== 'executing' || this.resumingMessages.has(message.id)) continue;
        const runs = (message.operations || []).filter((operation) => ['run_image_generation', 'retry_generation'].includes(operation.tool));
        const ids = runs.map((operation) => {
          const value = operation.args?.nodeId;
          return typeof value === 'string' && value.startsWith('$') ? Number(message.refs?.[value.slice(1)]) : Number(value);
        }).filter((id) => this.state.nodeManager?.nodes.has(id));
        if (!ids.length) {
          message.status = 'error';
          message.content += '\n\n上次任务已中断，请重试。';
          changed = true;
          continue;
        }
        this.resumingMessages.add(message.id);
        this.busySessions.add(session.id);
        Promise.all(ids.map((id) => this.waitForGeneration(id))).then(() => {
          message.images = ids.flatMap((id) => {
            const node = this.state.nodeManager.nodes.get(id);
            return (node?.data?.results || []).filter((item) => item?.status === 'success' && item.url).map((item) => ({ nodeId: id, id: item.id, url: item.url }));
          });
          const errors = ids.map((id) => this.state.nodeManager.nodes.get(id)?.data?.error).filter(Boolean);
          const success = message.images.length;
          message.completion = { status: errors.length ? 'error' : 'complete', success: errors.length ? Math.max(0, success - errors.length) : success, failed: errors.length, images: success };
          message.status = errors.length ? 'error' : 'complete';
          if (errors.length) message.content += `\n\n${errors.join('；')}`;
        }).finally(() => {
          this.resumingMessages.delete(message.id);
          this.busySessions.delete(session.id);
          session.updatedAt = Date.now();
          this.persist();
          this.render();
        });
      }
    }
    if (changed) this.persist();
    this.render();
  }

  async resumeAgentChatTask(session, message) {
    this.resumingMessages.add(message.id);
    this.setBusy(session.id, true);
    const controller = new AbortController();
    this.controllers.set(session.id, controller);
    try {
      if (message.status === 'stopping') {
        await fetch(`/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}`, { method: 'DELETE' }).catch(() => {});
        throw new DOMException('已停止', 'AbortError');
      }
      const payload = await this.pollAgentJob(message, controller, false);
      await this.applyAgentPayload(session, message, payload, controller.signal);
    } catch (error) {
      const stopped = error?.name === 'AbortError';
      delete message.currentOperation;
      delete message.agentRequest;
      message.status = stopped ? 'stopped' : 'error';
      const detail = stopped ? '用户已停止当前任务。' : error?.message || 'Agent 任务恢复失败';
      if (!message.content.includes(detail)) message.content += `${message.content ? '\n\n' : ''}${detail}`;
    } finally {
      this.controllers.delete(session.id);
      this.resumingMessages.delete(message.id);
      this.setBusy(session.id, false);
      session.updatedAt = Date.now();
      await this.state.saveProject?.(true);
      this.persist();
      this.render();
    }
  }

  waitForGeneration(id) {
    return new Promise((resolve) => {
      const check = () => {
        const node = this.state.nodeManager?.nodes.get(id);
        if (!node || node.data?.status !== 'generating') return resolve();
        setTimeout(check, 500);
      };
      check();
    });
  }

  newSession() {
    const now = Date.now();
    return { id: uid('agent-session'), title: '新会话', createdAt: now, updatedAt: now, messages: [] };
  }

  session() {
    return this.state.agentSessions?.find((item) => item.id === this.state.activeAgentSessionId) || null;
  }

  createSession() {
    const current = this.session();
    if (current && !current.messages?.length) return;
    const session = this.newSession();
    this.state.agentSessions.push(session);
    this.state.activeAgentSessionId = session.id;
    this.draftAttachments = [];
    this.persist();
    this.render();
    this.input.focus();
  }

  switchSession(id) {
    if (!this.state.agentSessions.some((item) => item.id === id)) return;
    this.state.activeAgentSessionId = id;
    this.draftAttachments = [];
    this.sessionMenuOpen = false;
    this.persist();
    this.render();
  }

  deleteSession(id) {
    if (this.busySessions.has(id)) {
      this.switchSession(id);
      this.notice('请先停止当前任务，再删除会话');
      return;
    }
    if (this.state.agentSessions.length <= 1) {
      const only = this.state.agentSessions[0];
      only.messages = [];
      only.title = '新会话';
      only.updatedAt = Date.now();
    } else {
      this.state.agentSessions = this.state.agentSessions.filter((item) => item.id !== id);
      if (this.state.activeAgentSessionId === id) this.state.activeAgentSessionId = this.state.agentSessions[0].id;
    }
    this.deleteSessionId = '';
    this.persist();
    this.render();
  }

  updateApiSettings(settings = {}) {
    this.apiSettings = clone(settings);
    this.reconcileModels();
    this.renderModels();
  }

  modelOptions(kind) {
    const key = kind === 'text' ? 'textModels' : 'imageModels';
    return (this.apiSettings.platforms || []).flatMap((platform) =>
      (platform[key] || []).map((model) => ({ platformId: platform.id, platform: platform.name, model }))
    );
  }

  reconcileModels() {
    for (const kind of ['text', 'image']) {
      const options = this.modelOptions(kind);
      const platformKey = `${kind}PlatformId`;
      const modelKey = `${kind}Model`;
      if (!options.some((item) => item.platformId === this.settings[platformKey] && item.model === this.settings[modelKey])) {
        const preferred = options.find((item) => item.platformId === this.apiSettings.activePlatformId) || options[0];
        this.settings[platformKey] = preferred?.platformId || '';
        this.settings[modelKey] = preferred?.model || '';
      }
    }
  }

  encodeModel(platformId, model) {
    return `${platformId}\u0000${model}`;
  }

  decodeModel(value) {
    return String(value || '').split('\u0000', 2);
  }

  renderModels() {
    const render = (select, kind) => {
      if (!select) return;
      const selected = this.encodeModel(this.settings[`${kind}PlatformId`], this.settings[`${kind}Model`]);
      select.replaceChildren(...this.modelOptions(kind).map((item) => {
        const option = document.createElement('option');
        option.value = this.encodeModel(item.platformId, item.model);
        option.textContent = `${item.platform} / ${item.model}`;
        option.selected = option.value === selected;
        return option;
      }));
      if (!select.options.length) {
        const option = document.createElement('option');
        option.textContent = `无可用${kind === 'text' ? '文本' : '图片'}模型`;
        option.value = '';
        select.appendChild(option);
      }
      select.title = select.selectedOptions[0]?.textContent || '';
    };
    render(this.textModelSelect, 'text');
    render(this.imageModelSelect, 'image');
    this.modeSelect.value = this.settings.mode;
  }

  async loadSettings() {
    try {
      const response = await fetch('/api/settings/agent');
      if (response.ok) this.settings = { ...this.settings, ...(await response.json()) };
    } catch {}
    this.reconcileModels();
    this.renderModels();
  }

  async saveSettings() {
    try {
      await fetch('/api/settings/agent', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(this.settings),
      });
    } catch {}
  }

  attachNodes(ids) {
    const snapshots = this.state.nodeManager?.serializeNodes() || [];
    const selectedIds = new Set(snapshots.filter((node) => ids.includes(node.id)).map((node) => node.id));
    const links = (this.state.connectionManager?.serializeConnections() || []).filter((item) => selectedIds.has(item.fromNodeId) && selectedIds.has(item.toNodeId));
    const selected = snapshots.filter((node) => selectedIds.has(node.id)).map((node) => ({
      ...this.attachment(node),
      connections: links.filter((item) => item.fromNodeId === node.id || item.toNodeId === node.id),
    }));
    if (!selected.length) return;
    selected.forEach((attachment) => {
      const index = this.draftAttachments.findIndex((item) => item.nodeId === attachment.nodeId);
      if (index >= 0) this.draftAttachments[index] = attachment;
      else this.draftAttachments.push(attachment);
    });
    this.open();
    this.renderAttachments();
    this.input.focus();
  }

  attachment(node) {
    const data = node.data || {};
    const imageUrls = [];
    if (data.image) imageUrls.push(data.image);
    (data.results || []).forEach((result) => {
      if (result?.status === 'success' && result.url) imageUrls.push(result.url);
    });
    (data.images || []).forEach((image) => {
      if (image?.url) imageUrls.push(image.url);
    });
    const params = {};
    if (node.type === 'image-generation') {
      GENERATION_KEYS.forEach((key) => { if (data[key] != null) params[key] = data[key]; });
      params.platformId = data.platformId || '';
      params.model = data.model || '';
    }
    return {
      nodeId: node.id,
      type: node.type,
      label: node.type === 'text' ? `文本 #${node.id}` : node.type === 'preview' ? `预览 #${node.id}` : `图片 #${node.id}`,
      text: text(data.text),
      prompt: text(data.prompt),
      params,
      imageUrls: [...new Set(imageUrls)].slice(0, 16),
      snapshot: node,
    };
  }

  activeAttachments() {
    return (this.session()?.messages || []).flatMap((message) => message.attachments || []);
  }

  async send() {
    const content = this.input.value.trim();
    if (!content || this.isBusy()) return;
    if (!this.settings.textPlatformId || !this.settings.textModel) return this.notice('请先选择可用的文本模型');
    const session = this.session();
    if (!session) return;
    const attachments = clone(this.draftAttachments);
    const userMessage = { id: uid('message'), role: 'user', content, attachments, createdAt: Date.now() };
    session.messages.push(userMessage);
    if (session.title === '新会话') session.title = content.slice(0, 20);
    session.updatedAt = Date.now();
    this.input.value = '';
    this.draftAttachments = [];
    this.setBusy(session.id, true);
    this.persist();
    this.render();

    const controller = new AbortController();
    this.controllers.set(session.id, controller);
    let assistant = null;
    try {
      const history = session.messages.slice(0, -1).slice(-24).map(({ role, content: messageContent, operations: priorOperations, results }) => ({
        role,
        content: `${messageContent || ''}${priorOperations?.length ? `\n\n画布操作：${priorOperations.map((item) => item.tool).join('、')}` : ''}${results?.some((item) => !item.success) ? '\n部分操作失败。' : ''}`,
      }));
      const contextAttachments = [...new Map(this.activeAttachments().map((attachment) => [attachment.nodeId, attachment])).values()];
      const agentRequest = {
        projectId: this.state.projectId,
        platformId: this.settings.textPlatformId,
        model: this.settings.textModel,
        imagePlatformId: this.settings.imagePlatformId,
        imageModel: this.settings.imageModel,
        message: content,
        history,
        attachments: contextAttachments.map(({ snapshot, ...attachment }) => attachment),
      };
      assistant = {
        id: uid('message'), role: 'assistant', content: '', operations: [],
        pendingOperations: [], results: [], images: [], refs: {}, baselines: this.attachmentBaselines(contextAttachments),
        agentJobId: uid('agent-job'), agentRequest, executionMode: this.settings.mode,
        createdAt: Date.now(), status: 'thinking',
      };
      session.messages.push(assistant);
      session.updatedAt = Date.now();
      await this.state.saveProject?.(true);
      this.render();
      const payload = await this.pollAgentJob(assistant, controller, true);
      await this.applyAgentPayload(session, assistant, payload, controller.signal);
    } catch (error) {
      const stopped = error?.name === 'AbortError';
      if (assistant) {
        delete assistant.currentOperation;
        delete assistant.agentRequest;
        assistant.status = stopped ? 'stopped' : 'error';
        assistant.content += `${assistant.content ? '\n\n' : ''}${stopped ? '用户已停止当前任务。' : error?.message || 'Agent 请求失败'}`;
      } else {
        session.messages.push({ id: uid('message'), role: 'assistant', content: stopped ? '用户已停止当前任务。' : error?.message || 'Agent 请求失败', status: stopped ? 'stopped' : 'error', createdAt: Date.now() });
      }
    } finally {
      this.controllers.delete(session.id);
      this.setBusy(session.id, false);
      session.updatedAt = Date.now();
      this.persist();
      this.render();
    }
  }

  async pollAgentJob(message, controller, create = false) {
    let createJob = create;
    while (!controller.signal.aborted) {
      const response = await fetch(`/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}`, {
        method: createJob ? 'POST' : 'GET',
        headers: createJob ? { 'Content-Type': 'application/json' } : undefined,
        body: createJob ? JSON.stringify(message.agentRequest) : undefined,
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (!createJob && response.status === 404 && message.agentRequest) {
          createJob = true;
          continue;
        }
        throw new Error(payload.detail || `Agent 任务请求失败（HTTP ${response.status}）`);
      }
      if (payload.status === 'success' && payload.result) return payload.result;
      if (payload.status === 'cancelled') throw new DOMException('已停止', 'AbortError');
      if (payload.status === 'error' || payload.status === 'interrupted') throw new Error(payload.error || 'Agent 任务失败');
      createJob = false;
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException('已停止', 'AbortError'));
        };
        const timer = setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, AGENT_JOB_POLL_MS);
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    throw new DOMException('已停止', 'AbortError');
  }

  async applyAgentPayload(session, assistant, payload, signal) {
    const operations = Array.isArray(payload.operations) ? payload.operations.slice(0, MAX_OPERATIONS) : [];
    assistant.status = 'responding';
    this.render();
    await this.revealMessage(assistant, text(payload.reply), session.id, signal);
    assistant.operations = operations;
    delete assistant.agentRequest;
    assistant.status = operations.length ? 'planned' : 'complete';
    if (!operations.length) return;
    if ((assistant.executionMode || this.settings.mode) === 'ask') {
      assistant.pendingOperations = operations;
      assistant.status = 'pending';
      return;
    }
    const safe = operations.filter((operation) => !this.requiresConfirmation(operation));
    const risky = operations.filter((operation) => this.requiresConfirmation(operation));
    if (safe.length) await this.execute(assistant, safe, session.id);
    if (assistant.status === 'stopped') return;
    if (risky.length) {
      delete assistant.completion;
      assistant.pendingOperations = risky;
      assistant.status = 'pending';
    }
  }

  async revealMessage(message, content, sessionId, signal) {
    const value = content || '已完成。';
    for (let index = 0; index < value.length; index += 12) {
      if (signal.aborted) throw new DOMException('已停止', 'AbortError');
      message.content = value.slice(0, index + 12);
      if (this.state.activeAgentSessionId === sessionId && !this.root.hidden) this.renderMessages();
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    message.content = value;
  }

  requiresConfirmation(operation) {
    if (['delete_nodes', 'disconnect_nodes'].includes(operation?.tool)) return true;
    if (operation?.tool !== 'update_node') return false;
    const nodeId = operation.args?.nodeId;
    if (typeof nodeId === 'string' && nodeId.startsWith('$')) return false;
    const patch = operation.args?.patch || {};
    return 'text' in patch || 'prompt' in patch;
  }

  async execute(message, operations, sessionId = this.state.activeAgentSessionId) {
    const session = this.state.agentSessions.find((item) => item.id === sessionId);
    if (!session || !operations.length) return;
    message.pendingOperations = [];
    message.status = 'executing';
    message.results ||= [];
    message.refs ||= {};
    this.setBusy(session.id, true);
    this.render();
    const sessionAttachments = (session.messages || []).flatMap((item) => item.attachments || []);
    const allowed = new Set(sessionAttachments.map((item) => Number(item.nodeId)).filter(Number.isFinite));
    Object.values(message.refs).forEach((id) => allowed.add(Number(id)));
    let created = Object.keys(message.refs).length;
    this.state.beginHistoryBatch?.();
    try {
      for (const operation of operations) {
        if (!this.busySessions.has(session.id)) break;
        message.currentOperation = operation.tool;
        this.render();
        try {
          this.assertFresh(operation, message.baselines || {}, message.refs);
          if (operation.tool === 'create_node' && ++created > MAX_CREATED_NODES) throw new Error(`单次最多创建 ${MAX_CREATED_NODES} 个节点`);
          const result = await this.executeOperation(operation, message.refs, allowed, session);
          message.results.push({ tool: operation.tool, success: true, ...result });
          (result?.nodeIds || (result?.nodeId ? [result.nodeId] : [])).forEach((id) => {
            allowed.add(Number(id));
            const current = this.state.nodeManager.serializeNodes().find((node) => node.id === Number(id));
            if (current) message.baselines[id] = JSON.stringify(current);
          });
          if (result?.images?.length) message.images.push(...result.images);
        } catch (error) {
          message.results.push({ tool: operation.tool, success: false, error: error?.message || '操作失败' });
        }
        this.render();
      }
      delete message.currentOperation;
      const success = (message.results || []).filter((item) => item.success).length;
      const failed = (message.results || []).filter((item) => !item.success).length;
      const stopped = !this.busySessions.has(session.id);
      message.completion = {
        status: stopped ? 'stopped' : 'complete',
        success,
        failed,
        images: message.images?.length || 0,
      };
      message.status = stopped ? 'stopped' : 'complete';
    } finally {
      delete message.currentOperation;
      this.state.endHistoryBatch?.();
      this.setBusy(session.id, false);
      session.updatedAt = Date.now();
      await this.state.saveProject?.(true);
      this.persist();
      this.render();
    }
  }

  attachmentBaselines(attachments = this.activeAttachments()) {
    return Object.fromEntries(attachments.filter((item) => item?.snapshot?.id).map((item) => [item.snapshot.id, JSON.stringify(item.snapshot)]));
  }

  operationNodeIds(operation, refs) {
    const args = operation.args || {};
    const values = [args.nodeId, ...(Array.isArray(args.nodeIds) ? args.nodeIds : []), args.fromNodeId, args.toNodeId].filter((value) => value != null);
    return values.map((value) => typeof value === 'string' && value.startsWith('$') ? Number(refs[value.slice(1)]) : Number(value)).filter(Number.isFinite);
  }

  assertFresh(operation, baselines, refs) {
    for (const id of this.operationNodeIds(operation, refs)) {
      if (!baselines[id]) continue;
      const current = this.state.nodeManager.serializeNodes().find((node) => node.id === id);
      if (!current || JSON.stringify(current) !== baselines[id]) throw new Error(`节点 #${id} 已变化，已跳过`);
    }
  }

  resolveNodeId(value, refs, allowed) {
    const id = typeof value === 'string' && value.startsWith('$') ? Number(refs[value.slice(1)]) : Number(value);
    if (!Number.isFinite(id) || !allowed.has(id) || !this.state.nodeManager?.nodes.has(id)) throw new Error(`节点不可用：${value}`);
    return id;
  }

  resolveNodeIds(values, refs, allowed) {
    const list = Array.isArray(values) ? values : [values];
    return [...new Set(list.map((value) => this.resolveNodeId(value, refs, allowed)))];
  }

  placement(index = 0, session = this.session()) {
    const attached = this.draftAttachments.at(-1) || (session?.messages || []).flatMap((message) => message.attachments || []).at(-1);
    const anchor = attached && this.state.nodeManager?.nodes.get(Number(attached.nodeId));
    if (anchor) return { x: anchor.x + anchor.w + 80 + (index % 3) * 340, y: anchor.y + Math.floor(index / 3) * 260 };
    const rect = this.state.app.canvas.getBoundingClientRect();
    return {
      x: (rect.width / 2 - this.state.position.x) / this.state.scale - 150 + (index % 3) * 340,
      y: (rect.height / 2 - this.state.position.y) / this.state.scale - 100 + Math.floor(index / 3) * 260,
    };
  }

  async executeOperation(operation, refs, allowed, session) {
    const args = operation.args || {};
    const nodes = this.state.nodeManager;
    const connections = this.state.connectionManager;
    switch (operation.tool) {
      case 'create_node': {
        const type = args.type === 'preview' ? 'preview' : args.type === 'text' ? 'text' : 'image-generation';
        const point = this.placement(Object.keys(refs).length, session);
        const id = nodes.createNode(type, point.x, point.y);
        const ref = text(args.ref || `n${id}`, 64).replace(/^\$/, '');
        refs[ref] = id;
        allowed.add(id);
        this.applyPatch(id, { ...(args.params || {}), text: args.text, prompt: args.prompt }, false);
        return { nodeId: id, nodeIds: [id], ref };
      }
      case 'update_node': {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        this.applyPatch(id, args.patch || {}, true);
        return { nodeId: id };
      }
      case 'duplicate_nodes': {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        const selected = new Set(ids);
        const snapshots = nodes.serializeNodes().filter((node) => selected.has(node.id));
        const links = connections.serializeConnections().filter((item) => selected.has(item.fromNodeId) && selected.has(item.toNodeId));
        const map = nodes.duplicateSnapshots(snapshots, links, 32, 32, false);
        const copies = [...map.values()];
        copies.forEach((id) => allowed.add(id));
        return { nodeIds: copies };
      }
      case 'delete_nodes': {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        ids.forEach((id) => nodes.deleteNode(id, false));
        return { nodeIds: ids };
      }
      case 'move_nodes': {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        const dx = Number(args.dx);
        const dy = Number(args.dy);
        ids.forEach((id, index) => {
          const node = nodes.nodes.get(id);
          const x = Number.isFinite(Number(args.x)) ? Number(args.x) + index * 24 : node.x + (Number.isFinite(dx) ? dx : 0);
          const y = Number.isFinite(Number(args.y)) ? Number(args.y) + index * 24 : node.y + (Number.isFinite(dy) ? dy : 0);
          node.x = Math.max(-100000, Math.min(100000, x));
          node.y = Math.max(-100000, Math.min(100000, y));
          node.container.style.left = `${node.x}px`;
          node.container.style.top = `${node.y}px`;
        });
        connections.redraw();
        nodes.requestMinimapRender();
        return { nodeIds: ids };
      }
      case 'resize_node': {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        const node = nodes.nodes.get(id);
        node.w = Math.max(node.minW || 160, Math.min(4096, Number(args.width) || node.w));
        node.h = Math.max(node.minH || 120, Math.min(4096, Number(args.height) || node.h));
        node.container.style.width = `${node.w}px`;
        node.container.style.height = `${node.h}px`;
        connections.redraw();
        return { nodeId: id };
      }
      case 'connect_nodes': {
        const from = this.resolveNodeId(args.fromNodeId, refs, allowed);
        const to = this.resolveNodeId(args.toNodeId, refs, allowed);
        if (!connections.createConnection(from, to, false)) throw new Error('无法创建连线');
        return { nodeIds: [from, to] };
      }
      case 'disconnect_nodes': {
        const from = this.resolveNodeId(args.fromNodeId, refs, allowed);
        const to = this.resolveNodeId(args.toNodeId, refs, allowed);
        if (!connections.removeConnection(from, to)) throw new Error('连线不存在');
        return { nodeIds: [from, to] };
      }
      case 'layout_nodes': {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        if (!LAYOUT_ACTIONS.has(args.action)) throw new Error('布局方式无效');
        nodes.restoreSelection(ids);
        if (!nodes.applyLayoutAction(args.action)) throw new Error('当前节点无法执行该布局');
        return { nodeIds: ids };
      }
      case 'focus_nodes': {
        const ids = this.resolveNodeIds(args.nodeIds, refs, allowed);
        nodes.restoreSelection(ids);
        this.state.focusSelection?.();
        return { nodeIds: ids };
      }
      case 'run_text_generation': {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        const node = nodes.nodes.get(id);
        if (node.type !== 'text') throw new Error('目标不是文本节点');
        node.data.platformId = this.settings.textPlatformId;
        node.data.model = this.settings.textModel;
        await nodes.runTextGeneration(id);
        if (node.data.textError) throw new Error(node.data.textError);
        return { nodeId: id };
      }
      case 'run_image_generation':
      case 'retry_generation': {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        const node = nodes.nodes.get(id);
        if (node.type !== 'image-generation') throw new Error('目标不是图片生成节点');
        if (!this.settings.imagePlatformId || !this.settings.imageModel) throw new Error('请先选择可用的图片模型');
        node.data.platformId = this.settings.imagePlatformId;
        node.data.model = this.settings.imageModel;
        this.activeGenerationIds.get(session.id)?.add(id);
        await nodes.runGeneration(id);
        this.activeGenerationIds.get(session.id)?.delete(id);
        if (node.data.status === 'error') throw new Error(node.data.error || '图片生成失败');
        const images = (node.data.results || []).filter((item) => item?.status === 'success' && item.url).map((item) => ({ nodeId: id, id: item.id, url: item.url }));
        return { nodeId: id, images };
      }
      case 'stop_generation': {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        await nodes.stopGeneration(id);
        return { nodeId: id };
      }
      default:
        throw new Error(`不支持的操作：${operation.tool}`);
    }
  }

  applyPatch(id, patch, requireExisting) {
    const node = this.state.nodeManager.nodes.get(id);
    if (!node || !patch || typeof patch !== 'object') throw new Error('节点修改参数无效');
    if (patch.text != null) {
      if (node.type !== 'text') throw new Error('只有文本节点可以设置文本');
      this.state.nodeManager.setNodeText(id, text(patch.text));
    }
    if (patch.prompt != null) {
      if (!['text', 'image-generation'].includes(node.type)) throw new Error('当前节点不支持提示词');
      this.state.nodeManager.setNodePrompt(id, text(patch.prompt));
    }
    if (node.type === 'image-generation') {
      GENERATION_KEYS.forEach((key) => {
        if (!(key in patch)) return;
        let value = patch[key];
        if (key === 'count') value = Math.max(1, Math.min(4, Number(value) || 1));
        else if (['customWidth', 'customHeight'].includes(key)) value = Math.max(16, Math.min(8192, Number(value) || 1024));
        else if (['customRatioWidth', 'customRatioHeight'].includes(key)) value = Math.max(1, Math.min(100, Number(value) || 1));
        else if (['fitImage', 'alignTo16'].includes(key)) value = value === true || value === 'true';
        else if (key === 'resolution') value = GENERATION_RESOLUTIONS.has(String(value).toUpperCase()) ? String(value).toUpperCase() : node.data.resolution;
        else if (key === 'quality') value = GENERATION_QUALITIES.has(value) ? value : node.data.quality;
        else if (key === 'ratio') value = GENERATION_RATIOS.has(value) ? value : node.data.ratio;
        node.data[key] = value;
      });
      node.data.platformId = this.settings.imagePlatformId;
      node.data.model = this.settings.imageModel;
      this.state.nodeManager.calculateGenerationSize(node);
      this.state.nodeManager.refreshGenerationNode(node);
    } else if (node.type === 'text') {
      node.data.platformId = this.settings.textPlatformId;
      node.data.model = this.settings.textModel;
      this.state.nodeManager.refreshNode(node);
    }
    if (requireExisting) this.state.scheduleHistoryCapture?.();
  }

  stop() {
    const session = this.session();
    if (!session) return;
    const active = [...(session.messages || [])].reverse().find((message) => ['thinking', 'responding', 'executing'].includes(message.status));
    if (active) {
      active.status = 'stopping';
      if (active.agentJobId && active.agentRequest) void fetch(`/api/agent/chat/jobs/${encodeURIComponent(active.agentJobId)}`, { method: 'DELETE' }).catch(() => {});
    }
    void this.state.saveProject?.(true);
    this.controllers.get(session.id)?.abort();
    this.busySessions.delete(session.id);
    for (const id of this.activeGenerationIds.get(session.id) || []) void this.state.nodeManager.stopGeneration(id);
    this.activeGenerationIds.delete(session.id);
    this.render();
  }

  setBusy(sessionId, busy) {
    if (busy) {
      this.busySessions.add(sessionId);
      this.activeGenerationIds.set(sessionId, this.activeGenerationIds.get(sessionId) || new Set());
    } else {
      this.busySessions.delete(sessionId);
      this.activeGenerationIds.delete(sessionId);
    }
    this.renderComposer();
  }

  isBusy() {
    return this.busySessions.has(this.state.activeAgentSessionId);
  }

  hasPendingPlan() {
    return Boolean(this.session()?.messages?.some((message) => message.status === 'pending'));
  }

  persist() {
    void this.state.saveProject?.();
  }

  notice(content) {
    const session = this.session();
    session?.messages.push({ id: uid('message'), role: 'assistant', content, status: 'error', createdAt: Date.now() });
    this.persist();
    this.render();
  }

  handleClick(event) {
    const action = event.target.closest('[data-agent-action]')?.dataset.agentAction;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'close') return this.close();
    if (action === 'sessions') {
      this.sessionMenuOpen = !this.sessionMenuOpen;
      return this.renderSessions();
    }
    if (action === 'new-session') return this.createSession();
    if (action === 'switch-session') return this.switchSession(event.target.closest('[data-session-id]').dataset.sessionId);
    if (action === 'delete-session') {
      this.deleteSessionId = event.target.closest('[data-session-id]').dataset.sessionId;
      return this.renderSessions();
    }
    if (action === 'cancel-delete-session') {
      this.deleteSessionId = '';
      return this.renderSessions();
    }
    if (action === 'confirm-delete-session') return this.deleteSession(event.target.closest('[data-session-id]').dataset.sessionId);
    if (action === 'remove-attachment') {
      const id = Number(event.target.closest('[data-node-id]').dataset.nodeId);
      this.draftAttachments = this.draftAttachments.filter((item) => item.nodeId !== id);
      return this.renderAttachments();
    }
    if (action === 'execute-plan') {
      const message = this.session()?.messages.find((item) => item.id === event.target.closest('[data-message-id]').dataset.messageId);
      if (message) void this.execute(message, message.pendingOperations || []);
      return;
    }
    if (action === 'cancel-plan') {
      const message = this.session()?.messages.find((item) => item.id === event.target.closest('[data-message-id]').dataset.messageId);
      if (message) {
        message.pendingOperations = [];
        message.status = 'cancelled';
        this.persist();
        this.render();
      }
      return;
    }
    if (action === 'locate-node') {
      const id = Number(event.target.closest('[data-node-id]').dataset.nodeId);
      if (this.state.nodeManager.nodes.has(id)) {
        this.state.nodeManager.restoreSelection([id]);
        this.state.focusSelection?.();
      }
      return;
    }
    if (action === 'open-result') {
      const message = this.session()?.messages.find((item) => item.id === event.target.closest('[data-message-id]').dataset.messageId);
      const imageId = event.target.closest('[data-image-id]').dataset.imageId;
      const image = message?.images?.find((item) => String(item.id) === imageId);
      if (image) this.state.imageLightbox?.open({ nodeId: image.nodeId, imageId: image.id, images: message.images });
    }
  }

  render() {
    if (!this.root || this.root.hidden) return;
    this.renderSessions();
    this.renderMessages();
    this.renderAttachments();
    this.renderComposer();
    this.renderModels();
  }

  renderSessions() {
    this.sessionMenu.hidden = !this.sessionMenuOpen;
    if (!this.sessionMenuOpen) return;
    this.sessionMenu.replaceChildren(...this.state.agentSessions.map((session) => {
      const row = document.createElement('div');
      row.className = `agent-session-row${session.id === this.state.activeAgentSessionId ? ' is-active' : ''}`;
      row.dataset.sessionId = session.id;
      if (this.deleteSessionId === session.id) {
        row.innerHTML = '<span>删除这个会话？</span><button data-agent-action="confirm-delete-session">删除</button><button data-agent-action="cancel-delete-session">取消</button>';
      } else {
        const open = document.createElement('button');
        open.dataset.agentAction = 'switch-session';
        open.textContent = session.title || '新会话';
        const remove = document.createElement('button');
        remove.dataset.agentAction = 'delete-session';
        remove.setAttribute('aria-label', '删除会话');
        remove.textContent = '×';
        row.append(open, remove);
      }
      return row;
    }));
  }

  renderMessages() {
    const session = this.session();
    this.messagesEl.replaceChildren(...(session?.messages || []).map((message) => {
      const item = document.createElement('article');
      item.className = `agent-message agent-message-${message.role} is-${message.status || 'complete'}`;
      item.dataset.messageId = message.id;
      const status = this.messageStatus(message);
      if (status) {
        const indicator = document.createElement('div');
        indicator.className = 'agent-message-status';
        indicator.innerHTML = '<i aria-hidden="true"></i><span></span>';
        indicator.querySelector('span').textContent = status;
        item.appendChild(indicator);
      }
      if (message.completion) {
        const completion = document.createElement('div');
        completion.className = `agent-message-completion is-${message.completion.status}`;
        const { success = 0, failed = 0, images = 0 } = message.completion;
        completion.textContent = message.completion.status === 'stopped'
          ? `任务已停止 · 已完成 ${success} 项操作`
          : `任务完成 · ${success} 项成功${failed ? `，${failed} 项失败` : ''}${images ? ` · 生成 ${images} 张图片` : ''}`;
        item.appendChild(completion);
      }
      if (message.content) {
        const content = document.createElement('div');
        content.className = 'agent-message-content';
        content.textContent = message.content;
        item.appendChild(content);
      }
      if (message.attachments?.length) {
        const attachments = document.createElement('div');
        attachments.className = 'agent-message-attachments';
        message.attachments.forEach((attachment) => {
          const chip = document.createElement('span');
          chip.textContent = attachment.label;
          attachments.appendChild(chip);
        });
        item.appendChild(attachments);
      }
      if (message.operations?.length) item.appendChild(this.renderPlan(message));
      if (message.images?.length) {
        const gallery = document.createElement('div');
        gallery.className = 'agent-results';
        message.images.forEach((image) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.agentAction = 'open-result';
          button.dataset.imageId = image.id;
          const preview = document.createElement('img');
          preview.src = image.url;
          preview.alt = '生成结果';
          const locate = document.createElement('span');
          locate.dataset.agentAction = 'locate-node';
          locate.dataset.nodeId = image.nodeId;
          locate.textContent = '定位到节点';
          button.append(preview, locate);
          gallery.appendChild(button);
        });
        item.appendChild(gallery);
      }
      return item;
    }));
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    const pending = [...(session?.messages || [])].reverse().find((message) => message.status === 'pending');
    if (pending) {
      const ids = [...new Set((pending.pendingOperations || []).flatMap((operation) => this.operationNodeIds(operation, pending.refs || {})))].filter((id) => this.state.nodeManager?.nodes.has(id));
      if (ids.length) this.state.nodeManager.restoreSelection(ids);
    }
  }

  messageStatus(message) {
    if (message.status === 'thinking') return '正在思考';
    if (message.status === 'responding') return '正在组织回复';
    if (message.status === 'executing') return `正在执行${message.currentOperation ? `：${OPERATION_LABELS[message.currentOperation] || message.currentOperation}` : ''}`;
    if (message.status === 'stopping') return '正在停止';
    return '';
  }

  renderPlan(message) {
    const plan = document.createElement('details');
    plan.className = 'agent-plan';
    if (message.status === 'pending') plan.open = true;
    const success = (message.results || []).filter((item) => item.success).length;
    const failed = (message.results || []).filter((item) => !item.success).length;
    const summary = document.createElement('summary');
    summary.textContent = message.status === 'pending'
      ? `等待执行 ${message.pendingOperations.length} 项操作`
      : `画布操作 ${success} 项成功${failed ? `，${failed} 项失败` : ''}`;
    plan.appendChild(summary);
    const list = document.createElement('ol');
    (message.status === 'pending' ? message.pendingOperations : message.operations).forEach((operation) => {
      const row = document.createElement('li');
      row.textContent = `${OPERATION_LABELS[operation.tool] || operation.tool} · ${this.operationDetail(operation)}`;
      list.appendChild(row);
    });
    (message.results || []).filter((result) => !result.success).forEach((result) => {
      const row = document.createElement('li');
      row.className = 'is-error';
      row.textContent = `${OPERATION_LABELS[result.tool] || result.tool}失败：${result.error}`;
      list.appendChild(row);
    });
    plan.appendChild(list);
    if (message.status === 'pending') {
      const actions = document.createElement('div');
      actions.className = 'agent-plan-actions';
      actions.innerHTML = '<button type="button" data-agent-action="execute-plan">执行</button><button type="button" data-agent-action="cancel-plan">取消</button>';
      plan.appendChild(actions);
    }
    return plan;
  }

  operationDetail(operation) {
    const args = operation.args || {};
    if (operation.tool === 'create_node') return `${args.type || '图片'}${args.text ? `：${text(args.text, 36)}` : args.prompt ? `：${text(args.prompt, 36)}` : ''}`;
    if (operation.tool === 'update_node') {
      const id = args.nodeId;
      const node = Number.isFinite(Number(id)) ? this.state.nodeManager?.nodes.get(Number(id)) : null;
      const key = Object.prototype.hasOwnProperty.call(args.patch || {}, 'text') ? 'text' : Object.prototype.hasOwnProperty.call(args.patch || {}, 'prompt') ? 'prompt' : '';
      if (node && key) return `#${id} · 原：${text(node.data?.[key], 28)} → 新：${text(args.patch[key], 28)}`;
    }
    const ids = args.nodeIds || args.nodeId || [args.fromNodeId, args.toNodeId].filter(Boolean);
    return Array.isArray(ids) ? ids.join('、') : String(ids || '');
  }

  renderAttachments() {
    this.attachmentsEl.replaceChildren(...this.draftAttachments.map((attachment) => {
      const chip = document.createElement('span');
      chip.dataset.nodeId = attachment.nodeId;
      chip.textContent = attachment.label;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.dataset.agentAction = 'remove-attachment';
      remove.setAttribute('aria-label', `移除${attachment.label}`);
      remove.textContent = '×';
      chip.appendChild(remove);
      return chip;
    }));
    this.attachmentsEl.hidden = !this.draftAttachments.length;
  }

  renderComposer() {
    const busy = this.isBusy();
    const pending = this.hasPendingPlan();
    this.input.disabled = busy || pending;
    this.sendButton.disabled = pending;
    this.sendButton.textContent = busy ? '停止' : pending ? '等待确认' : '发送';
    this.sendButton.classList.toggle('is-stop', busy);
  }
}
