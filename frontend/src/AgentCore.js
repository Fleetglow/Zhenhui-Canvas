import { IMAGE_TIMEOUT_PARAMS, planImageCandidates, agentContextLabel } from './agentGenerationPolicy.js';
import { resolveAutomaticRatio } from './generationRatioResolver.js';
import { MAX_REFERENCE_IMAGES } from './constants.js';
const MAX_CREATED_NODES = 24;
import { localizeGenerationError } from './ErrorHandler.js';
const MAX_OPERATIONS = 60;
const MAX_AGENT_TOOL_ROUNDS = 4;
const POLL_BACKOFF_INITIAL = 1000;
const POLL_BACKOFF_MAX = 5000;
// 等待节点生成结束的上限：后端重启/任务丢失时节点状态不会回写，没有超时就会永久 busy。
const GENERATION_WAIT_TIMEOUT = 120000;
const GENERATION_WAIT_INTERVAL = 500;
// 单条消息的活动事件上界，避免长会话无限膨胀。
const MAX_ACTIVITY_EVENTS = 200;
// 活动事件的**绝对硬上限**：失败类虽「永不裁剪」，但极端场景（超长会话海量失败）下
// 仍必须收敛 —— message.activity 会被 persist() 写进项目文件，不能无限膨胀。
const MAX_ACTIVITY_HARD_LIMIT = 1000;
// 活动事件裁剪层级：数字越小越先被裁；ACTIVITY_TRIM_NEVER 表示永不裁剪。
const ACTIVITY_TRIM_NEVER = 4;
const activityTrimLevel = (event) => {
  if (event?.jobId) return 5;
  if (event?.type === "image_model_failed") return ACTIVITY_TRIM_NEVER;
  if (event?.type === "image_model_switch") return 1;
  if (event?.type === "image_model_attempt") return 2;
  if (event?.type === "image_model_selected") return 3;
  return 0;
};
// 生图活动事件类型：独立于文本模型的 model_* 四类，避免污染文本模型统计。
const IMAGE_ACTIVITY_TYPES = ["image_model_attempt", "image_model_failed", "image_model_switch", "image_model_selected"];
// 等待时长的人类可读格式：不足 1s 用毫秒，否则取整到秒。
const durationText = (ms) => (ms >= 1000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms)}ms`);
const GENERATION_KEYS = new Set([
  "count",
  "quality",
  "resolution",
  "ratio",
  "fitImage",
  "customRatioWidth",
  "customRatioHeight",
  "customWidth",
  "customHeight",
  "alignTo16",
]);
const GENERATION_RATIOS = new Set([
  "自动",
  "1:1",
  "2:3",
  "3:2",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
  "21:9",
  "9:21",
  "3:1",
  "1:3",
  "自定义",
]);
const GENERATION_RESOLUTIONS = new Set(["1K", "2K", "4K"]);
const GENERATION_QUALITIES = new Set(["自动", "低", "中", "高"]);
const clone = (value) => {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (err) {
    console.error("clone 失败:", err);
    return {};
  }
};
const uid = (prefix) =>
  `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
const text = (value, limit = 20000) => String(value ?? "").slice(0, limit);
// 目录诊断只展示有界文本，不向界面暴露本机绝对路径。
const skillNoticeText = (value) => text(String(value ?? "").replace(/(?:[A-Za-z]:[\\/]|\\\\|\/(?:[^/\s]+\/))[^\r\n]*/g, "[路径已隐藏]"), 240);
// 事件时间戳归一化：at < 1e11 视为「秒」→ ×1000；否则视为「毫秒」原样使用。
// 非法值（undefined / NaN / null / 非数字）统一降级为 0，不抛错。
export const normalizeAt = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return number < 1e11 ? number * 1000 : number;
};
// 执行记录混排条目（纯函数）：把文本模型 / 生图 / 技能 / 工具步骤 / 非工具步五类来源归一成条目，
// 按 normalizeAt 归一化后的时间**正序**排序（sortAt 相同则保持原顺序）。
// 抽成纯函数是为了能直接断言排序、单位归一、类型映射与条数，不必驱动 DOM。
// options.nonToolSteps：可选的「非工具步」通道（追问卡片 / 旧回答摘要）。
// 这些节点自带 dataset.sortAt，与工具步走同一条时间轴参与混排，但 kind 独立于 "tool"
// —— 调用方据此保证它们**不计入**工具调用次数统计，也不参与「已完成」折叠判定。
// 旧的 buildActivityEntries(activity, toolSteps, options) 调用方式保持可用（向后兼容）。
export const buildActivityEntries = (activity, toolSteps = [], options = {}) => {
  const list = Array.isArray(activity) ? activity : [];
  const modelTypes = ["model_attempt", "model_switch", "model_selected", "model_failed"];
  const skillTypes = ["skill_loaded", "skill_failed", "skill_request"];
  const fallbackSortAt = Number(options.fallbackSortAt) || 0;
  const entries = [];
  for (const event of list) {
    if (!event?.type) continue;
    let kind = "";
    if (modelTypes.includes(event.type)) kind = "model";
    else if (event.kind === "image" && IMAGE_ACTIVITY_TYPES.includes(event.type)) kind = "image";
    else if (skillTypes.includes(event.type)) kind = "skill";
    else continue;
    entries.push({ kind, type: event.type, sortAt: normalizeAt(event.at), event });
  }
  for (const step of Array.isArray(toolSteps) ? toolSteps : []) {
    if (!step) continue;
    const at = Number(step.dataset?.sortAt);
    entries.push({
      kind: "tool",
      type: "tool_step",
      sortAt: Number.isFinite(at) && at > 0 ? at : fallbackSortAt,
      event: step,
    });
  }
  for (const step of Array.isArray(options.nonToolSteps) ? options.nonToolSteps : []) {
    if (!step) continue;
    const at = Number(step.dataset?.sortAt);
    entries.push({
      kind: "question",
      type: "question_step",
      sortAt: Number.isFinite(at) && at > 0 ? at : fallbackSortAt,
      event: step,
    });
  }
  entries.sort((a, b) => a.sortAt - b.sortAt);
  return entries;
};
// 失败原因脱敏：隐藏本机绝对路径、压平空白后截断，避免把长栈/路径写进界面或回执。
const safeReasonText = (value, limit = 200) =>
  text(String(value ?? "").replace(/(?:[A-Za-z]:[\\/]|\\\\|\/(?:[^/\s]+\/))[^\r\n]*/g, "[路径已隐藏]").replace(/\s+/g, " ").trim(), limit);
// 生图失败原因：先用 localizeGenerationError 把上游英文错误映射成中文，再脱敏截断。
const imageReasonText = (value, limit = 200) => safeReasonText(localizeGenerationError(safeReasonText(value, 1000)), limit);
// 生图进度指纹：status、图片数、失败数、是否已回填提示词，任一变化都算「有进展」。
const imageProgressKey = (payload) => [
  payload?.status || "",
  Array.isArray(payload?.images) ? payload.images.length : 0,
  Array.isArray(payload?.failed) ? payload.failed.length : 0,
  payload?.actualPrompt ? 1 : 0,
].join("|");
// 组装「会话信号 + 单次请求超时」的复合 signal，并给出**硬超时 promise**。
// 优先 AbortSignal.timeout / AbortSignal.any；环境不支持时退化为手动 setTimeout abort（不抛异常）。
// timeoutPromise 的意义：即便底层 fetch 不理会 abort signal（挂死的实现），
// 本次请求也一定会在 timeoutMs 内结束 —— 这正是「首个候选的 Promise 永不 settle」那个根因的兜底。
const createRequestSignal = (sessionSignal, timeoutMs) => {
  const cleanups = [];
  const hasTimeout = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function";
  const hasAny = typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function";
  // 超时关闭（timeoutMs <= 0）时原样透传会话信号，绝不能立刻 abort。
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { signal: sessionSignal, dispose: () => {}, timeoutPromise: null };
  }
  const timeoutError = new Error("请求超时");
  timeoutError.name = "TimeoutError";
  let rejectTimeout = null;
  const timeoutPromise = new Promise((_, reject) => { rejectTimeout = reject; });
  let onTimeout = () => rejectTimeout(timeoutError);
  const timer = setTimeout(() => onTimeout(), timeoutMs);
  cleanups.push(() => clearTimeout(timer));
  if (!sessionSignal) {
    if (!hasTimeout) return { signal: undefined, dispose: () => cleanups.forEach((fn) => fn()), timeoutPromise };
    return { signal: AbortSignal.timeout(timeoutMs), dispose: () => cleanups.forEach((fn) => fn()), timeoutPromise };
  }
  if (hasTimeout && hasAny) {
    return {
      signal: AbortSignal.any([sessionSignal, AbortSignal.timeout(timeoutMs)]),
      dispose: () => cleanups.forEach((fn) => fn()),
      timeoutPromise,
    };
  }
  // 退化路径：手动把两个信号合并。
  const controller = new AbortController();
  const forward = () => controller.abort(sessionSignal.reason);
  if (sessionSignal.aborted) forward();
  else {
    sessionSignal.addEventListener("abort", forward, { once: true });
    cleanups.push(() => sessionSignal.removeEventListener("abort", forward));
  }
  onTimeout = () => {
    controller.abort(timeoutError);
    rejectTimeout(timeoutError);
  };
  return { signal: controller.signal, dispose: () => cleanups.forEach((fn) => fn()), timeoutPromise };
};
// 派生受父信号约束的子控制器：父信号 abort 时子信号同步 abort（「停止」必须能全链路中断）。
const deriveController = (parentSignal) => {
  const controller = new AbortController();
  if (!parentSignal) return controller;
  const forward = () => controller.abort(parentSignal.reason);
  if (parentSignal.aborted) forward();
  else {
    parentSignal.addEventListener("abort", forward, { once: true });
    controller.signal.addEventListener("abort", () => parentSignal.removeEventListener("abort", forward), { once: true });
  }
  return controller;
};
const questionOptionText = (value) => {
  if (!value || typeof value !== "object") return text(value, 200).trim();
  return text(value.label ?? value.text ?? value.title ?? value.name ?? value.style ?? value.value ?? "", 200).trim();
};

