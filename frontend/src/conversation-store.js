// Independent conversation client. No canvas state, project selection, or AgentPanel dependency.
import { calculateGenerationDimensions } from './generationRatioResolver.js';
import { ConversationAgent } from './ConversationAgent.js';
import { IMAGE_TIMEOUT_PARAMS, planImageCandidates } from './agentGenerationPolicy.js';
const MUTABLE = new Set(['title', 'pinned', 'messages', 'generationLogs', 'attachments', 'jobIds', 'dismissedJobIds', 'mode', 'draft']);
const TERMINAL = new Set(['success', 'error', 'cancelled', 'interrupted']);
// Shared limits never authorize another paid attempt when a deadline expires.
const REQUEST_TIMEOUT = IMAGE_TIMEOUT_PARAMS.fetchMs;
const IDLE_TIMEOUT = IMAGE_TIMEOUT_PARAMS.stallMs;
const TOTAL_TIMEOUT = IMAGE_TIMEOUT_PARAMS.totalMs;
// Leave room for the server's 60-second naming budget and final save.
const TITLE_TIMEOUT = 70_000;
const titleUnresolved = (state) => state === 'pending' || state === 'attempted';
const SIZES = {
  '1:1': ['1024x1024', '2048x2048', '4096x4096'],
  '1:3': ['512x1536', '688x2048', '1280x3840'],
  '2:3': ['1024x1536', '1360x2048', '2352x3520'],
  '3:4': ['1008x1344', '1536x2048', '2448x3264'],
  '4:3': ['1344x1008', '2048x1536', '3264x2448'],
  '3:2': ['1536x1024', '2048x1360', '3520x2352'],
  '3:1': ['1536x512', '2048x688', '3840x1280'],
  '9:16': ['720x1280', '1152x2048', '2160x3840'],
  '16:9': ['1280x720', '2048x1152', '3840x2160'],
};
const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const uid = () => globalThis.crypto?.randomUUID?.() || `chat-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
const aborted = () => new DOMException('会话已切换或客户端已停止', 'AbortError');
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const context = (id) => ({ conversationId: id, projectId: '', nodes: [], connections: [], readAllowed: false });
const path = (kind, id) => `${kind === 'agent' ? '/api/agent/chat' : '/api/generate/image'}/jobs/${encodeURIComponent(id)}`;

export function conversationImageDimensions(value) {
  if (value.width != null || value.height != null) {
    const width = Number(value.width);
    const height = Number(value.height);
    if (![width, height].every((side) => Number.isInteger(side) && side >= 16 && side <= 8192)) throw new Error('重试尺寸须为 16 至 8192 的整数');
    return { width, height, ...(value.size === 'auto' ? { size: 'auto' } : {}) };
  }
  const index = ['1K', '2K', '4K'].indexOf(value.resolution || '1K');
  if (index < 0) throw new Error('清晰度须为 1K、2K 或 4K');
  let ratio = value.ratio || '自动';
  if (ratio === '自动') {
    const matches = [...String(value.prompt || '').matchAll(/(\d{1,2})\s*[:：]\s*(\d{1,2})/g)];
    const explicit = matches.at(-1);
    if (explicit) {
      const candidate = `${Number(explicit[1])}:${Number(explicit[2])}`;
      if (SIZES[candidate] || ['21:9', '9:21'].includes(candidate)) ratio = candidate;
    }
  }
  if (ratio === '自动') {
    const [width, height] = SIZES['3:4'][index].split('x').map(Number);
    return { width, height, size: 'auto' };
  }
  if (ratio === '自定义') {
    if (value.customSize) {
      const width = Number(value.customWidth), height = Number(value.customHeight);
      if (![width, height].every((side) => Number.isInteger(side) && side >= 16 && side <= 8192)) throw new Error('自定义尺寸须为 16 至 8192 的整数');
      return { width, height };
    }
    const parts = [Number(value.customRatioWidth), Number(value.customRatioHeight)];
    if (!parts.every((side) => Number.isFinite(side) && side > 0)) throw new Error('自定义比例须大于 0');
    const [longSide, pixels] = [[1536, 1572864], [2048, 4194304], [3840, 8294400]][index];
    return calculateGenerationDimensions(...parts, longSide, pixels, value.alignTo16 !== false);
  }
  if (SIZES[ratio]) {
    const [width, height] = SIZES[ratio][index].split('x').map(Number);
    return { width, height };
  }
  if (!['21:9', '9:21'].includes(ratio)) throw new Error('不支持的图片比例');
  const [w, h] = ratio === '21:9' ? [7, 3] : [3, 7];
  const [longSide, pixels] = [[1536, 1572864], [2048, 4194304], [3840, 8294400]][index];
  const scale = Math.floor(Math.min(longSide / Math.max(w, h), Math.sqrt(pixels / (w * h))));
  return { width: w * scale, height: h * scale };
}

const attachmentKey = (item) => {
  const urls = item.imageUrls?.length ? item.imageUrls : item.url ? [item.url] : [];
  return urls.length ? JSON.stringify(urls) : item.id;
};
export function normalizeConversationAttachments(attachments = []) {
  const unique = new Map();
  for (const item of attachments) {
    const key = attachmentKey(item);
    if (!key || unique.has(key)) continue;
    unique.set(key, { ...item, id: item.id || key });
  }
  return [...unique.values()];
}

// Rebase only edits made against the caller's snapshot; preserve concurrent server records/fields.
function rebasePatch(patch, base, latest) {
  const result = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'draft') {
      const changes = Object.fromEntries(Object.entries(value).filter(([field, content]) => !equal(base.draft?.[field], content)));
      result[key] = { ...latest.draft, ...changes };
      if (result[key].attachments) result[key].attachments = normalizeConversationAttachments(result[key].attachments);
    } else if (key === 'dismissedJobIds') {
      result[key] = [...new Set([...(latest.dismissedJobIds || []), ...value])];
    } else if (key === 'jobIds') {
      const removed = new Set((base.jobIds || []).filter((id) => !value.includes(id)));
      const dismissed = new Set([...(latest.dismissedJobIds || []), ...(patch.dismissedJobIds || [])]);
      result[key] = [...new Set([...(latest.jobIds || []).filter((id) => !removed.has(id)), ...value])].filter((id) => !dismissed.has(id));
    } else if (key === 'attachments') {
      const before = normalizeConversationAttachments(base.attachments);
      const next = normalizeConversationAttachments(value);
      const deleted = new Set(before.filter((item) => !next.some((other) => attachmentKey(other) === attachmentKey(item))).map(attachmentKey));
      const latestRecords = normalizeConversationAttachments(latest.attachments).filter((item) => !deleted.has(attachmentKey(item)));
      const records = new Map(latestRecords.map((item) => [attachmentKey(item), item]));
      for (const item of next) {
        const old = before.find((record) => attachmentKey(record) === attachmentKey(item));
        if (!old || !equal(old, item)) records.set(attachmentKey(item), item);
      }
      const ordered = next.map(attachmentKey).filter((key) => records.has(key));
      for (const item of latestRecords) {
        const key = attachmentKey(item);
        if (!before.some((old) => attachmentKey(old) === key) && !ordered.includes(key)) ordered.push(key);
      }
      result[key] = ordered.map((key) => records.get(key));
    } else if (['messages', 'generationLogs'].includes(key)) {
      const before = base[key] || [];
      const deleted = new Set(before.filter((item) => item.id && !value.some((next) => next.id === item.id)).map((item) => item.id));
      const records = copy((latest[key] || []).filter((item) => !deleted.has(item.id)));
      for (const item of value) {
        const old = item.id && before.find((record) => record.id === item.id);
        const position = item.id ? records.findIndex((record) => record.id === item.id) : -1;
        if (position < 0) {
          if (!old) records.push(copy(item));
        } else {
          for (const [field, content] of Object.entries(item)) {
            if (!old || !equal(old[field], content)) records[position][field] = copy(content);
          }
        }
      }
      result[key] = records;
    } else result[key] = value;
  }
  return result;
}

/**
 * onChange({ conversation, current, jobs, busy, agentBusy }): conversation/current are identical snapshots;
 * jobs is an array of server payloads plus kind, clientStatus, clientError, question, plan.
 * onError(Error); onQuestion({ conversationId, jobId, question, options, allowFreeform }).
 * onBackgroundTitle() refreshes the list when naming finishes for a non-selected conversation.
 * submit resolves on successful task creation, not terminal completion. Page owns composer clearing.
 * reconcile() GET-checks original jobs; recovered waiting_client never authorizes paid operations.
 * An unconfirmed Agent blocks another Agent; independent image submissions remain available.
 * dispose(patch?) immediately stops local work; returns Promise of silent final CAS (or undefined).
 * Final patch only accepts draft/mode/attachments; caller handles rejection, no callbacks after dispose.
 * Async public methods reject after onError. Switching/dispose aborts without error callbacks.
 */
export function createConversationStore({ onChange, onError, onQuestion, onBackgroundTitle } = {}) {
  let current = null;
  let jobs = [];
  let disposed = false;
  let disposal;
  let epoch = 0;
  let controller = new AbortController();
  let saving = Promise.resolve();
  let selecting = false;
  let submitting = false;
  const runners = new Map();
  const agentControllers = new Map();
  const agents = new Map();
  const stopVersions = new Map();
  const pendingCleanups = new Map();
  const unresolved = (job) => job.clientStatus === 'unconfirmed' || !TERMINAL.has(job.status);
  const busy = () => selecting || submitting || jobs.some(unresolved);
  const agentBusy = () => jobs.some((job) => job.kind === 'agent' && unresolved(job));
  function agentScope(scope, jobId) {
    if (!agentControllers.has(jobId)) agentControllers.set(jobId, new AbortController());
    return { ...scope, signal: AbortSignal.any([scope.signal, agentControllers.get(jobId).signal]) };
  }
  const live = (scope) => !disposed && scope.epoch === epoch && !scope.signal.aborted;
  const scopeNow = () => {
    if (disposed) throw new Error('会话客户端已关闭');
    return { epoch, signal: controller.signal, id: current?.id };
  };
  const check = (scope) => {
    if (scope.flush ? scope.signal.aborted : !live(scope)) throw aborted();
  };
  const selected = () => {
    const scope = scopeNow();
    if (!scope.id || selecting) throw new Error('请先打开或创建会话');
    return scope;
  };
  function emit(scope) {
    if (scope && !live(scope) || disposed) return;
    const snapshot = copy(current);
    onChange?.({ conversation: snapshot, current: snapshot, jobs: copy(jobs), selecting, busy: busy(), agentBusy: agentBusy() });
  }
  function report(error, scope) {
    if (error?.name !== 'AbortError' && (!scope || live(scope)) && !disposed) onError?.(error);
  }
  async function request(url, scope, method = 'GET', body, timeout = REQUEST_TIMEOUT) {
    check(scope);
    const form = typeof FormData !== 'undefined' && body instanceof FormData;
    const transport = new AbortController();
    const abort = () => transport.abort();
    scope.signal.addEventListener('abort', abort, { once: true });
    let timer;
    let response, payload;
    try {
      const pending = (async () => {
        response = await fetch(url, { method, signal: transport.signal,
          headers: body !== undefined && !form ? { 'Content-Type': 'application/json' } : undefined,
          body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
        return response.json().catch(() => null);
      })();
      payload = await Promise.race([pending, new Promise((_, reject) => {
        timer = setTimeout(() => { transport.abort(); reject(new Error('请求超时，任务结果未确认，请核对原任务')); }, timeout);
      })]);
    } catch (error) {
      if (!scope.flush && !live(scope)) {
        const abortedError = aborted();
        if (response && !response.ok) abortedError.serverStatus = response.status;
        throw abortedError;
      }
      check(scope);
      throw new Error(error.message || '网络连接失败；任务可能仍在后台运行，请核对原任务');
    } finally {
      clearTimeout(timer);
      scope.signal.removeEventListener('abort', abort);
    }
    if (!scope.flush && !live(scope)) {
      const abortedError = aborted();
      if (response && !response.ok) abortedError.serverStatus = response.status;
      throw abortedError;
    }
    check(scope);
    if (!response.ok) {
      const detail = typeof payload?.detail === 'string' ? payload.detail : `请求失败（HTTP ${response.status}）`;
      const error = new Error(response.status === 404 ? `${detail}，请刷新会话或手动重试；不会自动重建任务` : detail);
      error.status = response.status;
      throw error;
    }
    if (!payload || typeof payload !== 'object') throw new Error('服务端响应无效，请重新打开会话');
    return payload;
  }
  const conversationPath = (id) => `/api/conversations/${encodeURIComponent(id)}`;
  function adopt(value, scope) {
    check(scope);
    if (value.id !== scope.id || !Number.isInteger(value.revision)) throw new Error('会话响应来源或版本无效');
    if (!current || value.revision >= current.revision) {
      current = { ...value,
        attachments: normalizeConversationAttachments(value.attachments),
        draft: { ...value.draft, ...(value.draft?.attachments ? { attachments: normalizeConversationAttachments(value.draft.attachments) } : {}) },
      };
      const dismissed = new Set(current.dismissedJobIds || []);
      if (dismissed.size) jobs = jobs.filter((job) => !dismissed.has(job.jobId));
    }
    emit(scope);
    return copy(current);
  }
  async function refresh(scope) { return adopt(await request(conversationPath(scope.id), scope), scope); }
  async function autoTitle(id, prompt) {
    // Naming belongs to this conversation, not to the current selection.
    const scope = { signal: new AbortController().signal, flush: true };
    try {
      const value = await request(`${conversationPath(id)}/auto-title`, scope, 'POST', { prompt }, TITLE_TIMEOUT);
      if (disposed || value.id !== id) return;
      if (current?.id === id) adopt(value, scopeNow());
      else onBackgroundTitle?.();
    } catch { /* Keep the prompt title if the result cannot be confirmed. */ }
  }
  async function watchTitle(scope) {
    const deadline = Date.now() + TITLE_TIMEOUT;
    try {
      // Check the saved result only; reopening never starts another model request.
      while (live(scope) && titleUnresolved(current?.autoTitleState)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await wait(Math.min(2000, remaining), scope);
        const timeout = Math.min(REQUEST_TIMEOUT, deadline - Date.now());
        if (timeout <= 0 || !titleUnresolved(current?.autoTitleState)) break;
        try {
          adopt(await request(conversationPath(scope.id), scope, 'GET', undefined, timeout), scope);
        } catch (error) {
          if (error.name === 'AbortError' || error.status === 404) break;
        }
      }
    } catch { /* Switching or leaving cancels observation, not naming. */ }
  }
  function serialize(scope, makePatch) {
    const operation = saving.catch(() => {}).then(async () => {
      check(scope);
      let latest = await request(conversationPath(scope.id), scope);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          const value = await request(conversationPath(scope.id), scope, 'PUT', { ...makePatch(latest), revision: latest.revision });
          return adopt(value, scope);
        } catch (error) {
          if (error.status !== 409 || attempt === 3) throw error;
          latest = await request(conversationPath(scope.id), scope);
        }
      }
    });
    saving = operation;
    return operation;
  }
  function cleanupUncreatedJob(conversationScope, jobId, kind) {
    const conversationId = conversationScope.id;
    const cleanupScope = { id: conversationId, signal: new AbortController().signal, flush: true };
    const operation = saving.catch(() => {}).then(async () => {
      let latest = await request(conversationPath(conversationId), cleanupScope);
      if (latest.id !== conversationId || !Number.isInteger(latest.revision)) return;
      const hasJob = (latest.jobIds || []).includes(jobId)
        || Boolean(latest.draft?.clientTasks?.[jobId])
        || (kind === 'agent' && (latest.messages || []).some((message) => message.jobId === jobId));
      if (!hasJob) return;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          const patch = {
            jobIds: (latest.jobIds || []).filter((id) => id !== jobId),
            dismissedJobIds: [...new Set([...(latest.dismissedJobIds || []), jobId])],
            draft: { ...latest.draft, clientTasks: Object.fromEntries(Object.entries(latest.draft?.clientTasks || {}).filter(([id]) => id !== jobId)) },
            ...(kind === 'agent' ? { messages: (latest.messages || []).filter((message) => message.jobId !== jobId) } : {}),
          };
          const value = await request(conversationPath(conversationId), cleanupScope, 'PUT', { ...patch, revision: latest.revision });
          if (live(conversationScope)) adopt(value, conversationScope);
          return;
        } catch (cause) {
          if (cause.status !== 409 || attempt === 3) throw cause;
          latest = await request(conversationPath(conversationId), cleanupScope);
        }
      }
    });
    saving = operation;
    const entry = pendingCleanups.get(conversationId) || new Set();
    entry.add(operation);
    pendingCleanups.set(conversationId, entry);
    operation.catch(() => {}).finally(() => {
      entry.delete(operation);
      if (!entry.size) pendingCleanups.delete(conversationId);
    });
    return operation;
  }
  function switchScope() {
    if (disposed) throw new Error('会话客户端已关闭');
    controller.abort();
    controller = new AbortController();
    epoch += 1;
    jobs = [];
    current = null;
    selecting = true;
    submitting = false;
    runners.clear();
    agentControllers.clear();
    agents.clear();
    stopVersions.clear();
    const scope = scopeNow();
    emit(scope);
    return scope;
  }
  function updateJob(job, scope) {
    check(scope);
    if ((current?.dismissedJobIds || []).includes(job.jobId)) return null;
    const position = jobs.findIndex((item) => item.jobId === job.jobId);
    if (position < 0) jobs.push(job);
    else jobs[position] = { ...jobs[position], ...job };
    emit(scope);
    return jobs.find((item) => item.jobId === job.jobId);
  }
  function source(job, scope) {
    if (job.conversationId !== scope.id || job.sourceType && job.sourceType !== 'conversation' || job.sourceId && job.sourceId !== scope.id) {
      throw new Error('任务来源无法确认，已停止读取和执行');
    }
  }
  function wait(ms, scope) {
    check(scope);
    return new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(aborted()); };
      const timer = setTimeout(() => { scope.signal.removeEventListener('abort', abort); resolve(); }, ms);
      scope.signal.addEventListener('abort', abort, { once: true });
    });
  }
  function imageRequest(value, scope) {
    const platformId = value.platformId;
    const model = value.model;
    if (!platformId || !model) throw new Error('请先选择图片平台和模型');
    const count = Number(value.count ?? 1);
    if (!Number.isInteger(count) || count < 1 || count > 4) throw new Error('图片数量须为 1 至 4');
    const referenceImages = [...new Set((value.attachments || []).flatMap((item) => item.imageUrls || [item.url]).filter(Boolean))];
    // Generic /api/assets can resolve through activeProjectId; only this conversation's assets are safe.
    for (const url of referenceImages) {
      if (typeof url !== 'string' || !url.startsWith(`/api/conversations/${scope.id}/assets/`)) throw new Error('参考图必须属于当前会话，请重新上传');
    }
    if (referenceImages.length > 32) throw new Error('参考图最多支持 32 张');
    return { conversationId: scope.id, platformId, model, prompt: String(value.prompt || ''), count,
      ...conversationImageDimensions(value), quality: !value.quality || value.quality === 'auto' ? '自动' : value.quality,
      background: value.background === 'transparent' ? 'transparent' : 'opaque', referenceImages };
  }
  function imageCandidates(options) {
    const candidates = [{ platformId: options.imagePlatformId, model: options.imageModel }, ...(options.imageCandidates || [])];
    return planImageCandidates(candidates, options.autoModel === false ? 1 : IMAGE_TIMEOUT_PARAMS.maxPlatforms);
  }
  function safeHistory(value, scope) {
    if (typeof value === 'string') {
      if (/^data:image\//i.test(value)) return '[图片数据已省略]';
      if (/^(?:https?:|\/api\/|blob:)/i.test(value) && !value.startsWith(`/api/conversations/${scope.id}/assets/`)) return '[非当前会话资源已省略]';
    }
    if (Array.isArray(value)) return value.map((item) => safeHistory(item, scope));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safeHistory(item, scope)]));
    return value;
  }
  function historyAttachments(attachments, scope) {
    const records = [...(current.messages || []).flatMap((message) => message.attachments || []), ...(attachments || [])];
    const unique = new Map();
    for (const item of records) {
      const urls = [...new Set([...(item.imageUrls || []), ...(item.url ? [item.url] : [])])];
      if (urls.some((url) => typeof url !== 'string' || !url.startsWith(`/api/conversations/${scope.id}/assets/`))) throw new Error('历史附件必须属于当前会话，请移除无效附件');
      if (urls.length) unique.set(JSON.stringify(urls), { ...safeHistory(item, scope), imageUrls: urls });
    }
    return [...unique.values()];
  }
  function buildHistory(scope) {
    return (current.messages || []).filter((message) => ['user', 'assistant'].includes(message.role)).map((message) => {
      const replies = message.role === 'assistant' ? [...(message.replyHistory || [])] : [];
      if (message.content && message.content !== replies.at(-1)) replies.push(message.content);
      const entry = { role: message.role, content: replies.length ? replies.join('\n\n') : message.content || '' };
      for (const key of ['operations', 'results']) if (message[key]?.length) entry[key] = copy(message[key]);
      const receipts = (message.execution?.toolHistory || []).filter((record) => record.phase === 'execution' && record.result != null);
      if (!entry.results && receipts.length) entry.results = copy(receipts);
      if (!entry.operations && receipts.length) entry.operations = receipts.map(({ tool, args }) => ({ tool, args }));
      const questions = [...(message.executionTimeline || []).filter((record) => record.type === 'question'), ...(message.execution?.questions || [])]
        .filter((record) => record.answerStatus === 'answered').map(({ content, question, fullQuestion, answer }) => ({ content, question: fullQuestion || question, answer }));
      questions.push(...(message.questionHistory || []).filter((record) => !record.answerStatus || record.answerStatus === 'answered').map(({ content, question, answer }) => ({ content, question, answer })));
      if (!questions.length && message.userAnswer) questions.push({ question: message.question || null, answer: message.userAnswer });
      if (questions.length) entry.questionHistory = questions;
      const generated = message.role === 'assistant' ? (current.generationLogs || []).filter((log) => metadata(log.jobId)?.parentJobId === message.jobId).flatMap((log) => log.outputs || []) : [];
      const images = [...(message.images || []), ...receipts.flatMap((record) => record.result?.images || []), ...generated];
      if (images.length) entry.images = images.map((image) => ({ marker: `agent-image:${image.id}`, prompt: image.meta?.prompt || image.meta?.run?.prompt || '' }));
      return safeHistory(entry, scope);
    });
  }
  function adoptJob(payload, kind, scope) {
    source(payload, scope);
    const job = jobs.find((item) => item.jobId === payload.jobId);
    const record = job?.questionRecord || metadata(payload.jobId)?.questionRecord;
    const confirmed = record && (payload.events || []).some((event) => event.type === 'user_answer' && event.questionId === record.questionId && event.answer === record.answer);
    return updateJob({ ...payload, kind, clientStatus: payload.status, clientError: '',
      ...(record ? { questionRecord: confirmed ? { ...record, answerStatus: 'answered' } : record } : {}),
      ...(confirmed ? { question: null } : {}) }, scope);
  }
  async function markUnconfirmed(kind, jobId, scope, error) {
    check(scope);
    if ((current?.dismissedJobIds || []).includes(jobId)) return null;
    updateJob({ jobId, kind, conversationId: scope.id, status: 'unconfirmed', clientStatus: 'unconfirmed', clientError: error.message }, scope);
    try {
      const payload = await request(path(kind, jobId), scope);
      if ((current?.dismissedJobIds || []).includes(jobId)) return null;
      adoptJob(payload, kind, scope);
      // GET confirms server state only; never resumes paid client operations here.
      return payload;
    } catch (lookupError) {
      check(scope);
      if ((current?.dismissedJobIds || []).includes(jobId)) return null;
      updateJob({ jobId, clientStatus: 'unconfirmed', clientError: `${error.message}；核对未完成：${lookupError.message}` }, scope);
      return null;
    }
  }
  function metadata(jobId) {
    return current?.draft?.clientTasks?.[jobId] || current?.messages?.find((message) => message.jobId === jobId && message.clientTask)?.clientTask;
  }
  async function run(kind, jobId, scope, initial, recovered = false) {
    if (kind === 'agent') {
      let agent = agents.get(jobId);
      if (!agent || agent.scope.signal.aborted) {
        agent = new ConversationAgent({ metadata, live, check, serialize, request, updateJob, source, adoptJob, refresh, context,
          dimensions: conversationImageDimensions, previousImages: () => (current.generationLogs || []).flatMap(log => log.outputs || []), onQuestion }, jobId, scope);
        agents.set(jobId, agent);
      }
      return agent.run(initial, recovered);
    }
    let payload = initial;
    let delay = 1000;
    const started = Date.now();
    let lastProgress = started, progress = '';
    while (live(scope)) {
      payload ||= await request(path(kind, jobId), scope);
      source(payload, scope);
      adoptJob(payload, kind, scope);
      const next = JSON.stringify([payload.status, payload.step, payload.images, payload.failed, payload.events, payload.progress]);
      if (next !== progress) { progress = next; lastProgress = Date.now(); }
      if (TERMINAL.has(payload.status)) {
        await refresh(scope);
        if (['error', 'interrupted'].includes(payload.status)) throw new Error(payload.error || '任务失败，请手动重试');
        return;
      }
      if (payload.status !== 'generating') throw new Error(`未知图片任务状态：${payload.status}`);
      emit(scope);
      if (Date.now() - started >= TOTAL_TIMEOUT || Date.now() - lastProgress >= IDLE_TIMEOUT) throw new Error('任务超时或停滞，已停止轮询，请核对原任务');
      await wait(delay, scope);
      delay = Math.min(5000, delay * 2);
      payload = null;
    }
  }
  function launch(kind, jobId, scope, initial, recovered = false) {
    if (runners.has(jobId)) return runners.get(jobId);
    const agentId = kind === 'agent' ? jobId : metadata(jobId)?.parentJobId;
    if (agentId) scope = agentScope(scope, agentId);
    const agentController = agentControllers.get(agentId);
    const promise = run(kind, jobId, scope, initial, recovered).catch(async (error) => {
      if (!live(scope)) return;
      const payload = await markUnconfirmed(kind, jobId, scope, error);
      if (payload && !TERMINAL.has(payload.status)) updateJob({ jobId, clientStatus: 'unconfirmed', clientError: error.message }, scope);
      report(error, scope);
      // Even error/missing-task paths refresh permanent server projections.
      try { await refresh(scope); } catch (refreshError) { report(refreshError, scope); }
    }).finally(() => {
      if (!disposed && scope.epoch === epoch) {
        runners.delete(jobId);
        // Waiting for an answer ends polling, but the answer still uses this signal.
        if (kind === 'agent' && agentControllers.get(jobId) === agentController
          && !jobs.some((job) => job.jobId === jobId && unresolved(job))) agentControllers.delete(jobId);
        emit();
      }
    });
    runners.set(jobId, promise);
    return promise;
  }
  async function restore(scope) {
    const ids = [...new Set([...(current.jobIds || []), ...Object.keys(current.draft?.clientTasks || {}), ...jobs.map((job) => job.jobId)])];
    for (const jobId of ids) {
      check(scope);
      if ((current.dismissedJobIds || []).includes(jobId)) continue;
      const task = current.draft?.clientTasks?.[jobId];
      // Legacy composer snapshots could leak options-only entries into the runtime ledger.
      // Ignore only unlinked image editing metadata; submitted/missing jobs remain GET-only.
      if (task?.kind === 'image' && !task.request && Object.keys(task).every((key) => ['kind', 'options'].includes(key))
        && !(current.jobIds || []).includes(jobId)
        && !current.messages?.some((message) => message.jobId === jobId)
        && !current.generationLogs?.some((log) => log.jobId === jobId || log.id === `job-${jobId}`)
        && !jobs.some((job) => job.jobId === jobId)) continue;
      const stopVersion = stopVersions.get(jobId);
      const canRestore = () => stopVersion === stopVersions.get(jobId)
        && !(current?.dismissedJobIds || []).includes(jobId)
        && !jobs.some((job) => job.jobId === jobId
          && (['submitting', 'stopping'].includes(job.clientStatus) || job.status === 'cancelled'));
      if (!canRestore()) continue;
      // Active core owns its child polling; reconciliation must not create a second runner.
      if (runners.has(jobId) || metadata(jobId)?.parentJobId && runners.has(metadata(jobId).parentJobId)) continue;
      let kind = metadata(jobId)?.kind;
      if (!kind && current.generationLogs?.some((log) => log.jobId === jobId || log.id === `job-${jobId}`)) kind = 'image';
      if (!kind && current.messages?.some((message) => message.jobId === jobId)) kind = 'agent';
      let payload;
      try {
        if (kind && !['image', 'agent'].includes(kind)) throw new Error('任务类型无法确认，已停止恢复');
        if (kind) payload = await request(path(kind, jobId), scope);
        else {
          // Unknown kind: GET only, verify ownership before exposing payload or attempting another endpoint.
          try { payload = await request(path('image', jobId), scope); kind = 'image'; }
          catch (error) {
            if (error.status !== 404) throw error;
            payload = await request(path('agent', jobId), scope);
            kind = 'agent';
          }
        }
        if (!canRestore()) continue;
        source(payload, scope);
        adoptJob(payload, kind, scope);
        if (canRestore() && (!TERMINAL.has(payload.status) || kind === 'agent' && metadata(jobId)?.pendingSync?.length)) {
          // Recovered children remain GET-only observers; never authorize or regenerate their parent operation.
          void launch(kind, jobId, scope, payload, true);
        }
      } catch (error) {
        check(scope);
        if (!canRestore()) continue;
        const permanent = [...(current.generationLogs || []), ...(current.messages || [])].find((item) => item.jobId === jobId && TERMINAL.has(item.status));
        if (error.status === 404 && permanent) {
          updateJob({ jobId, kind: kind || 'unknown', conversationId: scope.id, status: permanent.status, clientStatus: permanent.status, clientError: '' }, scope);
          continue;
        }
        const meta = metadata(jobId);
        updateJob({ jobId, kind: kind || 'unknown', conversationId: scope.id, status: 'unconfirmed', clientStatus: 'unconfirmed', clientError: error.message,
          ...(meta?.startedAt ? { startedAt: meta.startedAt } : {}),
          ...(meta?.request ? { request: meta.request } : {}),
        }, scope);
        report(error, scope);
      }
    }
    await refresh(scope);
  }
  async function guarded(action) {
    const scope = scopeNow();
    try { return await action(); }
    catch (error) { report(error, scope); throw error; }
  }
  return {
    list(search = '') { return guarded(async () => (await request(`/api/conversations?search=${encodeURIComponent(search)}`, scopeNow())).items || []); },
    reset() {
      switchScope();
      selecting = false;
      emit();
    },
    async create(prompt) {
      const scope = switchScope();
      try {
        const value = await request('/api/conversations', scope, 'POST', { prompt });
        scope.id = value.id;
        adopt(value, scope);
        if (value.autoTitleState === 'pending') void autoTitle(value.id, prompt);
        await restore(scope);
        return copy(current);
      } catch (error) { report(error, scope); throw error; }
      finally { if (live(scope)) { selecting = false; emit(scope); } }
    },
    async open(id) {
      const scope = switchScope();
      scope.id = id;
      try {
        const cleanups = pendingCleanups.get(id);
        if (cleanups?.size) {
          await Promise.allSettled([...cleanups]);
          check(scope);
        }
        await refresh(scope);
        if (titleUnresolved(current.autoTitleState)) void watchTitle(scope);
        await restore(scope);
        return copy(current);
      } catch (error) { report(error, scope); throw error; }
      finally { if (live(scope)) { selecting = false; emit(scope); } }
    },
    save(patch) { return guarded(async () => {
      const scope = selected();
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('保存内容须为部分会话字段');
      const value = copy(patch);
      if (value.dismissedJobIds) value.dismissedJobIds = [...new Set(value.dismissedJobIds)];
      if (value.attachments) value.attachments = normalizeConversationAttachments(value.attachments);
      if (value.draft?.attachments) value.draft.attachments = normalizeConversationAttachments(value.draft.attachments);
      for (const key of Object.keys(value)) if (!MUTABLE.has(key)) throw new Error(`不能保存会话字段：${key}`);
      const base = copy(current);
      return serialize(scope, (latest) => rebasePatch(value, base, latest));
    }); },
    deleteGeneration(recordId, jobId) { return guarded(async () => {
      const scope = selected();
      const log = (current.generationLogs || []).find((item) => item.id === recordId);
      const trackedJob = jobId ? jobs.find((item) => item.jobId === jobId) : null;
      const needsVerify = Boolean(jobId) && (
        !log || !TERMINAL.has(log.status)
        || trackedJob?.status === 'unconfirmed'
        || trackedJob?.clientStatus === 'unconfirmed'
      );
      if (needsVerify) {
        let payload = null;
        try {
          payload = await request(path('image', jobId), scope);
        } catch (error) {
          if (error.status !== 404) throw error;
        }
        if (payload) {
          source(payload, scope);
          if (!TERMINAL.has(payload.status)) {
            adoptJob(payload, 'image', scope);
            void launch('image', jobId, scope, payload, true);
            throw new Error('该任务仍在后台运行，已恢复状态跟踪，请等待完成后再删除');
          }
        }
      }
      if (jobId) stopVersions.set(jobId, (stopVersions.get(jobId) || 0) + 1);
      return serialize(scope, (latest) => {
        const next = {
          generationLogs: (latest.generationLogs || []).filter((item) => item.id !== recordId),
        };
        if (jobId) {
          next.jobIds = (latest.jobIds || []).filter((id) => id !== jobId);
          next.dismissedJobIds = [...new Set([...(latest.dismissedJobIds || []), jobId])];
          next.draft = {
            ...latest.draft,
            clientTasks: Object.fromEntries(Object.entries(latest.draft?.clientTasks || {}).filter(([id]) => id !== jobId)),
          };
        }
        return next;
      });
    }); },
    update(id, patch) { return guarded(async () => {
      if (!patch || Object.keys(patch).some((key) => !['title', 'pinned'].includes(key))) throw new Error('只能修改对话名称和置顶状态');
      if (current?.id === id) return this.save(patch);
      const scope = scopeNow();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const latest = await request(conversationPath(id), scope);
        try { return await request(conversationPath(id), scope, 'PUT', { ...patch, revision: latest.revision }); }
        catch (error) { if (error.status !== 409 || attempt === 3) throw error; }
      }
    }); },
    remove(id, { deleteAssets = true } = {}) { return guarded(async () => {
      const scope = scopeNow();
      const result = await request(`${conversationPath(id)}?delete_assets=${deleteAssets}`, scope, 'DELETE');
      if (current?.id === id) {
        switchScope(); selecting = false; emit();
      }
      return result;
    }); },
    upload(files) { return guarded(async () => {
      const scope = selected();
      const assets = [];
      for (const file of Array.from(files || [])) {
        const form = new FormData();
        form.append('conversationId', scope.id);
        form.append('kind', 'input');
        form.append('file', file);
        form.append('name', file.name || 'image');
        const payload = await request('/api/assets', scope, 'POST', form);
        if (!payload.url?.startsWith(`/api/conversations/${scope.id}/assets/input/`)) throw new Error('上传资源来源无效');
        assets.push({ id: payload.filename || uid(), name: file.name || payload.filename, url: payload.url });
      }
      check(scope);
      // Caller owns attachment insertion/draft saving; never mutate a newly selected conversation.
      return assets;
    }); },
    submit(value) { return guarded(async () => {
      const conversationScope = selected();
      let scope = conversationScope;
      const options = copy(value || {});
      const kind = options.mode;
      if (submitting || kind === 'agent' && agentBusy()) throw new Error('请先完成、核对或停止当前 Agent 任务');
      if (kind === 'agent') options.attachments = historyAttachments(options.attachments, scope);
      options.imageCandidates = imageCandidates(options);
      if (!['image', 'agent'].includes(kind)) throw new Error('请选择图片或 Agent 模式');
      const prompt = String(options.prompt || '');
      if (prompt.length > 20000 || kind === 'agent' && !prompt.trim()) throw new Error('Agent 提示词不能为空，提示词最多 20000 字');
      // Validate references before either task starts (Agent attachments also reach backend image readers).
      const refs = (options.attachments || []).flatMap((item) => item.imageUrls || [item.url]).filter(Boolean);
      if (refs.some((url) => typeof url !== 'string' || !url.startsWith(`/api/conversations/${scope.id}/assets/`))) throw new Error('附件必须属于当前会话，请重新上传');
      if (refs.length > 32) throw new Error('参考图最多支持 32 张');
      const jobId = uid();
      const requestBody = kind === 'image' ? imageRequest(options, scope) : {
        protocolVersion: 3, conversationId: scope.id, projectId: '', sessionId: scope.id,
        platformId: options.textPlatformId || options.platformId, model: options.textModel || options.model,
        imagePlatformId: options.imagePlatformId || '', imageModel: options.imageModel || '', autoModel: options.autoModel !== false,
        skillId: options.skillId || '',
        fallbackTextModels: options.autoModel === false ? [] : copy(options.fallbackTextModels || []),
        message: prompt, history: buildHistory(scope),
        attachments: (options.attachments || []).map((item) => ({ ...item, imageUrls: item.imageUrls || (item.url ? [item.url] : []) })),
        canvasContext: context(scope.id),
      };
      if (!requestBody.platformId || !requestBody.model) throw new Error('请先选择平台和模型');
      if (kind === 'agent') scope = agentScope(scope, jobId);
      submitting = true;
      let postStarted = false;
      let writeAttempted = false;
      try {
        const startedAt = Date.now();
        const job = { jobId, kind, conversationId: scope.id, status: 'generating', clientStatus: 'submitting',
          startedAt, expectedCount: kind === 'image' ? requestBody.count : 1 };
        if (kind === 'agent') updateJob(job, scope);
        else emit(scope);
        // Durable kind/model metadata supports safe GET-only recovery; never clear composer draft here.
        const clientTask = { kind, startedAt, request: requestBody, context: { ...context(scope.id), ...(kind === 'agent' ? { history: requestBody.history } : {}) }, options: Object.fromEntries(['textPlatformId', 'textModel', 'fallbackTextModels', 'imagePlatformId', 'imageModel', 'imageCandidates', 'skillId', 'ratioAuto', 'autoModel', 'resolution', 'ratio', 'fitImage', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight', 'customSize', 'alignTo16', 'quality', 'background', 'count', 'attachments']
          .filter((key) => options[key] !== undefined).map((key) => [key, options[key]])) };
        // Let an in-flight CAS finish so cancellation can remove any metadata it wrote.
        check(scope);
        writeAttempted = true;
        await serialize(conversationScope, (latest) => ({ jobIds: [...new Set([...latest.jobIds, jobId])], dismissedJobIds: (latest.dismissedJobIds || []).filter((id) => id !== jobId),
          draft: { ...latest.draft, clientTasks: { ...latest.draft?.clientTasks, [jobId]: clientTask } },
          ...(kind === 'agent' ? { messages: [...latest.messages, {
            id: `job-${jobId}-user`, jobId, role: 'user', content: prompt, createdAt: startedAt,
            attachments: options.attachments || [], skillId: options.skillId || '', clientTask,
          }] } : {}),
        }));
        check(scope);
        if (kind === 'image') updateJob({ ...job, request: requestBody }, scope);
        postStarted = true;
        const payload = await request(path(kind, jobId), scope, 'POST', requestBody);
        source(payload, scope);
        if (current.pending && payload.status !== 'cancelled') current = { ...current, pending: false };
        updateJob({ ...payload, kind, clientStatus: payload.status }, scope);
        check(scope);
        void launch(kind, jobId, scope, payload);
        return copy(payload);
      } catch (error) {
        const status = error?.status ?? error?.serverStatus;
        const notCreated = !postStarted || (Number.isInteger(status) && status >= 400 && status < 500 && status !== 408 && status !== 409);
        if (notCreated) {
          if (live(conversationScope)) {
            jobs = jobs.filter((job) => job.jobId !== jobId);
            if (kind === 'agent') agentControllers.delete(jobId);
            if (!live(scope)) emit(conversationScope);
          }
          if (writeAttempted) {
            // Remove metadata for jobs the server definitively did not create even if the user switched/left.
            await cleanupUncreatedJob(conversationScope, jobId, kind).catch((cause) => report(cause, conversationScope));
          }
        } else if (live(scope) && jobs.some((job) => job.jobId === jobId)) {
          const payload = await markUnconfirmed(kind, jobId, scope, error);
          if (payload) {
            if (current.pending && payload.status !== 'cancelled') current = { ...current, pending: false };
            if (!TERMINAL.has(payload.status)) void launch(kind, jobId, scope, payload, true);
            return copy(payload);
          }
          // A failed lookup leaves the submitted job recorded for GET-only recovery in the conversation.
          error.unconfirmedJobId = jobId;
        }
        throw error;
      } finally { if (!disposed && scope.epoch === epoch) { submitting = false; emit(); } }
    }); },
    reconcile() { return guarded(async () => {
      const scope = selected();
      // Existing runners retain their one-shot operation ownership. Reconciliation is GET-only.
      await refresh(scope);
      await restore(scope);
      return copy(jobs);
    }); },
    cancel() { return guarded(async () => {
      const scope = selected();
      const agents = jobs.filter((job) => job.kind === 'agent' && unresolved(job) && job.clientStatus !== 'stopping' && job.conversationId === scope.id);
      const agentIds = new Set(agents.map((job) => job.jobId));
      const active = jobs.filter((job) => unresolved(job) && job.clientStatus !== 'stopping'
        && (agentIds.has(job.jobId) || agentIds.has(job.parentJobId || metadata(job.jobId)?.parentJobId)));
      if (!active.length) return copy(jobs);
      // Invalidate in-flight recovery reads without aborting independent image tasks.
      for (const job of active) {
        stopVersions.set(job.jobId, (stopVersions.get(job.jobId) || 0) + 1);
        job.clientStatus = 'stopping';
      }
      for (const job of agents) {
        agentControllers.get(job.jobId)?.abort();
        agentControllers.delete(job.jobId);
      }
      emit(scope);
      let failure;
      for (const job of active) {
        try {
          const payload = await request(path(job.kind, job.jobId), scope, 'DELETE');
          if (payload.status !== 'cancel_reserved') source(payload, scope);
          updateJob({ ...payload, kind: job.kind, status: payload.status === 'cancel_reserved' ? 'cancelled' : payload.status,
            question: null, clientError: '', clientStatus: payload.status }, scope);
        } catch (error) {
          check(scope);
          updateJob({ jobId: job.jobId, status: 'unconfirmed', clientError: `停止未确认：${error.message}`, clientStatus: 'unconfirmed' }, scope);
          failure ||= error;
        }
      }
      await refresh(scope);
      if (failure) throw failure;
      return copy(jobs);
    }); },
    answer(answer) { return guarded(async () => {
      let scope = selected();
      const job = jobs.find((item) => item.kind === 'agent' && item.status === 'waiting_user' && item.clientStatus !== 'stopping');
      if (!job) throw new Error('当前没有等待回答的问题');
      scope = agentScope(scope, job.jobId);
      if (typeof answer !== 'string' || !answer.trim() || answer.length > 2000) throw new Error('回答须为不超过 2000 字的非空文本');
      const operation = job.result?.operations?.find((item) => item.tool === 'ask_user');
      const previousAnswer = job.questionRecord || metadata(job.jobId)?.questionRecord;
      if (previousAnswer?.answerStatus && previousAnswer.questionId === (operation?.operationId || '')) throw new Error('回答已提交，请核对任务状态，勿重复发送');
      const questionRecord = { questionId: operation?.operationId || '', question: copy(operation?.args || job.question || {}), content: job.result?.reply || '', answer, answerStatus: 'submitted' };
      // Lock before awaiting CAS; concurrent answer calls must not both reach POST.
      updateJob({ jobId: job.jobId, questionRecord }, scope);
      // Persist deduplication before POST so reopening cannot replay an uncertain answer.
      try {
        await serialize(scope, (latest) => ({ draft: { ...latest.draft, clientTasks: {
          ...latest.draft?.clientTasks, [job.jobId]: { ...(latest.draft?.clientTasks?.[job.jobId] || latest.messages?.find(message => message.jobId === job.jobId && message.clientTask)?.clientTask), kind: 'agent', questionRecord },
        } } }));
      } catch (error) {
        // No answer POST was sent, so the same question may be answered again.
        if (live(scope)) updateJob({ jobId: job.jobId, questionRecord: null }, scope);
        throw error;
      }
      try {
        await request(`${path('agent', job.jobId)}/answer`, scope, 'POST', { answer, canvasContext: context(scope.id) });
      } catch (error) {
        if (live(scope)) {
          updateJob({ jobId: job.jobId, questionRecord: { ...questionRecord, answerStatus: 'unconfirmed' } }, scope);
          await runners.get(job.jobId);
          check(scope);
          const payload = await markUnconfirmed('agent', job.jobId, scope, error);
          if (payload && !TERMINAL.has(payload.status)) void launch('agent', job.jobId, scope, payload, true);
        }
        throw error;
      }
      updateJob({ jobId: job.jobId, kind: 'agent', status: 'generating', question: null, questionRecord: null,
        events: [...(job.events || []), { type: 'user_answer', at: Date.now() / 1000, step: job.step,
          questionId: operation?.operationId || '', ...questionRecord, answerStatus: 'answered' }], clientError: '', clientStatus: 'generating' }, scope);
      // Waiting-user runner may still be completing its finally block.
      await runners.get(job.jobId);
      check(scope);
      void launch('agent', job.jobId, scope);
    }); },
    dispose(patch) {
      if (disposed) return disposal;
      const base = copy(current);
      disposed = true;
      controller.abort();
      epoch += 1;
      runners.clear();
      agentControllers.clear();
      agents.clear();
      stopVersions.clear();
      jobs = [];
      selecting = false;
      submitting = false;
      // Separate request-only scope: never passed to run/launch/adopt, never emits callbacks.
      const flushScope = { id: base?.id, signal: new AbortController().signal, flush: true };
      disposal = (async () => {
        if (patch === undefined) return;
        if (!base?.id) throw new Error('没有已选会话，无法保存离开前草稿');
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)
          || Object.keys(patch).some((key) => !['draft', 'mode', 'attachments'].includes(key))) {
          throw new Error('离开前仅允许保存 draft、mode、attachments');
        }
        const value = copy(patch);
        // Let aborted local writes settle before reading authoritative revision.
        await saving.catch(() => {});
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const latest = await request(conversationPath(base.id), flushScope);
          if (latest.id !== base.id || !Number.isInteger(latest.revision)) throw new Error('草稿保存响应来源或版本无效');
          try {
            return await request(conversationPath(base.id), flushScope, 'PUT', {
              ...rebasePatch(value, base, latest), revision: latest.revision,
            });
          } catch (error) {
            if (error.status !== 409 || attempt === 3) throw error;
          }
        }
      })();
      return disposal;
    },
    get current() { return copy(current); },
    get jobs() { return copy(jobs); },
    get busy() { return !disposed && busy(); },
    get agentBusy() { return !disposed && agentBusy(); },
  };
}