const CANVAS_READ_AGENT_TOOLS = new Set([
  "canvas_get_state",
  "canvas_list_nodes",
  "canvas_get_node",
  "canvas_read_connections",
  "canvas_read_selection",
  "canvas_list_node_types",
]);
const READ_ONLY_AGENT_TOOLS = new Set([...CANVAS_READ_AGENT_TOOLS, "skill_read_file"]);
const AGENT_CONTROL_TOOLS = new Set(["plan_update", "ask_user"]);

export const OPERATION_LABELS = {
  plan_update: "更新计划",
  ask_user: "等待用户回答",
  skill_read_file: "读取技能资料",
  canvas_get_state: "读取画布摘要",
  canvas_list_nodes: "查询画布节点",
  canvas_get_node: "读取画布节点",
  canvas_read_connections: "读取画布连线",
  canvas_read_selection: "读取当前选区",
  canvas_list_node_types: "读取节点类型",
  create_node: "创建节点",
  update_node: "修改节点",
  duplicate_nodes: "复制节点",
  delete_nodes: "删除节点",
  move_nodes: "移动节点",
  resize_node: "调整节点尺寸",
  connect_nodes: "创建连线",
  disconnect_nodes: "删除连线",
  layout_nodes: "排列节点",
  focus_nodes: "定位节点",
  run_text_generation: "运行文本生成",
  generate_images: "生成图片",
  send_images_to_canvas: "发送图片到画布",
  run_image_generation: "运行图片生成",
  stop_generation: "停止生成",
  retry_generation: "重试生成",
};


const historyValue = (value) => {
  if (typeof value === "string" && /^data:image\//i.test(value)) return "[图片数据已省略]";
  if (Array.isArray(value)) return value.map(historyValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, historyValue(item)]));
  return value;
};

export class AgentCore {

  coreBeforeExecute() {}
  corePrepareImageJob() {}
  coreValidateAgentPayload() {}
  coreCanRecreateLegacy() { return false; }
  coreCanReportExecutionError() { return true; }
  coreValidateImageOutcomes() {}
  coreImageFailureResult(result) { throw new Error(this.imageFailureSummary(result.failed)); }
  waitForNextPoll(ms, controller) {
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException("已停止", "AbortError"));
      };
      const timer = setTimeout(() => {
        controller.signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      controller.signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async runAgentLoop(session, assistant, agentRequest, controller, create = true) {
    if (agentRequest.protocolVersion === 3) {
      this.startExecutionClock();
      try {
        let createJob = create;
        while (!controller.signal.aborted) {
          if (assistant.pendingSync?.length) break;
          const payload = await this.pollAgentJob(assistant, controller, createJob);
          createJob = false;
          if (payload.step === assistant.appliedStep) {
            if (payload.jobStatus === "success") { assistant.status = "complete"; break; }
            const confirmed = (payload.operations || []).length && payload.operations.every((operation) =>
              operation.operationId && assistant.results?.some((result) => result.operationId === operation.operationId));
            if (!assistant.executingOperation && confirmed) {
              await this.waitForNextPoll(POLL_BACKOFF_INITIAL, controller);
              continue;
            }
            throw new Error("当前轮画布命令执行状态未确认，请检查画布，勿重复执行");
          } else {
            assistant.appliedStep = payload.step;
            this.persist();
            await this.applyAgentPayload(session, assistant, payload, controller.signal);
          }
          if (payload.jobStatus === "success" || ["pending", "waiting_user", "stopped", "error", "sync_pending"].includes(assistant.status)) break;
          this.setBusy(session.id, true);
          assistant.status = "thinking";
          this.render();
        }
      } finally {
        this.stopExecutionClock();
      }
      return;
    }
    let payload = await this.pollAgentJob(assistant, controller, create);
    for (let round = 0; round < MAX_AGENT_TOOL_ROUNDS; round++) {
      const previousResultCount = assistant.results?.length || 0;
      const shouldContinue = await this.applyAgentPayload(session, assistant, payload, controller.signal);
      if (!shouldContinue || round + 1 >= MAX_AGENT_TOOL_ROUNDS) break;
      if (controller.signal.aborted) throw new DOMException("已停止", "AbortError");
      this.setBusy(session.id, true);
      payload = await this.pollAgentContinuation(assistant, agentRequest, controller, round + 1, previousResultCount);
    }
  }

  async pollAgentContinuation(message, baseRequest, controller, round, previousResultCount) {
    const results = (message.results || []).slice(previousResultCount)
      .filter((result) => READ_ONLY_AGENT_TOOLS.has(result.tool))
      .map((result) => ({
        tool: result.tool,
        success: result.success,
        error: result.error,
        result: Object.fromEntries(
          Object.entries(result).filter(
            ([key]) => !["tool", "success", "error", "elapsedMs"].includes(key),
          ),
        ),
      }));
    const request = {
      ...baseRequest,
      message: text(
        `${baseRequest.message}\n\n上一轮 Agent 回复：${message.content || ""}\n\n上一轮只读工具结果：${JSON.stringify(results, null, 2)}\n\n这是第 ${round + 1} 轮，请根据真实工具结果继续完成原任务；上一轮只有 plan_update 时不能停下：视觉设计、海报、图片等成品需求，只有一个方案或用户已回答关键问题就直接返回 generate_images；只有多个方案或仍缺关键选择才 ask_user；不要只返回文案或方案说明；若已完成则返回空 operations。`,
        60000,
      ),
      history: baseRequest.history || [],
    };
    message.agentJobId = uid("agent-job");
    message.toolRound = round + 1;
    message.agentRequest = request;
    message.status = "thinking";
    this.render();
    return this.pollAgentJob(message, controller, true);
  }

  async pollAgentJob(message, controller, create = false) {
    let createJob = create;
    let backoff = POLL_BACKOFF_INITIAL;
    while (!controller.signal.aborted) {
      const response = await this.httpFetch(
        `/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}`,
        {
          method: createJob ? "POST" : "GET",
          headers: createJob
            ? { "Content-Type": "application/json" }
            : undefined,
          body: createJob ? JSON.stringify(message.agentRequest) : undefined,
          signal: controller.signal,
        },
      );
      const payload = await response.json().catch(() => ({}));
      this.coreValidateAgentPayload(payload, message);
      this.receiveContextMeta(message, payload);
      if (!response.ok) {
        if (!createJob && response.status === 404 && this.coreCanRecreateLegacy(message)) {
          createJob = true;
          backoff = POLL_BACKOFF_INITIAL;
          continue;
        }
        throw new Error(
          payload.detail || `Agent 任务请求失败（HTTP ${response.status}）`,
        );
      }
      if (Array.isArray(payload.toolHistory)) {
        this.receiveSkillReadResults(message, payload.toolHistory.filter(item => item.tool === "skill_read_file").map(item => ({
          ...item, operationId: `${item.step}-read-${item.index}`, operation: { args: item.args || {} },
        })));
      }
      if (message.agentRequest?.protocolVersion !== 3) {
        const questionRecord = message.executionTimeline?.find((entry) => entry.id === message.activeQuestionId);
        if (questionRecord?.answerStatus === "submitted") {
          questionRecord.answerStatus = "answered";
          this.persist();
        }
      }
      if (Array.isArray(payload.events)) {
        const events = payload.events.map((event) => ({ ...event, jobId: message.agentJobId }));
        const previous = (message.activity || []).filter((event) => event.jobId === message.agentJobId);
        if (JSON.stringify(events) !== JSON.stringify(previous)) {
          message.activity = [...(message.activity || []).filter((event) => event.jobId !== message.agentJobId), ...events];
          this.persist();
          this.render();
        }
      }
      if (["success", "waiting_client", "waiting_user"].includes(payload.status) && payload.result)
        return { ...payload.result, jobStatus: payload.status, step: payload.step };
      if (payload.status === "cancelled")
        throw new DOMException("已停止", "AbortError");
      if (payload.status === "error" || payload.status === "interrupted")
        throw new Error(payload.error || "Agent 任务失败");
      createJob = false;
      await this.waitForNextPoll(backoff, controller);
      backoff = Math.min(backoff * 2, POLL_BACKOFF_MAX);
    }
    throw new DOMException("已停止", "AbortError");
  }

  receiveSkillReadResults(message, results) {
    // 只接受服务端分页结果；不走画布 adapter、授权或回执。轮询历史保留中间自动轮次。
    const reads = results.filter(result => result.tool === "skill_read_file");
    this.ensureExecutionTimeline(message);
    this.appendOperations(message, reads.map(result => ({
      tool: result.tool, args: result.operation?.args || {}, operationId: result.operationId,
    })));
    message.results ||= [];
    let changed = false;
    for (const result of reads) {
      const operation = result.operationId && message.operations.find(item => item.operationId === result.operationId);
      if (operation && !message.executionTimeline.some(entry => entry.type === "operation" && entry.operationId === result.operationId)) {
        this.recordOperationStart(message, operation);
        changed = true;
      }
      if (result.operationId && message.results.some(item => item.operationId === result.operationId)) continue;
      message.results.push({ ...result, success: result.ok === true, changed: false, affectedNodeIds: [] });
      changed = true;
    }
    if (changed) { this.persist(); this.render(); }
  }

  async applyAgentPayload(session, assistant, payload, signal) {
    this.receiveContextMeta(assistant, payload);
    this.ensureExecutionTimeline(assistant);
    const operations = Array.isArray(payload.operations)
      ? payload.operations.slice(0, MAX_OPERATIONS).filter(operation => operation.tool !== "skill_read_file")
      : [];
    this.receiveSkillReadResults(assistant, Array.isArray(payload.toolResults) ? payload.toolResults : []);
    delete assistant.thinkingMs;
    assistant.usedModel = payload.model || null;
    // 只展示真实执行事件，不展示模型内部思维链。
    delete assistant.thinking;
    // 检查是否使用了备用模型
    if (this.settings.autoModel && payload.model) {
      const preferred = {
        platformId: this.settings.textPlatformId,
        model: this.settings.textModel,
      };
      const actual = payload.model;
      if (actual.platformId !== preferred.platformId || actual.model !== preferred.model) {
        assistant.modelFallback = {
          preferred,
          actual,
        };
      }
    }
    assistant.replyHistory ||= assistant.content ? [assistant.content] : [];
    assistant.replyHistory.push(String(payload.reply || ""));
    assistant.status = "responding";
    this.render();
    await this.revealMessage(
      assistant,
      String(payload.reply || ""),
      session.id,
      signal,
    );
    const rewritten = assistant.agentRequest?.protocolVersion === 3
      ? operations : this.rewriteImageOperations(operations, session);
    this.appendOperations(assistant, rewritten);
    assistant.status = rewritten.length ? "planned" : "complete";
    if (!rewritten.length) {
      const requestText = assistant.agentRequest?.message || "";
      const visualRequest = /设计|制作|创作|画|生成|海报|图片|图像|插画|封面/.test(requestText)
        && !/只写|仅写|写提示词|写文案/.test(requestText);
      return visualRequest && (assistant.userAnswer || assistant.toolRound > 0);
    }
    const firstRisky = rewritten.findIndex((operation) => this.requiresConfirmation(operation));
    const safe = assistant.agentRequest?.protocolVersion === 3 && firstRisky >= 0
      ? rewritten.slice(0, firstRisky)
      : rewritten.filter((operation) => !this.requiresConfirmation(operation));
    const risky = assistant.agentRequest?.protocolVersion === 3 && firstRisky >= 0
      ? rewritten.slice(firstRisky)
      : rewritten.filter((operation) => this.requiresConfirmation(operation));
    if (risky.length) {
      assistant.baselines ||= {};
      const snapshots = this.coreNodeSnapshots();
      const ids = new Set(risky.flatMap((operation) => this.operationNodeIds(operation, assistant.refs || {})));
      snapshots.filter((node) => ids.has(node.id)).forEach((node) => {
        assistant.baselines[node.id] ||= JSON.stringify(node);
      });
    }
    if (safe.length) await this.execute(assistant, safe, session.id, false, risky);
    if (["stopped", "waiting_user", "error", "sync_pending"].includes(assistant.status)) return;
    if (risky.length) {
      delete assistant.completion;
      assistant.pendingOperations = risky;
      assistant.status = "pending";
      return false;
    }
    return assistant.agentRequest?.protocolVersion !== 3 && operations.some((operation) =>
      READ_ONLY_AGENT_TOOLS.has(operation.tool) || operation.tool === "plan_update",
    );
  }

  requiresConfirmation(operation) {
    if (AGENT_CONTROL_TOOLS.has(operation?.tool)) return false;
    return ["delete_nodes", "disconnect_nodes"].includes(operation?.tool);
  }

  ensureExecutionTimeline(message) {
    // 时间轴已存在且**非空**：保持原样，不重算（既有语义不变）。
    if (Array.isArray(message.executionTimeline) && message.executionTimeline.length) return;
    // 时间轴缺失（undefined）：按旧记录口径从 operations 重建。
    if (!Array.isArray(message.executionTimeline)) {
      // 旧记录只保留原顺序，不推算时间；未执行的待办不混入已发生记录。
      message.executionTimeline = (message.operations || []).flatMap((operation, operationIndex) => {
        const matches = (item) => operation.operationId
          ? item?.operationId === operation.operationId : !!item && JSON.stringify(item) === JSON.stringify(operation);
        const occurred = (message.results || []).some((result) => operation.operationId
          ? result.operationId === operation.operationId : !result.operationId && result.tool === operation.tool
            && message.operations.filter((item) => !item.operationId && item.tool === operation.tool).length === 1)
          || (message.pendingSync || []).some((entry) => matches(entry.operation));
        const pending = (message.pendingOperations || []).some(matches);
        return !occurred && pending ? [] : [{ type: "operation", operationId: operation.operationId, operationIndex, legacy: true }];
      });
      if (message.userAnswer) message.executionTimeline.push({ type: "legacy_answer", answer: message.userAnswer });
    }
    // 补出提问记录并同步 activeQuestionId。
    // 时间轴是**空数组**时同样要补：空数组只说明「已初始化但尚无条目」，
    // 不补的话 waiting_user 消息既渲染不出可作答的卡片，回答也无处落账（死胡同）。
    if (message.question && ["waiting_user", "cancelled"].includes(message.status)
      && !message.executionTimeline.some((entry) => entry?.type === "question")) {
      const record = { type: "question", id: uid("question"), content: clone(message.content || ""), question: clone(message.question), legacy: true };
      message.executionTimeline.push(record);
      message.activeQuestionId = record.id;
    }
  }

  recordOperationStart(message, operation) {
    this.ensureExecutionTimeline(message);
    const operationIndex = operation.operationId
      ? message.operations.findIndex((item) => item.operationId === operation.operationId)
      : message.operations.indexOf(operation);
    const exists = message.executionTimeline.some((entry) => entry.type === "operation" && (operation.operationId
      ? entry.operationId === operation.operationId : entry.operationIndex === operationIndex));
    if (!exists) message.executionTimeline.push({ type: "operation", operationId: operation.operationId, operationIndex });
    this.persist();
  }

  appendOperations(message, operations) {
    const known = new Set((message.operations || []).map((operation) => operation.operationId).filter(Boolean));
    message.operations ||= [];
    for (const operation of operations) {
      if (operation.operationId ? known.has(operation.operationId) : message.operations.includes(operation)) continue;
      message.operations.push(operation);
      if (operation.operationId) known.add(operation.operationId);
    }
  }

  hasCompletePendingSync(message) {
    const entries = message.pendingSync || [];
    if (!entries.length || !entries.every((entry) => entry.operation?.operationId && entry.executionId && typeof entry.success === "boolean" && entry.result && ["save", "receipt"].includes(entry.phase))) return false;
    const markers = Array.isArray(message.executingOperation) ? message.executingOperation : [message.executingOperation];
    return markers.filter(Boolean).every((marker) => entries.some((entry) => entry.executionId === marker.executionId));
  }

  async syncOperationResults(message) {
    if (!this.hasCompletePendingSync(message)) return false;
    const canSync = () => !message.syncStopped && this.coreIsCurrent(message);
    if (!canSync()) return false;
    try {
      if (message.pendingSync?.some((entry) => entry.phase === "save")) {
        if (await this.coreSaveResults(message) !== true)
          throw new Error("画布尚未保存，结果已保留，请勿重复执行。网络恢复后可重试同步；若提示版本冲突，请先导出草稿并人工核对远端。");
        if (!canSync()) return false;
        message.pendingSync.forEach((entry) => { entry.phase = "receipt"; });
      }
      while (message.pendingSync?.length) {
        if (!canSync()) return false;
        const entry = message.pendingSync[0];
        await this.reportAgentOperation(message, entry.operation, entry.executionId, entry.success, entry.result);
        if (entry.success && ["create_node", "duplicate_nodes", "send_images_to_canvas"].includes(entry.operation.tool)) {
          const scope = this.requestReadScope(message);
          scope.allowedNodeIds = [...new Set([...scope.allowedNodeIds, ...(entry.result.nodeIds || []), entry.result.nodeId].filter(Number.isFinite))];
          message.readScope = clone(scope);
        }
        message.pendingSync.shift();
        const markers = Array.isArray(message.executingOperation) ? message.executingOperation : [message.executingOperation];
        const remaining = markers.filter((marker) => marker && marker.executionId !== entry.executionId);
        if (remaining.length) message.executingOperation = remaining;
        else delete message.executingOperation;
        this.persist();
      }
      delete message.operationError;
      if (!message.syncStopped) message.status = "executing";
      return canSync();
    } catch (error) {
      if (!message.syncStopped) message.status = "sync_pending";
      message.operationError = error?.message || "结果回执未确认，请重试同步";
      this.persist();
      this.render();
      return false;
    }
  }

  async executeImageBatch(message, batch, session, allowed, start, total, approved, batchModel) {
    const issued = [];
    if (!batchModel) throw new Error("请先选择可用的图片模型");
    let executionStarted = false;
    const activities = batch.map((operation, index) => ({
      type: "operation", operationId: operation.operationId, tool: operation.tool,
      label: `正在执行 ${start + index + 1}/${total} · ${OPERATION_LABELS[operation.tool]}`,
      at: Date.now(),
    }));
    (message.activity ||= []).push(...activities);
    this.trimActivity(message);
    message.currentOperation = "generate_images";
    message.currentOperationIndex = start + batch.length;
    message.currentOperationTotal = total;
    this.render();
    try {
      for (const operation of batch) {
        if (!this.busySessions.has(session.id) || !this.coreIsCurrent(message))
          throw new DOMException("已停止", "AbortError");
        const permit = await this.authorizeAgentOperation(message, operation, approved);
        issued.push(permit);
        message.executingOperation = issued.map((item, index) => ({ operationId: batch[index].operationId, executionId: item.executionId }));
        this.persist();
        await this.coreBeforeExecute(message);
      }
      executionStarted = true;
      const elapsed = [];
      const outcomes = await Promise.allSettled(batch.map(async (operation, index) => {
        const operationStarted = performance.now();
        this.recordOperationStart(message, operation);
        try { return await this.executeOperation(issued[index].operation, message.refs, allowed, session, batchModel); }
        finally { elapsed[index] = Math.round(performance.now() - operationStarted); }
      }));
      let batchError = "";
      let batchProduced = false;
      for (const [index, outcome] of outcomes.entries()) {
        const operation = batch[index];
        if (outcome.status === "rejected" && !this.coreCanReportExecutionError(outcome.reason)) throw outcome.reason;
        const result = outcome.status === "fulfilled"
          ? outcome.value : { error: outcome.reason?.message || "图片生成失败" };
        const errorMessage = result.failed?.length
          ? result.failed.map((item) => item.reason).join("；") : result.error;
        // 整体成功以「是否产出图片」为主：失败明细只作附加，不再把部分成功判成整体失败。
        const produced = Boolean(result.images?.length);
        const success = outcome.status === "fulfilled" && (produced || !errorMessage);
        if (produced) batchProduced = true;
        message.results.push(success ? {
          operationId: operation.operationId, executionId: issued[index].executionId,
          tool: operation.tool, ok: true, success: true, changed: false,
          affectedNodeIds: [], elapsedMs: elapsed[index], ...result,
          ...(result.failed?.length ? { errorMessage } : {}),
        } : {
          ...result, operationId: operation.operationId, executionId: issued[index].executionId,
          tool: operation.tool, ok: false, success: false, changed: false,
          affectedNodeIds: [], elapsedMs: elapsed[index],
          error: { code: "tool_execution_failed", message: errorMessage }, errorMessage,
          failed: result.failed || [],
        });
        if (result?.images?.length) {
          for (const image of result.images)
            if (!message.images.some((item) => item.id === image.id)) message.images.push(image);
        }
        this.queueOperationResult(
          message,
          operation,
          issued[index].executionId,
          success,
          success ? (result || {}) : { ...(result || {}), error: errorMessage || "图片生成失败" },
        );
        activities[index].elapsedMs = elapsed[index];
        activities[index].success = success;
        if (!success) {
          const detail = errorMessage || "图片生成失败";
          // 累积所有失败原因，终态文案要能逐条列出，而不是只留第一条。
          batchError = batchError ? `${batchError}；${detail}` : detail;
        }
        activities[index].label = `${success ? "已完成" : "执行失败"} · ${OPERATION_LABELS[operation.tool]}${success ? "" : `：${errorMessage}`}`;
        this.render();
      }
      if (!await this.syncOperationResults(message)) return;
      if (batchError) {
        if (batchProduced) {
          // 部分成功：不置 operationError（否则会被误判为整轮失败），只在正文里附上失败明细。
          message.content += `\n\n部分图片生成失败：${batchError}`;
        } else {
          message.operationError = `图片生成失败：${batchError}`;
          message.content += `\n\n${message.operationError}`;
          // 工具失败已回执，交给服务端决定后续，不取消可恢复任务。
          message.status = "executing";
        }
      }
    } catch (error) {
      if (!this.coreCanReportExecutionError(error)) throw error;
      const detail = error?.message || "图片生成失败";
      message.operationError = `图片生成失败：${detail}`;
      if (!executionStarted) {
        for (const [index, permit] of issued.entries()) {
          try {
            message.results.push({ operationId: batch[index].operationId, tool: batch[index].tool, success: false, errorMessage: detail, elapsedMs: 0 });
            this.queueOperationResult(message, batch[index], permit.executionId, false, { error: detail });
          } catch {
            // 服务端回执失败时保留执行标记，阻止刷新后重复执行。
          }
        }
        if (message.pendingSync?.length) {
          await this.syncOperationResults(message);
          return;
        }
        if (!message.executingOperation?.length) delete message.executingOperation;
      }
      message.status = "error";
      throw new Error(message.operationError);
    }
  }

  async execute(
    message,
    operations,
    sessionId = this.coreSessionId(),
    approved = false,
    trailingOperations = [],
  ) {
    const session = this.coreSession(sessionId);
    if (!session || !operations.length || message.pendingSync?.length || message.executingOperation) return;
    this.ensureExecutionTimeline(message);
    message.pendingOperations = [];
    message.status = "executing";
    message.executionStartedAt ||= Date.now();
    message.results ||= [];
    message.images ||= [];
    message.refs ||= {};
    message.baselines ||= {};
    this.setBusy(session.id, true);
    operations = message.agentRequest?.protocolVersion === 3 ? operations : this.rewriteImageOperations(operations, session);
    const imageOperations = operations.filter((item) => ["generate_images", "run_image_generation", "retry_generation"].includes(item.tool));
    const batchImageModel = imageOperations.length > 1 ? this.orderedModels("image")[0] : null;
    this.appendOperations(message, operations);
    if (!operations.length) {
      message.status = "complete";
      this.stopExecutionClock();
      this.setBusy(session.id, false);
      this.persist();
      this.render();
      return;
    }
    this.startExecutionClock();
    this.render();
    const sessionAttachments = (session.messages || []).flatMap(
      (item) => item.attachments || [],
    );
    const allowed = new Set(
      sessionAttachments
        .map((item) => Number(item.nodeId))
        .filter(Number.isFinite),
    );
    Object.values(message.refs).forEach((id) => allowed.add(Number(id)));
    if (approved) {
      operations.flatMap((operation) => this.operationNodeIds(operation, message.refs))
        .filter((id) => message.baselines?.[id])
        .forEach((id) => allowed.add(id));
    }
    let created = Object.keys(message.refs).length;
    this.coreBeginHistory();
    try {
      let operationIndex = 0;
      for (let index = 0; index < operations.length; index++) {
        if (!this.busySessions.has(session.id)) break;
        const operation = operations[index];
        if (message.agentRequest?.protocolVersion === 3 && operation.tool === "generate_images") {
          let end = index + 1;
          while (operations[end]?.tool === "generate_images") end++;
          if (end > index + 1) {
            message.pendingOperations = [...operations.slice(end), ...trailingOperations];
            await this.executeImageBatch(message, operations.slice(index, end), session, allowed, index, operations.length, approved, batchImageModel);
            index = end - 1;
            operationIndex = end;
            if (message.pendingSync?.length) {
              message.pendingOperations = [...operations.slice(end), ...trailingOperations];
              break;
            }
            continue;
          }
        }
        operationIndex += 1;
        message.currentOperation = operation.tool;
        message.currentOperationIndex = operationIndex;
        message.currentOperationTotal = operations.length;
        const operationStartedAt = performance.now();
        const activity = { type: "operation", operationId: operation.operationId, tool: operation.tool, label: `正在执行 · ${OPERATION_LABELS[operation.tool] || operation.tool}`, at: Date.now() };
        (message.activity ||= []).push(activity);
        this.trimActivity(message);
        this.render();
        let issued = null;
        let executed = false;
        try {
          if (message.agentRequest?.protocolVersion === 3 && !this.coreIsCurrent(message))
            throw new Error("画布已切换，画布命令已停止");
          this.assertFresh(operation, message.baselines || {}, message.refs);
          if (operation.tool === "create_node" && ++created > MAX_CREATED_NODES)
            throw new Error(`单次最多创建 ${MAX_CREATED_NODES} 个节点`);
          issued = await this.authorizeAgentOperation(message, operation, approved);
          if (issued) {
            message.executingOperation = { operationId: operation.operationId, executionId: issued.executionId };
            this.persist();
            await this.coreBeforeExecute(message);
          }
          if (!this.busySessions.has(session.id)) throw new DOMException("已停止", "AbortError");
          if (issued) {
            if (!this.coreIsCurrent(message)) throw new Error("画布已切换，画布命令已停止");
            this.assertFresh(operation, message.baselines || {}, message.refs);
          }
          this.recordOperationStart(message, operation);
          const result = await this.executeOperation(issued?.operation || operation, message.refs, allowed, session, batchImageModel);
          executed = true;
          const imageTool = ["generate_images", "run_image_generation", "retry_generation"].includes(operation.tool);
          const imageDetail = imageTool && result?.failed?.length
            ? result.failed.map((item) => item.reason).join("；") : "";
          // 整体成功以「是否产出图片」为主：失败明细只作附加，部分成功不算整轮失败。
          const imageProduced = Boolean(result?.images?.length);
          const imageError = imageTool && imageDetail && !imageProduced ? imageDetail : "";
          message.results.push({
            operationId: operation.operationId,
            executionId: issued?.executionId,
            tool: operation.tool,
            ok: !imageError,
            success: !imageError,
            ...(imageDetail ? { errorMessage: imageDetail } : {}),
            changed: result?.changed === true,
            affectedNodeIds: [
              ...(result?.nodeIds || (result?.nodeId ? [result.nodeId] : [])),
              result?.node?.id,
              ...(result?.nodes || []).map((node) => node?.id),
            ].filter((id) => id != null),
            elapsedMs: Math.round(performance.now() - operationStartedAt),
            ...result,
          });
          const resultNodeIds = [
            ...(result?.nodeIds || (result?.nodeId ? [result.nodeId] : [])),
            result?.node?.id,
            ...(result?.nodes || []).map((node) => node?.id),
          ].filter((id) => id != null);
          resultNodeIds.forEach((id) => {
            const numericId = Number(id);
            allowed.add(numericId);
            const current = this.coreNodeSnapshots()
              .find((node) => node.id === numericId);
            if (current) message.baselines[numericId] = JSON.stringify(current);
          });
          activity.label = `${imageError ? "执行失败" : "已完成"} · ${OPERATION_LABELS[operation.tool] || operation.tool}`;
          if (result?.images?.length) {
            for (const image of result.images)
              if (!message.images.some((item) => item.id === image.id)) message.images.push(image);
          }
          activity.elapsedMs = Math.round(performance.now() - operationStartedAt);
          activity.success = !imageError;
          if (issued) {
            message.pendingOperations = [...operations.slice(operationIndex), ...trailingOperations];
            this.queueOperationResult(message, operation, issued.executionId, !imageError, imageError ? { ...result, error: imageError } : result || {});
            if (!await this.syncOperationResults(message)) break;
          }
          if (imageError) {
            message.operationError = `图片生成失败：${imageError}`;
            message.content += `\n\n${message.operationError}`;
            if (!issued) { message.status = "error"; break; }
          } else if (imageDetail) {
            // 部分成功：失败明细只写进正文，不置 operationError（否则整轮会被判失败）。
            message.content += `\n\n部分图片生成失败：${imageDetail}`;
          }
          if (operation.tool === "plan_update") message.plan = result.plan;
          if (operation.tool === "ask_user") {
            message.question = result;
            const record = {
              type: "question", id: uid("question"), operationId: operation.operationId,
              content: clone(message.content || ""), question: clone(result),
              fullQuestion: clone(operation.args || {}),
            };
            message.executionTimeline.push(record);
            message.activeQuestionId = record.id;
            message.status = "waiting_user";
            message.pendingOperations = [...operations.slice(operationIndex), ...trailingOperations];
            this.persist();
            break;
          }
        } catch (error) {
          if (issued && !this.coreCanReportExecutionError(error)) throw error;
          if (issued && executed) {
            // 动作完成后的本地处理异常不能重放；保留授权标记供人工核对。
            message.status = "error";
            message.operationError = error?.message || "操作结果未确认，请检查画布";
            break;
          } else if (!issued && message.agentRequest?.protocolVersion === 3 && !READ_ONLY_AGENT_TOOLS.has(operation.tool) && !AGENT_CONTROL_TOOLS.has(operation.tool)) {
            message.status = "error";
            void this.cancelJobRequest(`/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}`, "对话任务");
            throw error;
          }
          activity.label = `执行失败 · ${OPERATION_LABELS[operation.tool] || operation.tool}：${error?.message || "操作失败"}`;
          activity.elapsedMs = Math.round(performance.now() - operationStartedAt);
          activity.success = false;
          message.results.push({
            operationId: operation.operationId, executionId: issued?.executionId,
            tool: operation.tool,
            ok: false,
            success: false,
            changed: false,
            affectedNodeIds: [],
            elapsedMs: Math.round(performance.now() - operationStartedAt),
            error: { code: "tool_execution_failed", message: error?.message || "操作失败" },
            errorMessage: error?.message || "操作失败",
          });
          if (issued) {
            message.pendingOperations = [...operations.slice(operationIndex), ...trailingOperations];
            this.queueOperationResult(message, operation, issued.executionId, false, { error: error?.message || "操作失败" });
            if (!await this.syncOperationResults(message)) break;
          }
          if (["generate_images", "run_image_generation", "retry_generation"].includes(operation.tool)) {
            message.operationError = `图片生成失败：${error?.message || "操作失败"}`;
            message.content += `\n\n${message.operationError}`;
            if (!issued) { message.status = "error"; break; }
          }
        }
        this.render();
      }
      delete message.currentOperation;
      delete message.currentOperationIndex;
      delete message.currentOperationTotal;
      const success = (message.results || []).filter(
        (item) => item.success,
      ).length;
      const failed = (message.results || []).filter(
        (item) => !item.success,
      ).length;
      const waitingUser = message.status === "waiting_user" || message.status === "sync_pending";
      const stopped = !waitingUser && !this.busySessions.has(session.id);
      if (!waitingUser) {
        message.completion = {
          status: message.status === "error" ? "error" : stopped ? "stopped" : "complete",
          success,
          failed,
          images: message.images?.length || 0,
        };
        message.status = message.completion.status;
        message.executionEndedAt = Date.now();
      }

      this.coreExecutionEffects(message, waitingUser, stopped, success);

    } finally {
      delete message.currentOperation;
      delete message.currentOperationIndex;
      delete message.currentOperationTotal;
      this.coreEndHistory();
      this.stopExecutionClock();
      this.setBusy(session.id, false);
      session.updatedAt = Date.now();
      await this.coreSaveResults(message);
      this.persist();
      this.render();
    }
  }

  operationNodeIds(operation, refs) {
    const args = operation.args || {};
    const values = [
      args.nodeId,
      ...(Array.isArray(args.nodeIds) ? args.nodeIds : []),
      args.fromNodeId,
      args.toNodeId,
    ].filter((value) => value != null);
    return values
      .map((value) =>
        typeof value === "string" && value.startsWith("$")
          ? Number(refs[value.slice(1)])
          : Number(value),
      )
      .filter(Number.isFinite);
  }

  async generationParams(args = {}, prompt = "", refs = []) {
    const data = {
      count: 1,
      quality: "自动",
      resolution: "1K",
      ratio: "自动",
      fitImage: false,
      customRatioWidth: 3,
      customRatioHeight: 4,
      automaticRatioWidth: 3,
      automaticRatioHeight: 4,
      customWidth: 1008,
      customHeight: 1344,
      alignTo16: true,
    };
    const params = { ...data, ...(args.params || {}), ...args };
    GENERATION_KEYS.forEach((key) => {
      if (!(key in params)) return;
      let value = params[key];
      if (key === "count")
        value = Math.max(1, Math.min(4, Number(value) || 1));
      else if (["customWidth", "customHeight"].includes(key))
        value = Math.max(16, Math.min(8192, Number(value) || 1024));
      else if (["customRatioWidth", "customRatioHeight"].includes(key))
        value = Math.max(1, Math.min(100, Number(value) || 1));
      else if (["fitImage", "alignTo16"].includes(key))
        value = value === true || value === "true";
      else if (key === "resolution")
        value = GENERATION_RESOLUTIONS.has(String(value).toUpperCase())
          ? String(value).toUpperCase()
          : data.resolution;
      else if (key === "quality")
        value = GENERATION_QUALITIES.has(value) ? value : data.quality;
      else if (key === "ratio")
        value = GENERATION_RATIOS.has(value) ? value : data.ratio;
      data[key] = value;
    });
    const automaticRatio = data.ratio === "自动"
      ? resolveAutomaticRatio(prompt, await this.loadReferenceImageDimensions(refs))
      : null;
    if (automaticRatio) {
      data.automaticRatioWidth = automaticRatio.width;
      data.automaticRatioHeight = automaticRatio.height;
    }
    const size = this.coreGenerationSize(data);
    return {
      ...data,
      customWidth: size.width,
      customHeight: size.height,
      autoSize: data.ratio === "自动" && !automaticRatio,
    };
  }

  async pollBackgroundGeneration(job, controller, options = {}) {
    const startedAt = Date.now();
    const timeouts = this.resolveImageTimeouts();
    const deadlineAt = Number(options.deadlineAt)
      || (timeouts.enabled ? startedAt + timeouts.totalMs : Infinity);
    const buildError = (reason) => {
      const error = new Error(reason);
      error.code = "IMAGE_GENERATION_FAILED";
      error.imageJobId = job.jobId;
      error.reason = reason;
      error.elapsedMs = Date.now() - startedAt;
      return error;
    };
    const checkCurrent = () => {
      if (controller.signal.aborted || (this.coreIsCurrent && !this.coreIsCurrent(options.message?.agentRequest ? options.message : { agentRequest: job.request })))
        throw new DOMException("已停止或来源已切换", "AbortError");
    };
    let createJob = !job.created;
    let backoff = POLL_BACKOFF_INITIAL;
    let lastProgressAt = Date.now();
    let progressKey = "";
    while (!controller.signal.aborted) {
      if (timeouts.enabled && Date.now() > deadlineAt)
        throw buildError(`整次生图超时（超过 ${durationText(timeouts.totalMs)} 未完成）`);
      const request = createRequestSignal(
        controller.signal,
        timeouts.enabled ? timeouts.fetchMs : 0,
      );
      let response, payload;
      try {
        const pending = this.httpFetch(
          `/api/generate/image/jobs/${encodeURIComponent(job.jobId)}`,
          {
            method: createJob ? "POST" : "GET",
            headers: createJob ? { "Content-Type": "application/json" } : undefined,
            body: createJob ? JSON.stringify(job.request) : undefined,
            signal: request.signal || controller.signal,
          },
        ).then(async (result) => ({ response: result, payload: await result.json() }));
        // 与硬超时 promise 竞速：即便 fetch 实现不理会 abort signal，这次请求也一定会在
        // fetchMs 内结束（否则「首个候选的 Promise 永不 settle」会再次堵死整条链路）。
        ({ response, payload } = request.timeoutPromise
          ? await Promise.race([pending, request.timeoutPromise])
          : await pending);
      } catch (error) {
        // 「用户已停止」永远优先于「超时」：用户在 fetchMs 到点同一瞬间点停止时，
        // Promise.race 可能先拿到 timeoutPromise 的 TimeoutError —— 若先判 TimeoutError，
        // 就会抛一个**可切换**的错误，导致用户已停止却还发新请求、切到下一个平台。
        if (controller.signal.aborted || error?.name === "AbortError")
          throw new DOMException("已停止", "AbortError");
        if (error?.name === "TimeoutError")
          throw buildError(`请求超时（${durationText(timeouts.fetchMs)} 未响应）`);
        throw buildError(error?.message || "网络请求失败");
      } finally {
        request.dispose();
      }
      checkCurrent();
      if (!response.ok) throw buildError(payload.detail || `图片生成失败（HTTP ${response.status}）`);
      job.created = true;
      job.status = payload.status;
      job.retrySafe = payload.status === 'error' && payload.retrySafe === true;
      job.failureConfirmed = payload.status === 'error' && (payload.failureConfirmed === true || job.retrySafe);
      if (timeouts.enabled) {
        const key = imageProgressKey(payload);
        if (key !== progressKey) {
          progressKey = key;
          lastProgressAt = Date.now();
        } else if (Date.now() - lastProgressAt > timeouts.stallMs) {
          throw buildError(`图片生成停滞（${durationText(timeouts.stallMs)} 无进展）`);
        }
        if (Date.now() > deadlineAt)
          throw buildError(`整次生图超时（超过 ${durationText(timeouts.totalMs)} 未完成）`);
      }
      if (payload.status === "generating") {
        createJob = false;
        await this.waitForNextPoll(backoff, controller);
        backoff = Math.min(backoff * 2, POLL_BACKOFF_MAX);
        continue;
      }
      if (payload.status === "cancelled")
        throw new DOMException("已停止", "AbortError");
      if (payload.status === "success" && Array.isArray(payload.images)) {
        // [R27] 部分失败契约：记录后端返回的 failed 明细，供 generateImages 汇总提示
        job.failed = Array.isArray(payload.failed) ? payload.failed : [];
        const images = [];
        for (const [index, item] of payload.images.entries()) {
          const url = await this.corePersistImage(item.url);
          checkCurrent();
          images.push({
            id: `${job.jobId}-${index}`,
            url,
            width: Number(item.width) || Number(job.request.width) || 1,
            height: Number(item.height) || Number(job.request.height) || 1,
            elapsed: Number(item.elapsed) || 0,
            receivedAt: Date.now(),
            meta: job.snapshot,
          });
        }
        return images;
      }
      throw buildError(payload.error || "图片生成失败");
    }
    throw new DOMException("已停止", "AbortError");
  }

  pushImageActivity(message, type, payload = {}) {
    if (!message) return;
    const event = {
      type,
      kind: "image",
      platformId: payload.platformId || "",
      model: payload.model || "",
      imageJobId: payload.imageJobId || "",
      index: Number.isFinite(payload.index) ? payload.index : 0,
      attempt: Number.isFinite(payload.attempt) ? payload.attempt : 1,
      attempts: Number.isFinite(payload.attempts) ? payload.attempts : 1,
      // 生图事件统一写「秒」，与后端事件口径一致；渲染时由 normalizeAt 归一化。
      at: Date.now() / 1000,
    };
    if (payload.reason) event.reason = payload.reason;
    if (Number.isFinite(payload.elapsedMs)) event.elapsedMs = payload.elapsedMs;
    if (payload.switchTo) event.switchTo = payload.switchTo;
    (message.activity ||= []).push(event);
    this.trimActivity(message);
    this.persist();
    this.render();
  }

  trimActivity(message) {
    const list = message.activity || [];
    if (list.length <= MAX_ACTIVITY_EVENTS) return;
    let excess = list.length - MAX_ACTIVITY_EVENTS;
    const removable = [];
    for (const [index, event] of list.entries()) {
      const level = activityTrimLevel(event);
      if (level === ACTIVITY_TRIM_NEVER) continue;
      removable.push({ index, level });
    }
    // 先按层级、再按出现顺序裁剪；同层保留较早出现的。
    removable.sort((a, b) => a.level - b.level || a.index - b.index);
    const drop = new Set();
    for (const item of removable) {
      if (excess <= 0) break;
      drop.add(item.index);
      excess -= 1;
    }
    if (drop.size) message.activity = list.filter((_, index) => !drop.has(index));
    this.enforceActivityHardLimit(message);
  }

  enforceActivityHardLimit(message) {
    const current = message.activity || [];
    if (current.length <= MAX_ACTIVITY_HARD_LIMIT) return;
    const overflow = current.length - MAX_ACTIVITY_HARD_LIMIT;
    const forced = new Set();
    for (const [index, event] of current.entries()) {
      if (forced.size >= overflow) break;
      if (activityTrimLevel(event) === ACTIVITY_TRIM_NEVER) forced.add(index);
    }
    // 失败事件不足以填满溢出量时，再从最老的开始强制裁剪（含服务端事件）。
    for (const [index] of current.entries()) {
      if (forced.size >= overflow) break;
      if (!forced.has(index)) forced.add(index);
    }
    message.activity = current.filter((_, index) => !forced.has(index));
  }

  imageFailureSummary(failed) {
    const attempts = (failed || []).flatMap((item) => item.attempts || []);
    const platforms = new Set(attempts.map((item) => item.platformId)).size;
    const detail = attempts
      .map((item) => `${this.platformName(item.platformId)} / ${item.model}：${imageReasonText(item.reason)}`)
      .join("；");
    return `图片生成失败：已尝试 ${platforms || 1} 个平台（${detail || "无可用平台"}），请检查网络/额度或稍后重试`;
  }

  registerJobController(sessionId, controller) {
    this.jobControllers ||= new Map();
    const set = this.jobControllers.get(sessionId) || new Set();
    set.add(controller);
    this.jobControllers.set(sessionId, set);
    return controller;
  }

  unregisterJobController(sessionId, controller) {
    const set = this.jobControllers?.get(sessionId);
    if (!set) return;
    set.delete(controller);
    if (!set.size) this.jobControllers.delete(sessionId);
  }

  async generateImages(args, session, modelOverride = null) {
    if (!this.settings.imagePlatformId || !this.settings.imageModel)
      throw new Error("请先选择可用的图片模型");
    const prompt = text(args.prompt || args.text || "");
    if (!prompt) throw new Error("请提供图片提示词");
    const previousImages = session.messages.slice(0, -1).flatMap((message) => message.images || []);
    const requestedRefs = Array.isArray(args.referenceImages) ? args.referenceImages : [];
    const lastUserText = [...session.messages].reverse().find((message) => message.role === "user")?.content || "";
    const continuing = !requestedRefs.length && /继续(?:修改|改)|(?:这张|那张|上一张|上张|刚才|上次|在此基础上).{0,25}(?:改|修改|调整|重做|变|换|生成)/.test(lastUserText);
    const refs = [
      ...new Set(
        [
          ...requestedRefs.flatMap((value) => {
            if (typeof value !== "string" || !value.startsWith("agent-image:")) return [value];
            return [previousImages.find((image) => `agent-image:${image.id}` === value)?.url];
          }),
          ...(continuing ? [previousImages.at(-1)?.url] : []),
          ...this.activeAttachments().flatMap((item) => item.imageUrls || []),
        ].filter(Boolean),
      ),
    ].map((url, index) => ({ url, name: `参考图${index + 1}` }));
    if (refs.length > MAX_REFERENCE_IMAGES) throw new Error(`参考图最多支持 ${MAX_REFERENCE_IMAGES} 张，当前 ${refs.length} 张，请先移除多余图片`);
    const agentRatio = args.ratio ?? args.params?.ratio;
    const agentResolution = String(args.resolution ?? args.params?.resolution ?? "").toUpperCase();
    const params = await this.generationParams({
      ...args,
      resolution: this.settings.ratioAuto
        ? (GENERATION_RESOLUTIONS.has(agentResolution) ? agentResolution : "1K")
        : this.settings.resolution,
      ratio: this.settings.ratioAuto
        ? (GENERATION_RATIOS.has(agentRatio) ? agentRatio : "自动")
        : this.settings.ratio,
    }, prompt, refs);
    const count = Math.max(1, Number(params.count) || 1);
    // 候选平台：按 platformId 去重后最多 MAX_IMAGE_PLATFORMS 个；autoModel 关闭时只有一个候选。
    const candidates = this.imageCandidates(modelOverride);
    if (!candidates[0]) throw new Error("请先选择可用的图片模型");
    const message = this.coreActiveMessage(session);
    // 每张图一个独立 slot：状态独立、进度独立、成功/失败各自立即结算，不等整批。
    const slots = [];
    for (let index = 0; index < count; index += 1) {
      const placeholder = {
        id: `${uid("pending").slice(0, 40)}-${index}`,
        status: "generating",
        width: Number(params.customWidth) || 1,
        height: Number(params.customHeight) || 1,
        model: candidates[0],
      };
      slots.push({
        index,
        id: placeholder.id,
        status: "generating",
        jobId: "",
        candidate: candidates[0],
        platformId: candidates[0].platformId,
        model: candidates[0].model,
        attempts: [],
        partialFailed: [],
        image: null,
        error: "",
        startedAt: Date.now(),
        endedAt: 0,
        placeholder,
        controller: null,
        cancelled: false,
      });
    }
    if (message) {
      message.generatingImages = [
        ...(message.generatingImages || []),
        ...slots.map((slot) => slot.placeholder),
      ];
      this.persist();
      this.render();
    }
    const sessionController = this.controllers.get(session.id) || null;
    // 整批共享的总截止时刻：4min 是**一次 generateImages 调用（整批）**的上限，
    // 不是每张图各算一份 —— 否则 count=4 且全部挂起时用户要等 4×4min。
    const batchDeadlineAt = Date.now() + this.resolveImageTimeouts().totalMs;
    try {
      const outcomes = await Promise.allSettled(
        slots.map((slot) => this.runImageSlot(slot, {
          session, message, params, prompt, refs, candidates, sessionController, batchDeadlineAt,
        })),
      );
      // 用户停止：任一 slot 抛 AbortError 即整体终止（不计失败、不切换平台）。
      for (const outcome of outcomes) {
        if (outcome.status === "rejected" && outcome.reason?.name === "AbortError") throw outcome.reason;
      }
      this.coreValidateImageOutcomes(outcomes, slots);
      const images = [];
      const failed = [];
      for (const [index, outcome] of outcomes.entries()) {
        const slot = slots[index];
        if (outcome.status === "fulfilled") {
          images.push(...(outcome.value?.images || []));
          continue;
        }
        failed.push({
          index,
          reason: slot.error || outcome.reason?.message || "图片生成失败",
          attempts: slot.attempts,
          platformId: slot.platformId,
          model: slot.model,
        });
      }
      // 一张都没产出才算整体失败；部分成功照常返回，失败明细只作附加说明。
      const result = {
        images,
        failed,
        // slots 只回传可序列化的摘要：AbortController / 占位对象不能进持久化消息。
        slots: slots.map((slot) => ({
          index: slot.index,
          id: slot.id,
          status: slot.status,
          platformId: slot.platformId,
          model: slot.model,
          attempts: slot.attempts,
          error: slot.error,
          startedAt: slot.startedAt,
          endedAt: slot.endedAt,
        })),
      };
      if (!images.length && failed.length) return this.coreImageFailureResult(result);
      return result;
    } finally {
      if (message) {
        // 只清理仍在 generating 的占位；failed 条目保留，供画廊渲染失败卡片。
        const pendingIds = new Set(
          slots.filter((slot) => slot.status === "generating").map((slot) => slot.id),
        );
        message.generatingImages = (message.generatingImages || [])
          .filter((image) => !pendingIds.has(image.id));
        if (!message.generatingImages.length) delete message.generatingImages;
        this.persist();
        this.render();
      }
    }
  }

  async runImageSlot(slot, context) {
    const { session, message, params, prompt, refs, candidates, sessionController, batchDeadlineAt } = context;
    const slotController = deriveController(sessionController?.signal);
    slot.controller = slotController;
    this.registerJobController(session.id, slotController);
    // 整批共享的截止时刻（由 generateImages 传入）；调用方未传时退回自算，保证兼容。
    const deadlineAt = Number(batchDeadlineAt)
      || (Date.now() + this.resolveImageTimeouts().totalMs);
    let previous = null;
    try {
      for (const [attemptIndex, candidate] of candidates.entries()) {
        if (slotController.signal.aborted) throw new DOMException("已停止", "AbortError");
        const attemptStartedAt = Date.now();
        const job = {
          jobId: uid("img").slice(0, 80),
          created: false,
          request: {
            ...this.coreImageSource(),
            platformId: candidate.platformId,
            model: candidate.model,
            prompt,
            count: 1,
            width: Number(params.customWidth),
            height: Number(params.customHeight),
            quality: params.quality,
            size: params.autoSize ? "auto" : undefined,
            referenceImages: refs.map((item) => item.url),
          },
          snapshot: this.generationSnapshot(prompt, params, refs, candidate),
          noRetry: true,
        };
        slot.jobId = job.jobId;
        slot.candidate = candidate;
        slot.platformId = candidate.platformId;
        slot.model = candidate.model;
        const jobs = this.backgroundJobs.get(session.id) || new Set();
        jobs.add(job);
        this.backgroundJobs.set(session.id, jobs);
        if (message) {
          message.backgroundJobs ||= [];
          message.backgroundJobs.push({
            jobId: job.jobId,
            request: job.request,
            snapshot: job.snapshot,
            noRetry: true,
            index: slot.index,
            attempt: attemptIndex + 1,
            candidate,
          });
          slot.placeholder.model = candidate;
          // 切换候选后占位当前用的模型要落盘，否则刷新后「生成中」占位回到旧候选。
          this.persist();
          this.render();
        }
        slot.confirmedFailure = false;
        await this.corePrepareImageJob(job, slot, context);
        // 首个候选记「尝试」，之后记「切换」，让模型请求记录能逐条读出切换过程。
        this.pushImageActivity(message, attemptIndex === 0 ? "image_model_attempt" : "image_model_switch", {
          platformId: previous?.platformId || candidate.platformId,
          model: previous?.model || candidate.model,
          imageJobId: job.jobId,
          index: slot.index,
          attempt: attemptIndex + 1,
          switchTo: previous ? { platformId: candidate.platformId, model: candidate.model } : undefined,
          reason: previous?.reason,
        });
        previous = { platformId: candidate.platformId, model: candidate.model, reason: "" };
        // 每次候选一个子控制器：失败时只中断本轮在途请求，不影响下一轮候选。
        const attemptController = deriveController(slotController.signal);
        try {
          const images = await this.pollBackgroundGeneration(job, attemptController, { deadlineAt, message });
          if (slotController.signal.aborted || !this.coreIsCurrent(message?.agentRequest ? message : { agentRequest: job.request }))
            throw new DOMException("已停止或来源已切换", "AbortError");
          const partial = Array.isArray(job.failed) ? job.failed : [];
          slot.partialFailed = partial;
          if (!images.length) {
            const reason = partial[0]?.reason || "上游未返回可用图片";
            const error = new Error(reason);
            error.code = "IMAGE_GENERATION_FAILED";
            error.reason = reason;
            error.elapsedMs = Date.now() - attemptStartedAt;
            throw error;
          }
          // 成功：立刻写入结果并移除该张占位，不等整批完成。
          slot.status = "success";
          slot.image = images[0];
          slot.endedAt = Date.now();
          if (message && images[0]) {
            message.images ||= [];
            if (!message.images.some((image) => image.id === images[0].id))
              message.images.push(images[0]);
            message.generatingImages = (message.generatingImages || [])
              .filter((image) => image.id !== slot.id);
            this.persist();
            this.render();
          }
          this.pushImageActivity(message, "image_model_selected", {
            platformId: candidate.platformId,
            model: candidate.model,
            imageJobId: job.jobId,
            index: slot.index,
            attempt: attemptIndex + 1,
            attempts: attemptIndex + 1,
            elapsedMs: Date.now() - attemptStartedAt,
          });
          return { images, model: candidate, slot };
        } catch (error) {
          // 用户主动停止：直接终止，不记失败、不切换平台。
          if (slotController.signal.aborted || error?.name === "AbortError" || !this.coreIsCurrent(message?.agentRequest ? message : { agentRequest: job.request })) {
            job.unconfirmed = true;
            throw new DOMException("已停止或来源已切换", "AbortError");
          }
          const reason = imageReasonText(error?.reason || error?.message || "图片生成失败");
          const elapsedMs = Date.now() - attemptStartedAt;
          slot.attempts.push({
            platformId: candidate.platformId,
            model: candidate.model,
            reason,
            elapsedMs,
            jobId: job.jobId,
          });
          slot.error = reason;
          if (previous) previous.reason = reason;
          attemptController.abort();
          // Unknown outcomes keep their original job ID for GET-only recovery.
          if (job.retrySafe !== true) {
            slot.status = 'failed';
            slot.placeholder.status = 'failed';
            slot.placeholder.error = `${reason}；请核对原任务，未自动切换平台`;
            slot.error = slot.placeholder.error;
            slot.confirmedFailure = job.failureConfirmed === true;
            job.unconfirmed = !slot.confirmedFailure;
            slot.unconfirmed = job.unconfirmed;
            if (message) { this.persist(); this.render(); }
            throw error;
          }
          slot.confirmedFailure = true;
          this.pushImageActivity(message, "image_model_failed", {
            platformId: candidate.platformId,
            model: candidate.model,
            reason,
            elapsedMs,
            imageJobId: job.jobId,
            index: slot.index,
            attempt: attemptIndex + 1,
            attempts: slot.attempts.length,
          });
          // 继续下一个候选平台（autoModel 关闭时候选只有一个，等价于首次失败即终态）。
        } finally {
          attemptController.abort();
          if (!job.unconfirmed) {
            jobs.delete(job);
            if (message) message.backgroundJobs = (message.backgroundJobs || []).filter((item) => item?.jobId !== job.jobId);
          }
        }
      }
      // 候选耗尽：占位**原地改为**失败态，立即落盘 + 渲染。
      slot.status = "failed";
      slot.endedAt = Date.now();
      const placeholder = slot.placeholder;
      placeholder.status = "failed";
      placeholder.error = slot.error || "图片生成失败";
      placeholder.platformId = slot.platformId;
      // 失败态与成功态、切换候选后保持同一结构（对象），避免卡片取名时拿到 undefined / [object Object]。
      placeholder.model = { platformId: slot.platformId, model: slot.model };
      placeholder.endedAt = slot.endedAt;
      placeholder.elapsedMs = slot.attempts.reduce(
        (total, item) => total + (Number(item.elapsedMs) || 0),
        0,
      );
      placeholder.attempts = slot.attempts;
      if (message) {
        this.persist();
        this.render();
      }
      throw new Error(slot.error || "图片生成失败");
    } finally {
      slotController.abort();
      this.unregisterJobController(session.id, slotController);
    }
  }

  buildAgentHistory(messages) {
    return messages.filter((message) => ["user", "assistant"].includes(message.role)).map((message) => {
      const replies = message.role === "assistant" ? [...(message.replyHistory || [])] : [];
      if (message.content && message.content !== replies.at(-1)) replies.push(message.content);
      const entry = { role: message.role, content: replies.length ? replies.join("\n\n") : message.content || "" };
      for (const key of ["operations", "results"]) if (message[key]?.length) entry[key] = historyValue(message[key]);
      const questions = (message.executionTimeline || []).filter((record) => record.type === "question" && record.answerStatus === "answered")
        .map(({ content, question, fullQuestion, answer }) => ({ content, question: fullQuestion || question, answer }));
      if (message.questionHistory?.length) questions.push(...message.questionHistory.map(({ content, question, answer }) => ({ content, question, answer })));
      if (!questions.length && message.userAnswer) questions.push({ question: message.question || null, answer: message.userAnswer });
      if (questions.length) entry.questionHistory = historyValue(questions);
      if (message.images?.length) entry.images = message.images.map((image) => ({ marker: `agent-image:${image.id}`, prompt: image.meta?.prompt || image.meta?.run?.prompt || "" }));
      return entry;
    });
  }

  contextMetaLabel(meta) {
    return agentContextLabel(meta, this.settings);
  }

  receiveContextMeta(message, payload) {
    const meta = payload?.contextMeta || payload?.result?.contextMeta || payload?.detail?.contextMeta;
    if (meta && meta.version === 1) {
      message.contextMeta = clone(meta);
      this.persist();
      this.render();
    }
  }
}
