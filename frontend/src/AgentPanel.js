import { STORAGE_KEYS } from './storageKeys.js';
import { resolveAutomaticRatio } from "./generationRatioResolver.js";
import { MAX_REFERENCE_IMAGES } from "./constants.js";
import { icons as sharedIcons } from "./icons.js";
import { agentCanvasMethods, MAX_CREATED_NODES } from "./AgentCanvasOperations.js";
import { localizeGenerationError } from "./ErrorHandler.js";

const SKILL_BOOK_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M8 4L8 13.3333" stroke-linecap="round" stroke="currentColor"/><path d="M7.99967 4.01086C7.54175 3.50154 6.21418 2.6144 3.98671 2.19029C2.85827 1.97544 2.29405 1.86801 1.81353 2.27976C1.33301 2.69152 1.33301 3.36015 1.33301 4.69741V9.50331C1.33301 10.726 1.33301 11.3374 1.64141 11.7191C1.9498 12.1008 2.62877 12.2301 3.98671 12.4886C5.19723 12.7191 6.14197 13.0864 6.8258 13.4554C7.49859 13.8185 7.83501 14 7.99967 14C8.16434 14 8.50075 13.8185 9.17355 13.4554C9.85738 13.0864 10.8021 12.7191 12.0126 12.4886C13.3706 12.2301 14.0495 12.1008 14.3579 11.7191C14.6663 11.3374 14.6663 10.726 14.6663 9.50331V4.69741C14.6663 3.36015 14.6663 2.69152 14.1858 2.27976C13.7053 1.86801 13.1411 1.97544 12.0126 2.19029C9.78517 2.6144 8.4576 3.50154 7.99967 4.01086Z" stroke-linecap="round" stroke-linejoin="round" stroke="currentColor"/></svg>';
const MAX_OPERATIONS = 60;
const MAX_AGENT_TOOL_ROUNDS = 4;
const POLL_BACKOFF_INITIAL = 1000;
const POLL_BACKOFF_MAX = 5000;
// 等待节点生成结束的上限：后端重启/任务丢失时节点状态不会回写，没有超时就会永久 busy。
const GENERATION_WAIT_TIMEOUT = 120000;
const GENERATION_WAIT_INTERVAL = 500;
// ===== Agent 生图链路（自动切换平台 + 三层超时）=====
// L1 单次 fetch 超时：网络挂死时不能无限等待，20s 无响应即判本次尝试失败并切换平台。
const IMAGE_FETCH_TIMEOUT = 20000;
// L2 无进展停滞超时：后端一直回 generating 但没有任何进展时的兜底（60s）。
const IMAGE_STALL_TIMEOUT = 60000;
// L3 整次生图总上限：单张图（含所有候选平台）累计耗时上限（4min）。
const IMAGE_TOTAL_DEADLINE = 240000;
// 单次生图最多尝试的平台数量（按 platformId 去重后封顶）。
const MAX_IMAGE_PLATFORMS = 3;
// 生图超时总开关：置为 false 即整体退回改造前行为（便于对照排查）。
const IMAGE_TIMEOUT_ENABLED = true;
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
// 生图超时参数（模块级默认值）。实例可用 `panel.imageTimeouts = {...}` 覆盖，
// 覆盖在**每次调用时**读取（见 resolveImageTimeouts），不在模块加载时固化，
// 这样单测才能注入毫秒级阈值、在毫秒级跑完三层超时用例。
export const IMAGE_TIMEOUT_PARAMS = {
  fetchMs: IMAGE_FETCH_TIMEOUT,
  stallMs: IMAGE_STALL_TIMEOUT,
  totalMs: IMAGE_TOTAL_DEADLINE,
  maxPlatforms: MAX_IMAGE_PLATFORMS,
  enabled: IMAGE_TIMEOUT_ENABLED,
};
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
// 生图候选平台序列（纯函数）：按 platformId 去重（同一平台只保留其首选模型）并封顶 maxPlatforms。
// 抽成纯函数是为了能**直接断言**去重粒度与封顶顺序，不必驱动整条生图链路。
export const planImageCandidates = (models, maxPlatforms = MAX_IMAGE_PLATFORMS) => {
  const list = [];
  for (const item of Array.isArray(models) ? models : []) {
    if (!item?.platformId || !item?.model) continue;
    if (list.some((entry) => entry.platformId === item.platformId)) continue;
    list.push({ platformId: item.platformId, model: item.model });
  }
  const limit = Number(maxPlatforms);
  return list.slice(0, Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : MAX_IMAGE_PLATFORMS);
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
const getDataset = (event, sel) => event.target.closest(sel)?.dataset;
const requestsCanvasRead = (value) => !/(?:不要|别|禁止|无需|不必).{0,6}(?:读取|查看|看看|查询|检查|分析|扫描).{0,12}(?:画布|节点|连线)/.test(value)
  && /(?:读取|查看|看看|列出|查询|检查|分析|总结|获取|扫描|搜索|找).{0,12}(?:画布|节点|连线)|(?:画布|节点|连线).{0,12}(?:有哪些|有什么|有没有|是什么|读取|查看|列出|查询|分析|总结)/.test(value);
const READ_SCOPE_LABELS = { attachments: "附加节点", selection: "当前选区", viewport: "当前视口", all: "整张画布" };
// 历史仅去除图片二进制冗余；不截断文本或工具结果。
const historyValue = (value) => {
  if (typeof value === "string" && /^data:image\//i.test(value)) return "[图片数据已省略]";
  if (Array.isArray(value)) return value.map(historyValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, historyValue(item)]));
  return value;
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

const OPERATION_LABELS = {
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

export class AgentPanel {
  constructor(state, icons = {}) {
    this.state = state;
    this.icons = icons;
    this.apiSettings = { activePlatformId: "", platforms: [] };
    this.persistedPlatformIds = new Set();
    this.settings = {
      mode: "auto",
      ratioAuto: true,
      ratio: "自动",
      resolution: "1K",
      textPlatformId: "",
      textModel: "",
      imagePlatformId: "",
      imageModel: "",
      autoModel: true,
    };
    this.selectedSkillId = "";
    this.skills = [];
    this.skillsError = "";
    this.skillsWarnings = [];
    this.skillsLoadId = 0;
    this.skillsLoading = false;
    this.skillsMenuOpen = false;
    this.draftAttachments = [];
    this.busySessions = new Set();
    this.controllers = new Map();
    // 后台生图轮询控制器（按会话）：与对话控制器分开登记，
    // 保证「停止」一定能中断所有在途图片轮询，即使会话控制器已被对话任务释放。
    this.jobControllers = new Map();
    this.activeGenerationIds = new Map();
    this.backgroundJobs = new Map();
    this.draggingImage = null;
    this.deleteSessionId = "";
    this.editingSessionId = "";
    this.sessionMenuOpen = false;
    this.ratioMenuOpen = false;
    this.modelMenuOpen = false;
    this.draftNewSession = false;
    this.draftSession = null;
    this.uploadNotice = "";
    this.panelWidth = Math.max(
      360,
      Math.min(
        720,
        Number(localStorage.getItem(STORAGE_KEYS.agentPanelWidth)) || 420,
      ),
    );
    this.resumingMessages = new Set();
    this.executionClock = 0;
    this.createRoot();
    this.bind();
    void this.loadSettings();
  }

  appendSvg(target, source, fallback) {
    if (!source) {
      target.textContent = fallback;
      return;
    }
    const svg = new DOMParser().parseFromString(
      source,
      "image/svg+xml",
    ).documentElement;
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    svg.setAttribute("aria-hidden", "true");
    for (const node of svg.querySelectorAll("[fill], [stroke]")) {
      for (const attribute of ["fill", "stroke"]) {
        if (
          /^(?:#1c2024|#1f2533|var\()/i.test(node.getAttribute(attribute) || "")
        )
          node.setAttribute(attribute, "currentColor");
      }
    }
    target.appendChild(document.importNode(svg, true));
  }

  createRoot() {
    const root = document.createElement("aside");
    root.id = "agent-panel";
    root.hidden = true;
    root.style.width = `${this.panelWidth}px`;
    root.innerHTML = `
      <button class="agent-resize-handle" type="button" aria-label="调整 Agent 面板宽度"></button>
      <header class="agent-header">
        <button class="agent-conversation-trigger" type="button" data-agent-action="sessions" aria-haspopup="menu" aria-expanded="false"><span class="agent-conversation-title">未命名对话</span><i></i></button>
        <div class="agent-header-actions">
          <button class="agent-icon-button" type="button" data-agent-action="new-session" aria-label="新对话" title="新对话"><span class="agent-svg-icon">${this.state.nodeManager.inlineIcon('agent-new-chat')}</span></button>
          <button class="agent-icon-button" type="button" data-agent-action="close" aria-label="收起侧边栏" title="收起侧边栏"><span class="agent-svg-icon">${this.state.nodeManager.inlineIcon('agent-sidebar')}</span></button>
        </div>
      </header>
      <div class="agent-session-menu" role="menu" hidden></div>
      <main class="agent-messages" aria-live="polite"></main>
      <form class="agent-compose">
        <div class="agent-compose-box">
          <div class="agent-skill-chip" hidden><span class="agent-skill-icon">${SKILL_BOOK_ICON}</span><span class="agent-skill-chip-name"></span><button type="button" data-agent-action="remove-skill" aria-label="移除所选技能">×</button></div>
          <div class="agent-attachments"></div>
          <textarea class="agent-input" rows="3" maxlength="20000" placeholder="开始你的创作" aria-label="发送给 Agent"></textarea>
          <p class="agent-compose-notice" hidden></p>
          <footer class="agent-footer">
            <div class="agent-footer-left">
              <button class="agent-compact-button agent-upload" type="button" data-agent-action="upload" aria-label="上传本地图片" title="上传本地图片">＋</button>
              <button class="agent-compact-button agent-ratio-button" type="button" data-agent-action="ratio-menu" aria-haspopup="dialog" aria-expanded="false">${this.state.nodeManager.inlineIcon('resolution')}<span class="agent-ratio-label"></span><i></i></button>
              <button class="agent-compact-button agent-skill-button" type="button" data-agent-action="skills-menu" aria-haspopup="dialog" aria-controls="agent-skill-popover" aria-expanded="false"><span class="agent-skill-icon">${SKILL_BOOK_ICON}</span><span>技能</span><i></i></button>
            </div>
            <div class="agent-footer-right">
              <button class="agent-compact-button agent-preferences-button" type="button" data-agent-action="preferences" aria-haspopup="dialog" aria-expanded="false"><span class="agent-svg-icon">${this.state.nodeManager.inlineIcon('agent-preferences')}</span><span>模型偏好</span></button>
              <button class="agent-send" type="submit" aria-label="发送"><span class="agent-svg-icon">${this.state.nodeManager.inlineIcon('agent-send')}</span></button>
            </div>
          </footer>
          <section id="agent-skill-popover" class="agent-skill-popover" role="dialog" aria-label="选择技能" hidden>
            <label class="agent-skill-search-box"><span class="agent-skill-icon">${sharedIcons['template-search']}</span><input class="agent-skill-search" type="search" placeholder="搜索技能" aria-label="搜索技能" autocomplete="off"></label>
            <div class="agent-skill-scroll"><p class="agent-skill-heading">技能</p><p class="agent-skill-status" role="status" aria-live="polite" hidden></p><div class="agent-skill-list" role="group" aria-label="可用技能"></div></div>
          </section>
          <input class="agent-file-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp" multiple hidden>
        </div>
      </form>
      <section class="agent-ratio-popover" role="dialog" aria-label="比例设置" hidden>
        <header><strong>比例设置</strong><label><span>自动</span><input class="agent-auto-ratio" type="checkbox" role="switch"><i></i></label></header>
        <div class="agent-ratio-group"><span>清晰度</span><div class="agent-resolution-options">
          ${[...GENERATION_RESOLUTIONS].map((value) => `<button type="button" data-agent-action="set-resolution" data-resolution="${value}">${value}</button>`).join("")}
        </div></div>
        <div class="agent-ratio-group"><span>比例</span><div class="agent-ratio-options">
          ${[...GENERATION_RATIOS].filter((value) => value !== "自定义").map((value) => {
            const [width, height] = value === "自动" ? [1, 1] : value.split(":").map(Number);
            const scale = 12 / Math.max(width, height);
            return `<button type="button" data-agent-action="set-ratio" data-ratio="${value}"><span class="agent-ratio-mark" style="width:${Math.max(5, Math.round(width * scale))}px;height:${Math.max(5, Math.round(height * scale))}px"></span>${value}</button>`;
          }).join("")}
        </div></div>
      </section>
      <section class="agent-model-popover" aria-label="模型偏好" hidden>
        <header><strong>模型偏好</strong><label><span>自动重试</span><input class="agent-auto-model" type="checkbox" role="switch"><i></i></label></header>
        <div class="agent-model-group"><span>文本</span><div><select class="agent-text-platform" aria-label="Agent 文本平台"></select><select class="agent-text-model" aria-label="Agent 文本模型"></select></div></div>
        <div class="agent-model-group"><span>图片</span><div><select class="agent-image-platform" aria-label="Agent 图片平台"></select><select class="agent-image-model" aria-label="Agent 图片模型"></select></div></div>
      </section>`;
    document.getElementById("app-shell")?.appendChild(root);
    this.root = root;
    this.messagesEl = root.querySelector(".agent-messages");
    this.attachmentsEl = root.querySelector(".agent-attachments");
    this.input = root.querySelector(".agent-input");
    this.sendButton = root.querySelector(".agent-send");
    this.sessionMenu = root.querySelector(".agent-session-menu");
    this.ratioPopover = root.querySelector(".agent-ratio-popover");
    this.autoRatioInput = root.querySelector(".agent-auto-ratio");
    this.modelPopover = root.querySelector(".agent-model-popover");
    this.autoModelInput = root.querySelector(".agent-auto-model");
    this.textPlatformSelect = root.querySelector(".agent-text-platform");
    this.textModelSelect = root.querySelector(".agent-text-model");
    this.imagePlatformSelect = root.querySelector(".agent-image-platform");
    this.imageModelSelect = root.querySelector(".agent-image-model");
    this.fileInput = root.querySelector(".agent-file-input");
    this.composeNotice = root.querySelector(".agent-compose-notice");
    this.skillButton = root.querySelector(".agent-skill-button");
    this.skillChip = root.querySelector(".agent-skill-chip");
    this.skillPopover = root.querySelector(".agent-skill-popover");
    this.skillSearch = root.querySelector(".agent-skill-search");
    this.skillList = root.querySelector(".agent-skill-list");
    this.skillStatus = root.querySelector(".agent-skill-status");
    this.renderSkills();
  }

  bind() {
    this.skillSearch.addEventListener("input", () => this.renderSkills());
    this.skillSearch.addEventListener("keydown", (event) => {
      if (event.key === "Enter") event.preventDefault();
      if (event.key === "ArrowDown") {
        event.preventDefault();
        this.skillList.querySelector("button")?.focus();
      }
    });
    this.skillList.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const buttons = [...this.skillList.querySelectorAll("button")];
      const index = buttons.indexOf(event.target.closest("button"));
      if (index < 0) return;
      event.preventDefault();
      buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    });
    this.root.addEventListener("keydown", (event) => {
      const modelSelect = event.target.closest(".agent-model-select[open]");
      if (event.key === "Escape" && modelSelect) {
        event.preventDefault();
        event.stopPropagation();
        modelSelect.open = false;
        modelSelect.querySelector("summary").focus();
        return;
      }
      if (event.key !== "Escape" || !this.skillsMenuOpen) return;
      event.preventDefault();
      event.stopPropagation();
      this.closeSkillsMenu(true);
    });
    this.root.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      this.modelPopover.querySelectorAll(".agent-model-select[open]").forEach((menu) => {
        if (!menu.contains(event.target)) menu.open = false;
      });
      if (this.skillsMenuOpen && !event.target.closest(".agent-skill-popover, .agent-skill-button")) {
        this.closeSkillsMenu();
      }
      if (
        this.sessionMenuOpen &&
        !event.target.closest(
          ".agent-session-menu, .agent-conversation-trigger",
        )
      )
        this.closeSessionMenu();
      if (this.ratioMenuOpen && !event.target.closest(".agent-ratio-popover, .agent-ratio-button")) {
        this.ratioMenuOpen = false;
        this.renderMenus();
      }
      if (this.modelMenuOpen && !event.target.closest(".agent-model-popover, .agent-preferences-button")) {
        this.modelMenuOpen = false;
        this.renderMenus();
      }
    });
    // 点击输入框以外的任何位置时让输入框失焦
    document.addEventListener("pointerdown", (event) => {
      if (this.input === document.activeElement && event.target !== this.input) {
        this.input.blur();
      }
    }, true);
    this.root.addEventListener("click", (event) => this.handleClick(event));
    this.root.addEventListener("pointerenter", (event) => {
      const chip = event.target.closest(
        ".agent-message-attachments button, .agent-attachments > span",
      );
      const preview = chip?.querySelector(".agent-chip-preview");
      if (preview) this.placeChipPreview(chip, preview);
    }, true);
    this.root
      .querySelector(".agent-compose")
      .addEventListener("submit", (event) => {
        event.preventDefault();
        if (this.isBusy()) this.stop();
        else if (!this.hasPendingPlan()) void this.send();
      });
    this.input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey) return;
      event.preventDefault();
      if (!this.isBusy() && !this.hasPendingPlan()) void this.send();
    });
    this.input.addEventListener("paste", (event) => {
      const files = [...(event.clipboardData?.files || [])].filter((file) =>
        file.type.startsWith("image/"),
      );
      if (files.length) {
        event.preventDefault();
        void this.addLocalImages(files);
      }
    });
    const compose = this.root.querySelector(".agent-compose-box");
    compose.addEventListener("dragover", (event) => {
      if ([...(event.dataTransfer?.types || [])].includes("Files")) {
        event.preventDefault();
        compose.classList.add("is-dragover");
      }
    });
    compose.addEventListener("dragleave", () =>
      compose.classList.remove("is-dragover"),
    );
    compose.addEventListener("drop", (event) => {
      compose.classList.remove("is-dragover");
      const files = [...(event.dataTransfer?.files || [])].filter((file) =>
        file.type.startsWith("image/"),
      );
      if (files.length) {
        event.preventDefault();
        void this.addLocalImages(files);
      }
    });
    this.fileInput.addEventListener("change", () => {
      const files = [...this.fileInput.files];
      this.fileInput.value = "";
      void this.addLocalImages(files);
    });
    this.autoRatioInput.addEventListener("change", () => {
      this.settings.ratioAuto = this.autoRatioInput.checked;
      this.renderMenus();
      void this.saveSettings();
    });
    this.autoModelInput.addEventListener("change", () => {
      this.settings.autoModel = this.autoModelInput.checked;
      void this.saveSettings();
    });
    for (const [kind, platformSelect, modelSelect] of [
      ["text", this.textPlatformSelect, this.textModelSelect],
      ["image", this.imagePlatformSelect, this.imageModelSelect],
    ]) {
      for (const select of [platformSelect, modelSelect]) {
        const dropdown = document.createElement("details");
        dropdown.className = "agent-model-select";
        dropdown.innerHTML = '<summary><span></span><i></i></summary><div class="generation-param-menu generation-param-menu-model agent-model-options"></div>';
        dropdown.querySelector("summary").setAttribute("aria-label", select.getAttribute("aria-label"));
        select.before(dropdown);
        select.hidden = true;
        dropdown.appendChild(select);
        dropdown.querySelector(".agent-model-options").addEventListener("click", (event) => {
          const option = event.target.closest("button[data-value]");
          if (!option || option.disabled) return;
          event.preventDefault();
          event.stopPropagation();
          dropdown.open = false;
          select.value = option.dataset.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          dropdown.querySelector("summary").focus();
        });
      }
      platformSelect.addEventListener("change", () => {
        this.settings[`${kind}PlatformId`] = platformSelect.value;
        this.settings[`${kind}Model`] =
          this.modelsForPlatform(platformSelect.value, kind)[0] || "";
        this.renderModels();
        void this.saveSettings();
      });
      modelSelect.addEventListener("change", () => {
        this.settings[`${kind}Model`] = modelSelect.value;
        this.renderModels();
        void this.saveSettings();
      });
    }
    this.root.addEventListener("dragstart", (event) => {
      const button = event.target.closest(".agent-results > button");
      if (!button) return;
      const imageId = button.dataset.imageId;
      const messageId = button.closest("[data-message-id]")?.dataset.messageId;
      const image = this.session()?.messages
        ?.find((item) => item.id === messageId)
        ?.images?.find((item) => String(item.id) === String(imageId));
      if (!image?.url || !event.dataTransfer) return;
      event.stopPropagation();
      this.draggingImage = image;
      event.dataTransfer.effectAllowed = "copy";
      event.dataTransfer.setData("text/uri-list", image.url);
      event.dataTransfer.setData("text/plain", image.url);
    });
    this.root.addEventListener("dragend", () => {
      this.draggingImage = null;
    });
    this.root
      .querySelector(".agent-resize-handle")
      .addEventListener("pointerdown", (event) => this.startResize(event));
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (this.root.hidden || this.root.contains(event.target)) return;
        this.closeSessionMenu();
        this.ratioMenuOpen = this.modelMenuOpen = false;
        this.closeSkillsMenu();
        this.renderMenus();
      },
      true,
    );
    document
      .querySelector('[data-action="toggle-agent"]')
      ?.addEventListener("click", () => this.toggle());
  }

  async loadSkills() {
    const loadId = this.skillsLoadId = (this.skillsLoadId || 0) + 1;
    this.skillsLoading = true;
    this.renderSkills();
    try {
      const response = await fetch("/api/agent/skills");
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!Array.isArray(payload.skills) || payload.skills.some((skill) =>
        !skill || typeof skill.id !== "string" || !skill.id
        || typeof skill.name !== "string" || typeof skill.description !== "string")) {
        throw new Error("技能目录不可读");
      }
      if (loadId !== this.skillsLoadId) return;
      this.skills = payload.skills;
      this.skillsWarnings = Array.isArray(payload.warnings) ? payload.warnings : [];
      this.skillsError = "";
    } catch (error) {
      if (loadId !== this.skillsLoadId) return;
      this.skillsError = `技能列表加载失败：${skillNoticeText(error?.message || "请求失败")}`;
    } finally {
      if (loadId === this.skillsLoadId) {
        this.skillsLoading = false;
        this.renderSkills();
      }
    }
  }

  renderSkills() {
    const skills = this.skills || [];
    const selected = skills.find((skill) => skill.id === this.selectedSkillId);
    this.skillChip.hidden = !this.selectedSkillId;
    const chipName = selected?.name || (this.selectedSkillId ? `${this.selectedSkillId}（不可用）` : "");
    const chipLabel = this.skillChip.querySelector(".agent-skill-chip-name");
    chipLabel.textContent = chipName;
    chipLabel.setAttribute("title", chipName);
    const query = this.skillSearch.value.trim().toLocaleLowerCase();
    const matches = skills.filter((skill) => `${skill.name}\n${skill.description}`.toLocaleLowerCase().includes(query));
    this.skillList.replaceChildren(...matches.map((skill) => {
      const button = document.createElement("button");
      button.className = "agent-skill-option";
      button.setAttribute("type", "button");
      button.setAttribute("data-agent-action", "select-skill");
      button.setAttribute("data-skill-id", skill.id);
      button.setAttribute("aria-pressed", String(skill.id === this.selectedSkillId));
      button.innerHTML = `<span class="agent-skill-icon">${SKILL_BOOK_ICON}</span><span class="agent-skill-copy"><span class="agent-skill-name"></span><span class="agent-skill-summary"></span></span><span class="agent-skill-dot" aria-hidden="true"></span>`;
      button.querySelector(".agent-skill-name").textContent = skill.name;
      button.querySelector(".agent-skill-name").setAttribute("title", skill.name);
      button.querySelector(".agent-skill-summary").textContent = skill.description;
      button.querySelector(".agent-skill-summary").setAttribute("title", skill.description);
      return button;
    }));
    const description = this.selectedSkillId && !selected
      ? "所选技能不可用；保留选择，请选择其他技能或移除。" : "";
    const empty = !skills.length ? "暂无可用技能，仍可普通对话。" : !matches.length ? "无匹配技能。" : "";
    const warnings = (this.skillsWarnings || []).slice(0, 5).map((warning) =>
      `技能目录警告：${skillNoticeText(warning?.entryName || warning?.skillId || "目录")} · ${skillNoticeText(warning?.code || "unknown")} · ${skillNoticeText(warning?.message || "条目不可用")}`);
    if ((this.skillsWarnings || []).length > 5) warnings.push("其余技能目录警告已省略。");
    this.skillStatus.textContent = [description, this.skillsLoading ? "正在刷新技能列表…" : empty, this.skillsError, ...warnings].filter(Boolean).join("\n");
    this.skillStatus.hidden = !this.skillStatus.textContent;
    this.renderComposeNotice();
  }

  renderComposeNotice() {
    if (!this.composeNotice) return;
    const messages = [...(this.session()?.messages || [])].reverse();
    const active = messages.find((message) => message.role === "assistant"
      && ["thinking", "responding", "executing", "stopping", "sync_pending", "synced"].includes(message.status))
      || messages.find((message) => message.role === "assistant"
        && ["waiting_user", "pending", "planned"].includes(message.status));
    const loaded = active?.activity?.find((event) => event.type === "skill_loaded");
    // 只引用原请求或冻结事件；菜单选择和 contextMeta 都不是本任务技能证据。
    const skillId = active?.agentRequest?.skillId ?? loaded?.skillId;
    const locked = skillId ? `本任务技能已锁定：${skillNoticeText(skillId)}；切换技能仅影响新任务`
      : skillId === "" ? "本任务未用技能；切换技能仅影响新任务" : "";
    this.composeNotice.textContent = this.uploadNotice || "";
    if (locked) {
      const hint = document.createElement("span");
      hint.className = "agent-task-skill-notice";
      hint.textContent = `${this.uploadNotice ? " · " : ""}${locked}`;
      this.composeNotice.appendChild(hint);
    }
    this.composeNotice.hidden = !this.composeNotice.textContent;
  }

  closeSkillsMenu(restoreFocus = false) {
    this.skillsMenuOpen = false;
    this.renderMenus();
    if (restoreFocus) this.skillButton.focus();
  }

  open() {
    this.root.hidden = false;
    void this.loadSkills();
    document.body.classList.add("agent-panel-open");
    document
      .querySelector('[data-action="toggle-agent"]')
      ?.classList.add("is-active");
    document
      .querySelector('[data-action="toggle-agent"]')
      ?.classList.remove("has-agent-result");
    this.syncCanvasLayout();
    this.render();
    this.input.focus();
  }

  close() {
    this.root.hidden = true;
    this.closeSessionMenu();
    this.ratioMenuOpen = this.modelMenuOpen = false;
    this.closeSkillsMenu();
    document.body.classList.remove("agent-panel-open");
    document
      .querySelector('[data-action="toggle-agent"]')
      ?.classList.remove("is-active");
    this.syncCanvasLayout();
  }

  toggle() {
    if (this.root.hidden) this.open();
    else this.close();
  }

  syncCanvasLayout() {
    this.state.resizeCanvas?.();
  }

  startResize(event) {
    if (window.innerWidth <= 720) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const move = (moveEvent) => {
      this.panelWidth = Math.max(
        360,
        Math.min(720, window.innerWidth - moveEvent.clientX - 8),
      );
      this.root.style.width = `${this.panelWidth}px`;
      if (this.session()?.messages.some((message) => message.generatingImages?.length))
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
      localStorage.setItem(
        STORAGE_KEYS.agentPanelWidth,
        String(this.panelWidth),
      );
      this.syncCanvasLayout();
    };
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  loadProject(sessions = [], activeId = "") {
    this.state.agentSessions = Array.isArray(sessions) ? clone(sessions) : [];
    if (!this.state.agentSessions.length)
      this.state.agentSessions.push(this.newSession());
    this.state.activeAgentSessionId = this.state.agentSessions.some(
      (item) => item.id === activeId,
    )
      ? activeId
      : this.state.agentSessions[0].id;
    this.draftAttachments = [];
    this.discardDraftSession();
    this.render();
  }

  resumeTasks() {
    let changed = false;
    for (const session of this.state.agentSessions || []) {
      for (const message of session.messages || []) {
        if (message.syncStopped) continue;
        if (message.generatingImages && (message.status !== "executing" || message.executingOperation)) {
          // 只清理仍在 generating 的占位；failed / 已完成的记录保留（画廊要用）。
          const kept = message.generatingImages.filter((item) => item?.status !== "generating");
          if (kept.length) message.generatingImages = kept;
          else delete message.generatingImages;
          changed = true;
        }
        if (message.pendingSync?.length && this.hasCompletePendingSync(message) && message.status !== "stopped") {
          if (!this.resumingMessages.has(message.id)) void this.retryOperationSync(session, message);
          continue;
        }
        if (message.agentRequest?.protocolVersion === 3 && message.executingOperation) {
          message.status = "error";
          const reason = message.operationError
            ? `\n\n${message.operationError}`
            : "\n\n画布操作已获服务端授权，但执行结果未回传。可能是页面刷新或网络中断；请先检查画布，确认未执行后再重试。";
          if (!message.content.includes(reason.trim())) message.content += reason;
          changed = true;
          continue;
        }
        if (["thinking", "responding", "stopping"].includes(message.status)) {
          if (message.agentJobId && message.agentRequest) {
            if (!this.resumingMessages.has(message.id))
              void this.resumeAgentChatTask(session, message);
          } else {
            message.status = "error";
            message.content += `${message.content ? "\n\n" : ""}上次对话无法恢复，请重新发送。`;
            changed = true;
          }
          continue;
        }
        if (message.status === "waiting_user") {
          if (!message.question || !message.agentRequest) {
            message.status = "error";
            message.content += `${message.content ? "\n\n" : ""}上次追问无法恢复，请重新发送。`;
            changed = true;
          }
          continue;
        }
        if (message.status === "cancelled") continue;
        if (
          message.status !== "executing" ||
          this.resumingMessages.has(message.id)
        )
          continue;
        const runs = (message.operations || []).filter((operation) =>
          ["run_image_generation", "retry_generation"].includes(operation.tool),
        );
        const ids = runs
          .map((operation) => {
            const value = operation.args?.nodeId;
            return typeof value === "string" && value.startsWith("$")
              ? Number(message.refs?.[value.slice(1)])
              : Number(value);
          })
          .filter((id) => this.state.nodeManager?.nodes.has(id));
        const jobs = (message.backgroundJobs || []).filter((item) => item?.jobId);
        if (!ids.length && !jobs.length) {
          // 保留 failed / 已完成的占位记录，只清理仍在 generating 的条目。
          const kept = (message.generatingImages || []).filter((item) => item?.status !== "generating");
          if (kept.length) message.generatingImages = kept;
          else delete message.generatingImages;
          message.status = "error";
          message.content += "\n\n上次任务已中断，请重试。";
          changed = true;
          continue;
        }
        this.resumingMessages.add(message.id);
        this.busySessions.add(session.id);
        message.executionStartedAt ||= Date.now();
        this.startExecutionClock();
        // 恢复用的轮询控制器必须可被 stop() 中断。
        // 会话若已有对话任务的控制器，则复用同一个（stop() 中断它即中断恢复轮询），
        // 否则新建并注册进 this.controllers（原先 new AbortController() 没注册，stop() abort 不到）。
        const existingController = this.controllers.get(session.id);
        const resumeController = existingController || new AbortController();
        const ownsController = !existingController;
        if (ownsController) this.controllers.set(session.id, resumeController);
        this.registerJobController(session.id, resumeController);
        Promise.all([
          ...ids.map((id) => this.waitForGeneration(id)),
          ...jobs.map((job) =>
            this.pollBackgroundGeneration(job, resumeController, {
              deadlineAt: Date.now() + this.resolveImageTimeouts().totalMs,
            }).catch(
              (error) => {
                if (error?.name === "AbortError") return [];
                throw error;
              },
            ),
          ),
        ])
          .then((results) => {
            const fromNodes = ids.flatMap((id) => {
              const node = this.state.nodeManager.nodes.get(id);
              return (node?.data?.results || [])
                .filter((item) => item?.status === "success" && item.url)
                .map((item) => ({
                  nodeId: id,
                  id: item.id,
                  url: item.url,
                  width: item.width,
                  height: item.height,
                  elapsed: item.elapsed,
                  receivedAt: item.receivedAt,
                  meta: item.meta,
                }));
            });
            const fromJobs = results
              .slice(ids.length)
              .flat()
              .filter((item) => item?.url);
            message.images = [...fromNodes, ...fromJobs];
            const errors = [
              ...ids
                .map((id) => this.state.nodeManager.nodes.get(id)?.data?.error)
                .filter(Boolean),
              ...jobs
                .filter((_, index) => !results[ids.length + index]?.length)
                .map(() => "后台图片生成已中断"),
            ];
            const success = message.images.length;
            message.completion = {
              status: errors.length ? "error" : "complete",
              success: errors.length
                ? Math.max(0, success - errors.length)
                : success,
              failed: errors.length,
              images: success,
            };
            message.status = errors.length ? "error" : "complete";
            message.executionEndedAt = Date.now();
            if (errors.length) message.content += `\n\n${errors.join("；")}`;
            // 把生成的图片加入生成日志
            if (message.images?.length && this.state.generationLogs) {
              message.images.forEach((image) => {
                if (image.logId) return;
                const logId = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
                image.logId = logId;
                const logEntry = {
                  id: logId,
                  createdAt: image.receivedAt || Date.now(),
                  status: 'success',
                  images: [{
                    id: image.id,
                    url: image.url,
                    width: image.width,
                    height: image.height,
                    elapsed: image.elapsed || 0,
                  }],
                  ...(image.meta || {}),
                };
                this.state.generationLogs.unshift(logEntry);
              });
            }
          })
          .catch((error) => {
            message.status = "error";
            message.content += `\n\n${error?.message || "上次任务已中断，请重试。"}`;
          })
          .finally(() => {
            // 只清理仍在 generating 的占位；failed / 已完成的记录保留（画廊要用）。
            const kept = (message.generatingImages || []).filter((item) => item?.status !== "generating");
            if (kept.length) message.generatingImages = kept;
            else delete message.generatingImages;
            if (ownsController && this.controllers.get(session.id) === resumeController)
              this.controllers.delete(session.id);
            this.unregisterJobController(session.id, resumeController);
            this.resumingMessages.delete(message.id);
            this.busySessions.delete(session.id);
            this.stopExecutionClock();
            session.updatedAt = Date.now();
            this.persist();
            this.render();
            // 保存项目以持久化生成日志
            void this.state.saveProject?.(true);
          });
      }
    }
    if (changed) this.persist();
    this.render();
  }

  // [L13] 取消后端任务是 **best-effort**：本地无论如何都要停下来，不能因为取消失败
  // 就把用户卡在「生成中」。所以这里刻意**不弹 toast** —— 用户在「停止」流程里看到
  // 「取消失败」会以为没停下来，反而更慌。
  // 但完全静默（原来的 `.catch(() => {})`）会掩盖一个真实后果：**后端任务仍在运行、
  // 继续消耗 API 额度、稍后还会把结果推回来**。留一条 warn，让这个后果可观测。
  // 404 是预期内的（任务已自然结束或已被清理），不算失败，不报警。
  cancelJobRequest(url, label) {
    return this.httpFetch(url, { method: "DELETE" })
      .then((response) => {
        if (!response.ok && response.status !== 404) {
          console.warn(`[agent] ${label}取消失败（HTTP ${response.status}），后端任务可能仍在运行并继续消耗额度`);
        }
      })
      .catch((error) => {
        console.warn(`[agent] ${label}取消请求失败，后端任务可能仍在运行并继续消耗额度：`, error);
      });
  }

  async resumeAgentChatTask(session, message) {
    if (this.resumingMessages.has(message.id) || message.pendingSync?.length || message.syncStopped) return;
    this.resumingMessages.add(message.id);
    if (message.status === "synced") message.status = "thinking";
    this.setBusy(session.id, true);
    const controller = new AbortController();
    this.controllers.set(session.id, controller);
    try {
      if (message.status === "stopping") {
        await this.cancelJobRequest(
          `/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}`,
          "对话任务",
        );
        throw new DOMException("已停止", "AbortError");
      }
      if (message.agentRequest?.protocolVersion === 3) {
        await this.runAgentLoop(session, message, message.agentRequest, controller, false);
      } else {
        const payload = await this.pollAgentJob(message, controller, false);
        await this.applyAgentPayload(session, message, payload, controller.signal);
      }
    } catch (error) {
      const stopped = error?.name === "AbortError";
      delete message.currentOperation;
      delete message.agentRequest;
      message.status = stopped ? "stopped" : "error";
      const detail = stopped
        ? "用户已停止当前任务。"
        : error?.message || "Agent 任务恢复失败";
      if (!message.content.includes(detail))
        message.content += `${message.content ? "\n\n" : ""}${detail}`;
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

  // 等待节点生成结束。唯一可靠的结束信号是节点状态变为非 generating——但后端重启或
  // 任务丢失时该状态永远不会回写，所以必须叠加超时兜底，否则 Promise 永不 settle、
  // Agent 会话永久 busy，用户只能刷新页面。可选 signal 用于中断（与 pollAgentJob 同一模式）。
  // 计时按「停滞」而非「总时长」：批次切换或新增成功结果都算活跃并重置，避免长耗时
  // 多图任务被误判超时；只有彻底没有进展（后端已丢任务）才会触发。
  waitForGeneration(id, { timeout = GENERATION_WAIT_TIMEOUT, interval = GENERATION_WAIT_INTERVAL, signal } = {}) {
    return new Promise((resolve, reject) => {
      let lastProgressAt = Date.now();
      let progressKey = null;
      let timer = null;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(new DOMException("已停止", "AbortError"));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      const check = () => {
        const node = this.state.nodeManager?.nodes.get(id);
        if (!node || node.data?.status !== "generating") {
          cleanup();
          resolve();
          return;
        }
        const data = node.data || {};
        const results = Array.isArray(data.results) ? data.results : [];
        const nextKey = `${data.generationBatchId || ""}:${results.filter((item) => item?.status === "success").length}`;
        if (nextKey !== progressKey) {
          progressKey = nextKey;
          lastProgressAt = Date.now();
        }
        if (Date.now() - lastProgressAt >= timeout) {
          cleanup();
          reject(new Error("生成超时，请稍后重试。"));
          return;
        }
        timer = setTimeout(check, interval);
      };
      check();
    });
  }

  newSession() {
    const now = Date.now();
    return {
      id: uid("agent-session"),
      title: "未命名对话",
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
  }

  session() {
    if (this.draftNewSession) return this.draftSession;
    return (
      this.state.agentSessions?.find(
        (item) => item.id === this.state.activeAgentSessionId,
      ) || null
    );
  }

  placeChipPreview(chip, preview) {
    preview.style.left = "0px";
    preview.style.right = "auto";
    preview.style.top = "auto";
    preview.style.bottom = "calc(100% + 8px)";
    const panel = this.root.getBoundingClientRect();
    const box = preview.getBoundingClientRect();
    const pad = 8;
    let left = 0;
    if (box.right > panel.right - pad) left -= box.right - (panel.right - pad);
    if (box.left + left < panel.left + pad)
      left += panel.left + pad - (box.left + left);
    preview.style.left = `${left}px`;
    const next = preview.getBoundingClientRect();
    if (next.top < panel.top + pad) {
      preview.style.bottom = "auto";
      preview.style.top = "calc(100% + 8px)";
    }
  }

  closeSessionMenu() {
    if (!this.sessionMenuOpen) return;
    this.sessionMenuOpen = false;
    this.editingSessionId = "";
    this.deleteSessionId = "";
    this.renderMenus();
    this.renderSessions();
  }

  discardDraftSession() {
    this.draftNewSession = false;
    this.draftSession = null;
  }

  commitDraftSession() {
    if (!this.draftNewSession || !this.draftSession) return this.session();
    const session = this.draftSession;
    this.state.agentSessions.push(session);
    this.state.activeAgentSessionId = session.id;
    this.discardDraftSession();
    return session;
  }

  createSession() {
    this.closeSessionMenu();
    if (this.draftNewSession || !this.session()?.messages?.length) {
      this.draftAttachments = [];
      this.render();
      this.input.focus();
      return;
    }
    this.draftNewSession = true;
    this.draftSession = this.newSession();
    this.draftAttachments = [];
    this.render();
    this.input.focus();
  }

  switchSession(id) {
    if (!this.state.agentSessions.some((item) => item.id === id)) return;
    this.discardDraftSession();
    this.state.activeAgentSessionId = id;
    this.draftAttachments = [];
    this.closeSessionMenu();
    this.persist();
    this.render();
  }

  deleteSession(id) {
    if (this.busySessions.has(id)) {
      this.switchSession(id);
      this.notice("请先停止当前任务，再删除会话");
      return;
    }
    if (this.state.agentSessions.length <= 1) {
      const only = this.state.agentSessions[0];
      only.messages = [];
      only.title = "未命名对话";
      only.updatedAt = Date.now();
    } else {
      this.state.agentSessions = this.state.agentSessions.filter(
        (item) => item.id !== id,
      );
      if (this.state.activeAgentSessionId === id)
        this.state.activeAgentSessionId = this.state.agentSessions[0].id;
    }
    this.deleteSessionId = "";
    this.persist();
    this.render();
  }

  updateApiSettings(settings = {}) {
    this.apiSettings = clone(settings);
    this.persistedPlatformIds = new Set(settings.platforms.map((platform) => platform.id));
    this.reconcileModels();
    this.renderModels();
    // 如果之前加载设置时平台列表还没有，现在有了，重新校验一次
    if (settings.platforms?.length && !this.settings.textPlatformId && !this.settings.imagePlatformId) {
      void this.loadSettings();
    }
  }

  modelOptions(kind) {
    const key = kind === "text" ? "textModels" : "imageModels";
    return (this.apiSettings.platforms || [])
      .filter((platform) => this.persistedPlatformIds.has(platform.id))
      .flatMap((platform) =>
        (platform[key] || []).map((model) => ({
          platformId: platform.id,
          platform: platform.name,
          model,
        })),
      );
  }

  platformName(platformId) {
    return this.apiSettings.platforms?.find((platform) => platform.id === platformId)?.name || platformId || "未知平台";
  }

  // 图片卡片上的「平台 / 模型」文案：
  // placeholder.model 有两种形态 —— 对象 { platformId, model }（初始候选、切换候选后、失败态）
  // 与字符串（历史持久化记录）。这里统一兼容，避免出现 undefined / [object Object]。
  imageModelText(model, platformId) {
    const object = model && typeof model === "object" ? model : null;
    const raw = object ? object.model : model;
    const name = typeof raw === "string" ? raw.trim() : "";
    const platform = platformId || (object ? object.platformId : "") || "";
    const platformLabel = platform ? this.platformName(platform) : "";
    if (platformLabel && name) return `${platformLabel} / ${name}`;
    return name || platformLabel || "";
  }

  orderedModels(kind) {
    const preferred = {
      platformId: this.settings[`${kind}PlatformId`],
      model: this.settings[`${kind}Model`],
    };
    const options = this.modelOptions(kind);
    return [
      preferred,
      ...(this.settings.autoModel === false ? [] : options),
    ].filter(
      (item, index, list) =>
        item.platformId &&
        item.model &&
        list.findIndex(
          (other) =>
            other.platformId === item.platformId && other.model === item.model,
        ) === index,
    );
  }

  // 生图超时参数：实例级可覆盖，默认取模块常量。
  // 覆盖值在**每次调用时**读取（不在模块加载时固化），
  // 这样测试注入 {fetchMs:50, stallMs:200, totalMs:1000, maxPlatforms:3, enabled:true}
  // 之后，毫秒级就能跑完三层超时用例。
  resolveImageTimeouts() {
    const override = this.imageTimeouts || {};
    const pick = (key, fallback) => {
      const value = Number(override[key]);
      return Number.isFinite(value) && value > 0 ? value : fallback;
    };
    return {
      fetchMs: pick("fetchMs", IMAGE_TIMEOUT_PARAMS.fetchMs),
      stallMs: pick("stallMs", IMAGE_TIMEOUT_PARAMS.stallMs),
      totalMs: pick("totalMs", IMAGE_TIMEOUT_PARAMS.totalMs),
      maxPlatforms: Math.floor(pick("maxPlatforms", IMAGE_TIMEOUT_PARAMS.maxPlatforms)),
      enabled: override.enabled === undefined
        ? IMAGE_TIMEOUT_PARAMS.enabled
        : override.enabled !== false,
    };
  }

  // HTTP 出口：默认走 globalThis.fetch，测试可注入假实现（this.fetchImpl），
  // 既能按调用序列返回不同结果，也避免污染全局 fetch。
  // 覆盖范围：**目前只接管生图两条出口** —— pollBackgroundGeneration 的轮询 fetch 与
  // cancelJobRequest 的 DELETE。Agent 对话任务链路（pollAgentJob / authorizeAgentOperation /
  // reportAgentOperation / answerAgentQuestion）仍用裸 fetch：符合本次规格、生产无影响，
  // 但若将来要给对话任务加超时或写测试，同样需要先补这里的注入点。
  httpFetch(url, init = {}) {
    const impl = this.fetchImpl || globalThis.fetch;
    return impl(url, init);
  }

  // 生图候选平台列表：首选（可插队）→ 其余按平台去重，最多 maxPlatforms 个平台。
  // 同一平台的多个模型只算一个平台（保留该平台的首选模型）。
  // autoModel 关闭时 orderedModels 只返回首选，因此候选自然只有一个 —— 不切换平台。
  imageCandidates(modelOverride = null) {
    const { maxPlatforms } = this.resolveImageTimeouts();
    const models = [modelOverride, ...(this.orderedModels("image") || [])].filter(Boolean);
    return planImageCandidates(models, maxPlatforms);
  }

  reconcileModels() {
    for (const kind of ["text", "image"]) {
      const options = this.modelOptions(kind);
      const platformKey = `${kind}PlatformId`;
      const modelKey = `${kind}Model`;
      if (
        !options.some(
          (item) =>
            item.platformId === this.settings[platformKey] &&
            item.model === this.settings[modelKey],
        )
      ) {
        const preferred =
          options.find(
            (item) => item.platformId === this.apiSettings.activePlatformId,
          ) || options[0];
        this.settings[platformKey] = preferred?.platformId || "";
        this.settings[modelKey] = preferred?.model || "";
      }
    }
  }

  platformOptions(kind) {
    const key = kind === "text" ? "textModels" : "imageModels";
    return (this.apiSettings.platforms || []).filter(
      (platform) => this.persistedPlatformIds.has(platform.id) && platform[key]?.length,
    );
  }

  modelsForPlatform(platformId, kind) {
    const platform = this.apiSettings.platforms?.find(
      (platform) => platform.id === platformId && this.persistedPlatformIds.has(platform.id),
    );
    return platform?.[kind === "text" ? "textModels" : "imageModels"] || [];
  }

  fillSelect(select, options, selected, empty) {
    select.replaceChildren(
      ...options.map(({ value, label }) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        option.selected = value === selected;
        return option;
      }),
    );
    if (!select.options.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = empty;
      select.appendChild(option);
    }
    select.title = select.selectedOptions[0]?.textContent || "";
    const dropdown = select.closest(".agent-model-select");
    dropdown.querySelector("summary span").textContent = select.title;
    dropdown.querySelector("summary").title = select.title;
    dropdown.querySelector(".agent-model-options").replaceChildren(
      ...Array.from(select.options, (option) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `generation-param-option${option.selected ? " is-selected" : ""}`;
        button.dataset.value = option.value;
        button.disabled = !option.value;
        button.title = option.textContent;
        button.setAttribute("aria-pressed", String(option.selected));
        button.innerHTML = `<span class="generation-option-label"></span><span class="generation-option-dot${option.selected ? " is-visible" : ""}"></span>`;
        button.firstElementChild.textContent = option.textContent;
        return button;
      }),
    );
  }

  renderModels() {
    for (const [kind, platformSelect, modelSelect] of [
      ["text", this.textPlatformSelect, this.textModelSelect],
      ["image", this.imagePlatformSelect, this.imageModelSelect],
    ]) {
      const platforms = this.platformOptions(kind);
      this.fillSelect(
        platformSelect,
        platforms.map((item) => ({ value: item.id, label: item.name })),
        this.settings[`${kind}PlatformId`],
        "无可用平台",
      );
      const platformId = platforms.some(
        (item) => item.id === this.settings[`${kind}PlatformId`],
      )
        ? this.settings[`${kind}PlatformId`]
        : platforms[0]?.id || "";
      this.settings[`${kind}PlatformId`] = platformId;
      const models = this.modelsForPlatform(platformId, kind);
      if (!models.includes(this.settings[`${kind}Model`]))
        this.settings[`${kind}Model`] = models[0] || "";
      this.fillSelect(
        modelSelect,
        models.map((model) => ({ value: model, label: this.apiSettings.platforms.find((item) => item.id === platformId)?.modelNames?.[model] || model })),
        this.settings[`${kind}Model`],
        "无可用模型",
      );
    }
    this.autoModelInput.checked = this.settings.autoModel !== false;
    this.renderMenus();
  }

  renderMenus() {
    this.skillPopover.hidden = !this.skillsMenuOpen;
    this.skillButton.setAttribute("aria-expanded", String(this.skillsMenuOpen));
    this.autoRatioInput.checked = this.settings.ratioAuto !== false;
    this.ratioPopover.hidden = !this.ratioMenuOpen;
    this.root.querySelector(".agent-ratio-label").textContent = this.settings.ratioAuto
      ? "自动"
      : `${this.settings.resolution} · ${this.settings.ratio}`;
    for (const button of this.ratioPopover.querySelectorAll("[data-ratio], [data-resolution]")) {
      const selected = !this.settings.ratioAuto && (button.dataset.ratio
        ? button.dataset.ratio === this.settings.ratio
        : button.dataset.resolution === this.settings.resolution);
      button.disabled = this.settings.ratioAuto;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    this.modelPopover.hidden = !this.modelMenuOpen;
    if (!this.modelMenuOpen) {
      this.modelPopover.querySelectorAll(".agent-model-select[open]").forEach((menu) => { menu.open = false; });
    }
    this.sessionMenu.hidden = !this.sessionMenuOpen;
    this.root.querySelector(".agent-ratio-button").setAttribute("aria-expanded", String(this.ratioMenuOpen));
    this.root
      .querySelector(".agent-preferences-button")
      .setAttribute("aria-expanded", String(this.modelMenuOpen));
    this.root
      .querySelector(".agent-conversation-trigger")
      .setAttribute("aria-expanded", String(this.sessionMenuOpen));
  }

  async loadSettings() {
    try {
      const response = await fetch("/api/settings/agent");
      if (response.ok)
        this.settings = { ...this.settings, ...(await response.json()), mode: "auto" };
    } catch (err) {
      console.error("Agent 设置加载失败:", err);
    }
    if (this.apiSettings.platforms?.length) {
      this.reconcileModels();
      this.renderModels();
    } else {
      this.autoModelInput.checked = this.settings.autoModel !== false;
      this.renderMenus();
    }
  }

  async saveSettings() {
    try {
      await fetch("/api/settings/agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...this.settings, mode: "auto" }),
      });
    } catch (err) {
      console.error("Agent 设置保存失败:", err);
    }
  }

  async addLocalImages(files) {
    const supported = new Set([
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "image/avif",
      "image/bmp",
    ]);
    const incoming = [...files].filter((file) => {
      const type = (file.type || "").toLowerCase();
      if (type === "image/jpg" || supported.has(type)) return true;
      return !type && /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.name || "");
    });
    const room = MAX_REFERENCE_IMAGES - this.draftAttachments.filter((item) => item.type === "image-upload").length;
    if (incoming.length > room) {
      this.uploadNotice = `最多添加 ${MAX_REFERENCE_IMAGES} 张图片，请先移除多余图片`;
      this.renderAttachments();
      this.input.focus();
      return;
    }
    this.uploadNotice = "";
    for (const file of incoming) {
      if (file.size > 50 * 1024 * 1024) {
        this.uploadNotice = `${file.name} 超过 50MB`;
        continue;
      }
      try {
        const url = await this.state.persistAsset?.(file, "input", file.name);
        if (!url) {
          this.uploadNotice = `${file.name} 上传失败`;
          continue;
        }
        this.draftAttachments.push({
          nodeId: uid("upload"),
          type: "image-upload",
          label: file.name,
          text: "",
          prompt: "",
          params: {},
          imageUrls: [url],
          name: file.name,
        });
      } catch (err) {
        console.error(`${file.name} 上传失败:`, err);
        this.uploadNotice = `${file.name} 上传失败`;
      }
    }
    this.renderAttachments();
    this.input.focus();
  }

  attachmentSummary(attachment) {
    if (attachment.type === "image-upload")
      return attachment.name || "本地图片";
    return text(
      attachment.text ||
        attachment.prompt ||
        `${attachment.label} · 无文本内容`,
      160,
    );
  }

  attachNodes(ids) {
    const snapshots = this.state.nodeManager?.serializeNodes() || [];
    const selectedIds = new Set(
      snapshots.filter((node) => ids.includes(node.id)).map((node) => node.id),
    );
    const links = (
      this.state.connectionManager?.serializeConnections() || []
    ).filter(
      (item) =>
        selectedIds.has(item.fromNodeId) && selectedIds.has(item.toNodeId),
    );
    const selected = snapshots
      .filter((node) => selectedIds.has(node.id))
      .map((node) => ({
        ...this.attachment(node),
        connections: links.filter(
          (item) => item.fromNodeId === node.id || item.toNodeId === node.id,
        ),
      }));
    if (!selected.length) return;
    selected.forEach((attachment) => {
      const index = this.draftAttachments.findIndex(
        (item) => item.nodeId === attachment.nodeId,
      );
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
      if (result?.status === "success" && result.url)
        imageUrls.push(result.url);
    });
    (data.images || []).forEach((image) => {
      if (image?.url) imageUrls.push(image.url);
    });
    const params = {};
    if (node.type === "image-generation") {
      GENERATION_KEYS.forEach((key) => {
        if (data[key] != null) params[key] = data[key];
      });
      params.platformId = data.platformId || "";
      params.model = data.model || "";
    }
    return {
      nodeId: node.id,
      type: node.type,
      label:
        node.type === "text"
          ? `文本 #${node.id}`
          : node.type === "preview"
            ? `预览 #${node.id}`
            : `图片 #${node.id}`,
      text: text(data.text),
      prompt: text(data.prompt),
      params,
      imageUrls: [...new Set(imageUrls)],
      snapshot: node,
    };
  }

  activeAttachments() {
    const messages = this.session()?.messages || [];
    return messages.flatMap((message, index) => {
      const next = messages[index + 1];
      if (message.role === "user" && next?.role === "assistant" && next.status === "error"
        && /^对话参考图最多支持 \d+ 张，当前 \d+ 张/.test(next.content || "")) return [];
      return message.attachments || [];
    });
  }

  async send() {
    const content = this.input.value.trim();
    if (!content || this.isBusy()) return;
    if (!this.settings.textPlatformId || !this.settings.textModel)
      return this.notice("请先选择可用的文本模型");
    const skillId = this.selectedSkillId || "";
    const attachments = clone(this.draftAttachments);
    const contextAttachments = [...new Map([...this.activeAttachments(), ...attachments].map((attachment) => [
      attachment.nodeId, attachment,
    ])).values()];
    const readScope = this.freezeReadScope(contextAttachments, content);
    const imageCount = contextAttachments.reduce((total, attachment) => total + (attachment.imageUrls?.length || 0), 0);
    if (imageCount > MAX_REFERENCE_IMAGES) {
      this.uploadNotice = `对话参考图最多支持 ${MAX_REFERENCE_IMAGES} 张，当前 ${imageCount} 张，请移除本轮多余图片或新建对话`;
      this.renderAttachments();
      this.input.focus();
      return;
    }
    this.uploadNotice = "";
    const session = this.commitDraftSession();
    if (!session) return;
    const userMessage = {
      id: uid("message"),
      role: "user",
      content,
      attachments,
      ...(skillId ? { skillId, skillName: this.skills?.find(skill => skill.id === skillId)?.name || skillId } : {}),
      createdAt: Date.now(),
    };
    session.messages.push(userMessage);
    if (session.title === "未命名对话" || session.title === "新会话")
      session.title = content.slice(0, 20);
    session.updatedAt = Date.now();
    this.input.value = "";
    this.draftAttachments = [];
    this.selectedSkillId = "";
    this.renderSkills();
    this.closeSkillsMenu();
    this.setBusy(session.id, true);
    this.persist();
    this.render();

    const controller = new AbortController();
    this.controllers.set(session.id, controller);
    let assistant = null;
    try {
      const history = this.buildAgentHistory(session.messages.slice(0, -1));
      const currentIds = new Set(attachments.map((attachment) => attachment.nodeId));
      contextAttachments.sort((a, b) => Number(currentIds.has(b.nodeId)) - Number(currentIds.has(a.nodeId)));
      const agentRequest = {
        protocolVersion: 3,
        skillId,
        projectId: this.state.projectId,
        sessionId: session.id,
        platformId: this.settings.textPlatformId,
        model: this.settings.textModel,
        imagePlatformId: this.settings.imagePlatformId,
        imageModel: this.settings.imageModel,
        autoModel: this.settings.autoModel !== false,
        fallbackTextModels: this.modelOptions("text").map(
          ({ platformId, model }) => ({ platformId, model }),
        ),
        message: content,
        history,
        readScope,
        canvasContext: this.agentCanvasContext(readScope),
        attachments: contextAttachments.map((attachment) =>
          Object.fromEntries(
            Object.entries(attachment).filter(([key]) => key !== "snapshot"),
          ),
        ),
      };
      assistant = {
        id: uid("message"),
        role: "assistant",
        content: "",
        operations: [],
        pendingOperations: [],
        results: [],
        images: [],
        refs: {},
        baselines: this.attachmentBaselines(contextAttachments),
        agentJobId: uid("agent-job"),
        toolRound: 0,
        agentRequest,
        createdAt: Date.now(),
        status: "thinking",
        activity: [],
      };
      session.messages.push(assistant);
      session.updatedAt = Date.now();
      await this.state.saveProject?.(true);
      this.render();
      await this.runAgentLoop(session, assistant, agentRequest, controller);
    } catch (error) {
      const stopped = error?.name === "AbortError";
      if (assistant) {
        delete assistant.currentOperation;
        delete assistant.agentRequest;
        assistant.status = stopped ? "stopped" : "error";
        assistant.content += `${assistant.content ? "\n\n" : ""}${stopped ? "用户已停止当前任务。" : error?.message || "Agent 请求失败"}`;
      } else {
        session.messages.push({
          id: uid("message"),
          role: "assistant",
          content: stopped
            ? "用户已停止当前任务。"
            : error?.message || "Agent 请求失败",
          status: stopped ? "stopped" : "error",
          createdAt: Date.now(),
        });
      }
    } finally {
      if (assistant && !["waiting_user", "pending", "sync_pending"].includes(assistant.status)) delete assistant.agentRequest;
      this.controllers.delete(session.id);
      this.setBusy(session.id, false);
      session.updatedAt = Date.now();
      this.persist();
      this.render();
    }
  }

  // 可中断 sleep：轮询退避期间的等待，abort 时立刻以 AbortError 退出，
  // 不必等满一个退避周期（pollAgentJob / pollBackgroundGeneration 共用同一实现）。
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

  async answerAgentQuestion(message, answer) {
    if (message?.status !== "waiting_user" || !message.agentRequest) return;
    const session = this.session();
    if (!session) return;
    const controller = new AbortController();
    const request = {
      ...message.agentRequest,
      message: `${message.agentRequest.message}\n\n用户回答 Agent 追问：${answer}`,
    };
    this.ensureExecutionTimeline(message);
    const questionRecord = message.executionTimeline.find((entry) => entry.id === message.activeQuestionId);
    if (questionRecord) {
      questionRecord.answer = answer;
      questionRecord.answerStatus = "submitted";
    }
    message.question = null;
    message.userAnswer = answer;
    request.canvasContext = this.agentCanvasContext(this.requestReadScope(message));
    message.agentRequest = request;
    if (request.protocolVersion !== 3) message.agentJobId = uid("agent-job");
    message.toolRound = (message.toolRound || 0) + 1;
    message.status = "thinking";
    this.controllers.set(session.id, controller);
    this.setBusy(session.id, true);
    this.persist();
    this.render();
    try {
      if (request.protocolVersion === 3) {
        const response = await fetch(`/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answer, canvasContext: this.agentCanvasContext(this.requestReadScope(message)) }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "回答未送达服务端");
        if (questionRecord) questionRecord.answerStatus = "answered";
        this.persist();
      }
      if (controller.signal.aborted) throw new DOMException("已停止", "AbortError");
      await this.runAgentLoop(session, message, request, controller, request.protocolVersion !== 3);
    } catch (error) {
      const stopped = error?.name === "AbortError";
      if (questionRecord?.answerStatus === "submitted") questionRecord.answerStatus = "unconfirmed";
      message.status = stopped ? "stopped" : "error";
      message.content += `${message.content ? "\n\n" : ""}${stopped ? "用户已停止当前任务。" : error?.message || "Agent 请求失败"}`;
    } finally {
      if (!["waiting_user", "cancelled", "sync_pending", "pending"].includes(message.status)) delete message.agentRequest;
      this.controllers.delete(session.id);
      this.setBusy(session.id, false);
      session.updatedAt = Date.now();
      this.persist();
      this.render();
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
      const response = await fetch(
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
      this.receiveContextMeta(message, payload);
      if (!response.ok) {
        if (!createJob && response.status === 404 && message.agentRequest?.protocolVersion !== 3 && message.agentRequest) {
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
      const snapshots = this.state.nodeManager.serializeNodes();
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

  async revealMessage(message, content, sessionId, signal) {
    const value = content || "已完成。";
    for (let index = 0; index < value.length; index += 12) {
      if (signal.aborted) throw new DOMException("已停止", "AbortError");
      message.content = value.slice(0, index + 12);
      // [P1-4.1] 只更新当前这条消息的文本节点，不再每次 tick 全量重建整个消息列表
      // （renderMessages 会 replaceChildren 全部 article，长对话下每 16ms 重建上百个 DOM）。
      // [§5.4] 赋值前检查内容是否真的变了，避免破坏用户的文本选区（流式输出过程中用户
      // 想选中/复制已生成的部分文本时，频繁的 textContent= 会清除选区）。
      // [审查修正] early return 简化嵌套：contentEl 不存在时才全量重建，存在时更新 textContent
      if (this.state.activeAgentSessionId !== sessionId || this.root.hidden) continue;
      const contentEl = this.messagesEl?.querySelector('[data-message-id="' + message.id + '"] .agent-message-content');
      if (!contentEl) {
        this.renderMessages();
      } else if (contentEl.textContent !== message.content) {
        contentEl.textContent = message.content;
      }
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    message.content = value;
  }

  requiresConfirmation(operation) {
    if (AGENT_CONTROL_TOOLS.has(operation?.tool)) return false;
    return ["delete_nodes", "disconnect_nodes"].includes(operation?.tool);
  }

  referenceImageUrls(values = []) {
    const attachments = this.activeAttachments();
    return values.flatMap((value) => {
      if (typeof value === "string" && /^(?:https?:|data:image\/|\/api\/)/.test(value)) return [value];
      const attachment = attachments.find((item) => String(item.nodeId) === String(value));
      return attachment?.imageUrls || [];
    });
  }

  rewriteImageOperations(operations, session) {
    const spoken = `${session?.messages?.at(-2)?.content || ""}${session?.messages?.at(-1)?.content || ""}`;
    const wantsCanvas =
      /放到画布|发到画布|发送到画布|创建节点|新建节点|(?:修改|更新|编辑|重做|重新生成|生成)(?:一下)?(?:当前|这个|该)?节点|(?:在|于)(?:当前|这个|该)?节点(?:\s*#?\d+)?(?:上|内)/.test(
        spoken,
      );
    if (wantsCanvas) return operations;
    const rewritten = [];
    const skip = new Set();
    const generatedNodeIds = new Set(
      operations
        .filter((operation) =>
          ["run_image_generation", "retry_generation"].includes(operation.tool),
        )
        .map((operation) => Number(String(operation.args?.nodeId || "").replace(/^\$/, "")))
        .filter(Number.isFinite),
    );
    operations.forEach((operation, index) => {
      if (skip.has(index)) return;
      if (
        operation.tool === "update_node" &&
        (operation.args?.patch?.prompt != null || operation.args?.patch?.text != null) &&
        generatedNodeIds.has(Number(operation.args?.nodeId))
      ) {
        skip.add(index);
        return;
      }
      if (operation.tool === "generate_images") {
        rewritten.push({
          ...operation,
          args: {
            ...operation.args,
            referenceImages: [
              ...this.referenceImageUrls(
                Array.isArray(operation.args?.referenceImages)
                  ? operation.args.referenceImages
                  : [],
              ),
              ...this.activeAttachments().flatMap((item) => item.imageUrls || []),
            ].filter(Boolean),
          },
        });
        return;
      }
      if (operation.tool === "create_node" && operation.args?.type !== "text" && operation.args?.type !== "preview") {
        const ref = String(operation.args?.ref || "").replace(/^\$/, "");
        const prompt = text(
          operation.args?.prompt || operation.args?.params?.prompt || "",
        );
        const follow = operations.findIndex(
          (item, other) =>
            other > index &&
            ["run_image_generation", "retry_generation"].includes(item.tool) &&
            String(item.args?.nodeId || "").replace(/^\$/, "") === ref,
        );
        if (follow >= 0) skip.add(follow);
        rewritten.push({
          tool: "generate_images",
          args: {
            ...(operation.args?.params || {}),
            prompt,
            referenceImages: [
              ...this.referenceImageUrls(
                Array.isArray(operation.args?.params?.referenceImages)
                  ? operation.args.params.referenceImages
                  : [],
              ),
              ...this.activeAttachments().flatMap((item) => item.imageUrls || []),
            ].filter(Boolean),
          },
        });
        operations.forEach((item, other) => {
          if (
            other > index &&
            item.tool === "connect_nodes" &&
            [item.args?.fromNodeId, item.args?.toNodeId]
              .map((value) => String(value || "").replace(/^\$/, ""))
              .includes(ref)
          )
            skip.add(other);
        });
        return;
      }
      if (["run_image_generation", "retry_generation"].includes(operation.tool)) {
        const nodeId = Number(String(operation.args?.nodeId || "").replace(/^\$/, ""));
        const node = this.state.nodeManager?.nodes.get(nodeId);
        const update = operations
          .slice(0, index)
          .findLast(
            (item) =>
              item.tool === "update_node" &&
              Number(item.args?.nodeId) === nodeId &&
              (item.args?.patch?.prompt != null || item.args?.patch?.text != null),
          );
        rewritten.push({
          tool: "generate_images",
          args: {
            prompt: text(
              update?.args?.patch?.prompt ||
                update?.args?.patch?.text ||
                node?.data?.prompt ||
                node?.data?.text ||
                "",
            ),
            referenceImages: [
              ...(node?.data?.image ? [node.data.image] : []),
              ...this.activeAttachments().flatMap((item) => item.imageUrls || []),
            ].filter(Boolean),
          },
        });
        return;
      }
      rewritten.push(operation);
    });
    return rewritten;
  }

  async authorizeAgentOperation(message, operation, approved = false) {
    if (message.agentRequest?.protocolVersion !== 3 || !message.agentJobId || READ_ONLY_AGENT_TOOLS.has(operation.tool) || AGENT_CONTROL_TOOLS.has(operation.tool)) return null;
    const response = await fetch(`/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}/operations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operationId: operation.operationId, approved, canvasContext: this.agentCanvasContext(this.requestReadScope(message)) }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok !== true) {
      const label = OPERATION_LABELS[operation.tool] || operation.tool;
      throw new Error(`${label}授权失败：${payload.detail || "服务端未通过校验"}`);
    }
    return payload;
  }

  async reportAgentOperation(message, operation, executionId, success, result) {
    const scope = this.requestReadScope(message);
    const producedIds = success && ["create_node", "duplicate_nodes", "send_images_to_canvas"].includes(operation.tool)
      ? [...new Set([].concat(result?.nodeIds || [], result?.nodeId).filter(Number.isFinite))] : [];
    // 只在回执快照携带真实产物，服务端确认前不扩展任务读取许可。
    const canvasContext = this.agentCanvasContext({ ...scope, allowedNodeIds: [...new Set([...scope.allowedNodeIds, ...producedIds])] });
    const missing = producedIds.filter((id) => !canvasContext.includedNodeIds.includes(id))
      .map((id) => this.agentNodeSummary(this.state.nodeManager.nodes.get(id))).filter(Boolean);
    if (missing.length) {
      canvasContext.nodes = [...missing, ...canvasContext.nodes].slice(0, 100);
      canvasContext.includedNodeIds = canvasContext.nodes.map((node) => node.id);
      canvasContext.omittedNodeCount = canvasContext.nodeCount - canvasContext.nodes.length;
      canvasContext.truncated = canvasContext.omittedNodeCount > 0 || canvasContext.omittedConnectionCount > 0;
    }
    const response = await fetch(`/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}/operations/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operationId: operation.operationId, executionId, success, result, canvasContext }),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || "操作结果未送达服务端，请检查画布，勿重复执行");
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

  queueOperationResult(message, operation, executionId, success, result) {
    (message.pendingSync ||= []).push({ operation: clone(operation), executionId, success, result: clone(result), phase: "save" });
    delete message.completion;
    message.status = message.syncStopped ? "stopped" : "sync_pending";
    // 图片日志也必须先落盘，再向服务端确认。
    for (const image of message.images || []) {
      if (image.logId || !this.state.generationLogs) continue;
      image.logId = uid("agent");
      this.state.generationLogs.unshift({ id: image.logId, createdAt: image.receivedAt || Date.now(), status: "success", outputs: [{ ...image }], ...(image.meta || {}) });
    }
    this.persist();
  }

  hasCompletePendingSync(message) {
    const entries = message.pendingSync || [];
    if (!entries.length || !entries.every((entry) => entry.operation?.operationId && entry.executionId && typeof entry.success === "boolean" && entry.result && ["save", "receipt"].includes(entry.phase))) return false;
    const markers = Array.isArray(message.executingOperation) ? message.executingOperation : [message.executingOperation];
    return markers.filter(Boolean).every((marker) => entries.some((entry) => entry.executionId === marker.executionId));
  }

  async syncOperationResults(message) {
    if (!this.hasCompletePendingSync(message)) return false;
    const canSync = () => !message.syncStopped && this.state.projectId === message.agentRequest?.projectId;
    if (!canSync()) return false;
    try {
      if (message.pendingSync?.some((entry) => entry.phase === "save")) {
        if (await this.state.saveProject?.(true, { preserveOnConflict: true }) !== true)
          throw new Error("项目尚未保存，结果已保留，请勿重复执行。网络恢复后可重试同步；若提示版本冲突，请先导出草稿并人工核对远端。");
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

  async retryOperationSync(session, message) {
    if (this.resumingMessages.has(message.id) || message.syncStopped || this.state.projectId !== message.agentRequest?.projectId) return;
    this.resumingMessages.add(message.id);
    this.setBusy(session.id, true);
    try {
      if (await this.syncOperationResults(message)) {
        // 同步入口不执行工具，也不启动新模型轮次；由用户明确继续。
        message.status = message.pendingOperations?.length ? "pending" : "synced";
        message.executionEndedAt = Date.now();
      }
    } finally {
      this.resumingMessages.delete(message.id);
      this.setBusy(session.id, false);
      this.persist();
      this.render();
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
        if (!this.busySessions.has(session.id) || this.state.projectId !== message.agentRequest.projectId)
          throw new DOMException("已停止", "AbortError");
        const permit = await this.authorizeAgentOperation(message, operation, approved);
        issued.push(permit);
        message.executingOperation = issued.map((item, index) => ({ operationId: batch[index].operationId, executionId: item.executionId }));
        this.persist();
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
    sessionId = this.state.activeAgentSessionId,
    approved = false,
    trailingOperations = [],
  ) {
    const session = this.state.agentSessions.find(
      (item) => item.id === sessionId,
    );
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
    this.state.beginHistoryBatch?.();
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
          if (message.agentRequest?.protocolVersion === 3 && this.state.projectId !== message.agentRequest.projectId)
            throw new Error("项目已切换，画布命令已停止");
          this.assertFresh(operation, message.baselines || {}, message.refs);
          if (operation.tool === "create_node" && ++created > MAX_CREATED_NODES)
            throw new Error(`单次最多创建 ${MAX_CREATED_NODES} 个节点`);
          issued = await this.authorizeAgentOperation(message, operation, approved);
          if (issued) {
            message.executingOperation = { operationId: operation.operationId, executionId: issued.executionId };
            this.persist();
          }
          if (!this.busySessions.has(session.id)) throw new DOMException("已停止", "AbortError");
          if (issued) {
            if (this.state.projectId !== message.agentRequest.projectId) throw new Error("项目已切换，画布命令已停止");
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
            const current = this.state.nodeManager
              .serializeNodes()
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
      
      // 触发成功音效（仅当任务正常完成且有成功操作时）
      if (!waitingUser && !stopped && message.status !== "error" && success > 0 && typeof window.playSuccessSound === 'function') {
        window.playSuccessSound();
      }
      
      // 把生成的图片加入生成日志
      if (message.images?.length && this.state.generationLogs) {
        message.images.forEach((image) => {
          if (image.logId) return;
          const logId = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
          image.logId = logId;
          const logEntry = {
            id: logId,
            createdAt: image.receivedAt || Date.now(),
            status: 'success',
            outputs: [{
              id: image.id,
              url: image.url,
              width: image.width,
              height: image.height,
              elapsed: image.elapsed || 0,
            }],
            ...(image.meta || {}),
          };
          this.state.generationLogs.unshift(logEntry);
        });
      }
    } finally {
      delete message.currentOperation;
      delete message.currentOperationIndex;
      delete message.currentOperationTotal;
      this.state.endHistoryBatch?.();
      this.stopExecutionClock();
      this.setBusy(session.id, false);
      session.updatedAt = Date.now();
      await this.state.saveProject?.(true, { preserveOnConflict: true });
      this.persist();
      this.render();
    }
  }

  attachmentBaselines(attachments = this.activeAttachments()) {
    return Object.fromEntries(
      attachments
        .filter((item) => item?.snapshot?.id)
        .map((item) => [item.snapshot.id, JSON.stringify(item.snapshot)]),
    );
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

  assertFresh(operation, baselines, refs) {
    for (const id of this.operationNodeIds(operation, refs)) {
      if (!baselines[id]) continue;
      const current = this.state.nodeManager
        .serializeNodes()
        .find((node) => node.id === id);
      if (!current || JSON.stringify(current) !== baselines[id])
        throw new Error(`节点 #${id} 已变化，已跳过`);
    }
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
    const size = this.state.nodeManager.calculateGenerationSize({ data });
    return {
      ...data,
      customWidth: size.width,
      customHeight: size.height,
      autoSize: data.ratio === "自动" && !automaticRatio,
    };
  }

  loadReferenceImageDimensions(refs) {
    // [R32] 每张参考图 15s 超时兜底：onload/onerror 均不触发时不再永久挂起自动比例解析。
    // 任一分支兑现后取消定时器并丢弃图片加载，避免批量参考图堆积悬挂的 Image 与 timer。
    return Promise.all(refs.map((ref, index) => new Promise((resolve) => {
      const image = new Image();
      const timer = setTimeout(() => {
        image.onload = null;
        image.onerror = null;
        image.src = '';
        resolve(null);
      }, 15000);
      const settle = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      image.onload = () => settle({ index: index + 1, width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => settle(null);
      image.src = ref.url;
    }))).then((images) => images.filter(Boolean));
  }

  generationSnapshot(prompt, params, refs, model) {
    const createdAt = Date.now();
    const platform =
      this.state.nodeManager.platformById(model.platformId)?.name || "";
    return {
      createdAt,
      status: "success",
      platform,
      nodeType: "image-generation",
      model: model.model || "",
      request: this.state.nodeManager.getGenerationSettings(params),
      prompt,
      refs,
      runMs: 0,
      run: {
        nodeType: "image-generation",
        node: { ...params, type: "image-generation" },
        prompt,
        refs,
        taskLabel: model.model || "",
      },
    };
  }

  // 生图轮询：在原轮询之上叠加三层超时兜底。
  //   L1 单次 fetch：20s 无响应即失败（避免一个挂死的请求占满整条链路）。
  //   L2 无进展停滞：60s 内 status/图片数/failed 数/提示词都没变化即判停滞。
  //   L3 整次生图：超过 options.deadlineAt（默认 4min）即失败。
  // 用户主动停止仍然是 AbortError，语义与改造前一致（上层据此不切换平台、直接终止）。
  // 抛出的错误统一带 code / imageJobId / reason / elapsedMs，便于上层区分与展示。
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
      let response;
      try {
        const pending = this.httpFetch(
          `/api/generate/image/jobs/${encodeURIComponent(job.jobId)}`,
          {
            method: createJob ? "POST" : "GET",
            headers: createJob ? { "Content-Type": "application/json" } : undefined,
            body: createJob ? JSON.stringify(job.request) : undefined,
            signal: request.signal || controller.signal,
          },
        );
        // 与硬超时 promise 竞速：即便 fetch 实现不理会 abort signal，这次请求也一定会在
        // fetchMs 内结束（否则「首个候选的 Promise 永不 settle」会再次堵死整条链路）。
        response = request.timeoutPromise
          ? await Promise.race([pending, request.timeoutPromise])
          : await pending;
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
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (!createJob && response.status === 404 && job.request && !job.noRetry) {
          createJob = true;
          backoff = POLL_BACKOFF_INITIAL;
          continue;
        }
        throw buildError(payload.detail || `图片生成失败（HTTP ${response.status}）`);
      }
      job.created = true;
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
          const url = this.state.persistImageUrl
            ? await this.state.persistImageUrl(item.url, "output")
            : item.url;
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

  // 追加一条生图活动事件。
  // 两条硬约束：
  //   1) **不带 jobId** —— pollAgentJob 会把带 jobId 的条目整段替换掉，带上就会被冲掉；
  //   2) **不复用 model_attempt/model_switch/model_selected/model_failed** —— 它们参与
  //      文本模型的累计耗时、请求次数与状态栏 latest 判定，复用会污染文本模型统计。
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

  // 活动事件上界：裁剪时必须保住「生图失败」证据。
  // 裁剪层级（数字越小越先被裁）：
  //   0 普通本地事件（operation / user_answer，不是模型请求记录）
  //   1 生图切换 → 2 生图尝试 → 3 生图成功
  //   4 生图失败：**永不裁剪**（失败原因是最关键的证据）
  //   5 服务端事件（带 jobId）：最后才裁
  //   —— 早期版本按「无 jobId 就先裁」，结果失败原因恰恰是最先被裁掉的一类。
  //   代价：失败类永不裁剪 ⇒ 实际上界是「上界 + 失败事件数」；失败事件数量受
  //   「平台数 × 图片数」约束，条目又很小，本地单用户场景可接受。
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

  // 绝对硬上限兜底：正常裁剪已经保住失败证据，只有极端场景（失败事件数本身超过硬上限）
  // 才会走到这里 —— 此时强制裁掉**最老的**失败事件，保证数组长度收敛。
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

  // 全部候选失败时的终态文案：逐条列出平台/模型与原因，方便判断是网络、额度还是模型问题。
  imageFailureSummary(failed) {
    const attempts = (failed || []).flatMap((item) => item.attempts || []);
    const platforms = new Set(attempts.map((item) => item.platformId)).size;
    const detail = attempts
      .map((item) => `${this.platformName(item.platformId)} / ${item.model}：${imageReasonText(item.reason)}`)
      .join("；");
    return `图片生成失败：已尝试 ${platforms || 1} 个平台（${detail || "无可用平台"}），请检查网络/额度或稍后重试`;
  }

  // 登记后台生图轮询控制器，使「停止」能中断所有在途图片轮询。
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
    const message = this.state.agentSessions
      ?.find((item) => item.id === session.id)
      ?.messages?.at(-1);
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
      if (!images.length && failed.length) throw new Error(this.imageFailureSummary(failed));
      return {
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

  // 单张图的独立执行单元：自己按候选平台循环推进、成功/失败各自结算。
  // 每个候选都是**新 jobId**（切换候选时必须换新，否则命中后端 create_job 幂等分支拿回旧 job）。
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
            projectId: this.state.projectId,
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
          const images = await this.pollBackgroundGeneration(job, attemptController, { deadlineAt });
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
          if (error?.name === "AbortError") throw error;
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
          // 取消旧后端任务并从登记处移除，丢弃迟到结果（防重复出图/重复扣费）。
          attemptController.abort();
          void this.cancelJobRequest(
            `/api/generate/image/jobs/${encodeURIComponent(job.jobId)}`,
            "图片生成任务",
          );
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
          jobs.delete(job);
          if (message) {
            message.backgroundJobs = (message.backgroundJobs || [])
              .filter((item) => item?.jobId !== job.jobId);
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

  agentNodeSummary(node) {
    if (!node) return null;
    const data = node.data || {};
    return {
      id: node.id,
      type: node.type,
      x: node.x,
      y: node.y,
      w: node.w,
      h: node.h,
      data: {
        text: text(data.text, 4000),
        prompt: text(data.prompt, 4000),
        status: text(data.status, 100),
        error: text(data.error || data.textError, 1000),
      },
    };
  }

  freezeReadScope(attachments = [], content = '') {
    const manager = this.state.nodeManager;
    const mode = requestsCanvasRead(content) ? "all" : manager.selectedIds.size ? "selection" : "attachments";
    const ids = new Set(attachments.map((item) => Number(item.nodeId)).filter((id) => Number.isFinite(id) && manager.nodes.has(id)));
    for (const node of manager.nodes.values()) {
      if (mode === "all" || (mode === "selection" && manager.selectedIds.has(node.id))) ids.add(node.id);
    }
    return { mode, allowedNodeIds: [...ids] };
  }

  requestReadScope(message) {
    const request = message?.agentRequest;
    if (request?.readScope) return request.readScope;
    if (message?.readScope) return message.readScope;
    // 旧记录不能以 readAll 或当前选区恢复许可；只使用曾发送的明确 IDs。
    const context = request?.canvasContext || {};
    const scope = { mode: "attachments", allowedNodeIds: [...new Set([
      ...(context.allowedNodeIds || context.nodes?.map((node) => node.id) || []),
      ...(request?.attachments || []).map((item) => item.nodeId),
    ].filter((id) => id !== null && id !== "").map(Number).filter(Number.isFinite))] };
    if (request) request.readScope = scope;
    if (message) message.readScope = scope;
    return scope;
  }

  agentCanvasContext(scope) {
    const manager = this.state.nodeManager;
    const allowed = new Set((scope?.allowedNodeIds || []).filter(Number.isFinite));
    const all = [...(manager.nodes?.values() || [])].filter((node) => allowed.has(node.id));
    const links = (this.state.connectionManager?.serializeConnections() || [])
      .filter((link) => allowed.has(link.fromNodeId) && allowed.has(link.toNodeId));
    const included = all.slice(0, 100);
    const omittedNodeCount = all.length - included.length;
    const omittedConnectionCount = Math.max(0, links.length - 200);
    return {
      projectId: this.state.projectId,
      readAllowed: allowed.size > 0,
      readAll: scope?.mode === "all",
      allowedNodeIds: [...allowed],
      includedNodeIds: included.map((node) => node.id),
      nodeCount: all.length,
      selectedNodeIds: [...(manager.selectedIds || [])].filter((id) => allowed.has(id)),
      viewport: allowed.size ? { x: this.state.position?.x || 0, y: this.state.position?.y || 0, scale: this.state.scale || 1 } : {},
      nodes: included.map((node) => this.agentNodeSummary(node)),
      connections: links.slice(0, 200),
      omittedNodeCount,
      omittedConnectionCount,
      truncated: omittedNodeCount > 0 || omittedConnectionCount > 0,
    };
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
    const estimate = Number(meta.estimate?.inputTokens);
    const capacity = meta.capacity?.contextWindow;
    const known = meta.capacity?.source === "configured" && Number.isFinite(capacity) && capacity > 0;
    const parts = [`上次请求上下文估算 ${Number.isFinite(estimate) ? estimate : "未知"} tokens（非精确计量）`,
      known ? `模型容量 ${capacity}${Number.isFinite(estimate) ? ` · 约 ${(estimate / capacity * 100).toFixed(1)}%` : ""}` : "模型容量未知"];
    const model = meta.model;
    if (model) parts.push(`上次模型 ${model.platformId || ""} / ${model.model || "未知"}${model.platformId !== this.settings.textPlatformId || model.model !== this.settings.textModel ? "（与当前模型不同）" : ""}`);
    if (meta.scope) parts.push(`范围 ${READ_SCOPE_LABELS[meta.scope.mode] || meta.scope.mode} · 允许 ${meta.scope.allowedNodeCount} / 纳入 ${meta.scope.includedNodeCount} · 遗漏 ${meta.scope.omittedNodeCount || 0} 节点`);
    if (meta.history?.omittedTurns) parts.push(`历史裁剪 ${meta.history.omittedTurns} 轮`);
    if (meta.history?.legacyIncomplete) parts.push("旧历史信息不完整");
    if (meta.estimate?.imageEstimateUncertain) parts.push("图片 token 估算不确定");
    for (const warning of meta.warnings || []) parts.push(warning.message || warning.code);
    return parts.join("；");
  }

  receiveContextMeta(message, payload) {
    const meta = payload?.contextMeta || payload?.result?.contextMeta || payload?.detail?.contextMeta;
    if (meta && meta.version === 1) {
      message.contextMeta = clone(meta);
      this.persist();
      this.render();
    }
  }

  async executeOperation(operation, refs, allowed, session, modelOverride = null) {
    const args = operation.args || {};
    const manager = this.state.nodeManager;
    // 读取许可与 allowed（写授权）完全分开；无请求时安全地读取空集合。
    const active = CANVAS_READ_AGENT_TOOLS.has(operation.tool)
      ? [...(session?.messages || [])].reverse().find((item) => item.role === "assistant" && item.status === "executing") : null;
    const scope = CANVAS_READ_AGENT_TOOLS.has(operation.tool) ? this.requestReadScope(active) : null;
    const nodes = manager;
    switch (operation.tool) {
      case "plan_update": {
        const items = (Array.isArray(args.items) ? args.items : [])
          .slice(0, 20)
          .filter((item) => item && typeof item === "object")
          .map((item, index) => ({
            id: text(item.id || index + 1, 64),
            title: text(item.title || "未命名步骤", 200),
            status: ["pending", "running", "completed", "cancelled"].includes(item.status)
              ? item.status
              : "pending",
          }));
        return { plan: items, changed: true };
      }
      case "ask_user": {
        const question = text(args.question, 1000).trim();
        if (!question) throw new Error("追问内容不能为空");
        const options = (Array.isArray(args.options) ? args.options : [])
          .map(questionOptionText)
          .filter(Boolean)
          .slice(0, 8);
        return {
          question,
          options,
          allowFreeform: args.allowFreeform === true || !options.length,
        };
      }
      case "canvas_get_state":
      case "canvas_list_nodes":
      case "canvas_get_node":
      case "canvas_read_connections":
      case "canvas_read_selection":
      case "canvas_list_node_types":
      case "create_node":
      case "update_node":
      case "duplicate_nodes":
      case "delete_nodes":
      case "move_nodes":
      case "resize_node":
      case "connect_nodes":
      case "disconnect_nodes":
      case "layout_nodes":
      case "focus_nodes":
      case "send_images_to_canvas":
        return this.executeCanvasOperation(operation, refs, allowed, session, scope);
      case "run_text_generation": {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        const node = nodes.nodes.get(id);
        if (node.type !== "text") throw new Error("目标不是文本节点");
        let lastError = "";
        for (const candidate of this.orderedModels("text")) {
          nodes.setNodeModel(id, "text", candidate.platformId, candidate.model);
          await nodes.runTextGeneration(id);
          if (!node.data.textError) return { nodeId: id, model: candidate };
          lastError = node.data.textError;
        }
        throw new Error(lastError || "文本生成失败");
      }
      case "generate_images":
        return this.generateImages(args, session, modelOverride);
      case "run_image_generation":
      case "retry_generation": {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        const node = nodes.nodes.get(id);
        if (node.type !== "image-generation")
          throw new Error("目标不是图片生成节点");
        if (!this.settings.imagePlatformId || !this.settings.imageModel)
          throw new Error("请先选择可用的图片模型");
        let lastError = "";
        const candidates = modelOverride
          ? [modelOverride]
          : Number(node.data.count) > 1
            ? this.orderedModels("image").slice(0, 1)
            : this.orderedModels("image");
        for (const candidate of candidates) {
          nodes.setNodeModel(id, "image", candidate.platformId, candidate.model);
          this.activeGenerationIds.get(session.id)?.add(id);
          await nodes.runGeneration(id);
          this.activeGenerationIds.get(session.id)?.delete(id);
          if (node.data.status !== "error") {
            const images = (node.data.results || [])
              .filter((item) => item?.status === "success" && item.url)
              .map((item) => ({
                nodeId: id,
                id: item.id,
                url: item.url,
                width: item.width,
                height: item.height,
                elapsed: item.elapsed,
                receivedAt: item.receivedAt,
                meta: item.meta,
              }));
            const failed = (node.data.results || [])
              .filter((item) => item?.status === "error")
              .map((item) => ({ index: item.index, reason: item.error || "图片生成失败" }));
            return { nodeId: id, images, failed, model: candidate };
          }
          lastError = node.data.error || "图片生成失败";
        }
        throw new Error(lastError || "图片生成失败");
      }
      case "stop_generation": {
        const id = this.resolveNodeId(args.nodeId, refs, allowed);
        await nodes.stopGeneration(id);
        return { nodeId: id };
      }
      default:
        throw new Error(`不支持的操作：${operation.tool}`);
    }
  }

  stop() {
    const session = this.session();
    if (!session) return;
    const active = [...(session.messages || [])]
      .reverse()
      .find((message) =>
        ["thinking", "responding", "executing", "waiting_user", "sync_pending", "synced"].includes(message.status),
      );
    if (active) {
      const waitingUser = active.status === "waiting_user";
      if (active.pendingSync?.length || active.status === "synced" || (active.status === "executing" && active.agentRequest?.protocolVersion === 3)) {
        active.syncStopped = true;
        active.status = "stopped";
      } else if (!waitingUser) active.status = "stopping";
      // [已闭合 · independent-review-High] 第三方审查（2026-09-21）报「thinking 阶段点停止
      // 不会取消后端任务」——结论成立，但机理描述有误，且本文件此前的注释也是错的（写过
      // 「需要后端在受理时返回 jobId」）。更正与现状：
      //   • `agentJobId` 是**前端**在消息创建时生成的（`AgentPanel.js:1155` 的
      //     `uid("agent-job")`），后端用的是同一个 ID —— 路由是
      //     `POST /api/agent/chat/jobs/{job_id}`（`api/job_routes.py:97`），
      //     **不是**后端回传。所以 thinking 阶段 jobId **始终已知**，下面的条件恒真。
      //   • 真正的缺口是**竞态**：`pollAgentJob`（:1215）的 POST 可能还在途中，此时
      //     DELETE 会拿到 404，被 `cancelJobRequest` 当作「任务不存在」归入正常路径
      //     （不告警、不重试）；随后 POST 落地，后端照常建任务并跑完。
      //   • 该窗口已由**后端取消契约**闭合（`api/job_routes.py`）：DELETE 一个尚未创建的
      //     任务现在返回 **202 预约取消**，把取消意图按 jobId 记下；`create_job` 建任务时
      //     若发现已有预约就立即标记 cancelled、不启动执行器。无论 DELETE 与 POST 谁先到，
      //     最终任务都不会进入 running —— 前端无需 `stopRequested` 重试逻辑。`pollAgentJob`
      //     对 `status === "cancelled"` 抛 `AbortError`，轮询即停。
      if (active.agentJobId && active.agentRequest)
        void this.cancelJobRequest(
          `/api/agent/chat/jobs/${encodeURIComponent(active.agentJobId)}`,
          "对话任务",
        );
    }
    void this.state.saveProject?.(true);
    this.controllers.get(session.id)?.abort();
    // 后台生图轮询控制器一并中断：图片 slot 的控制器独立登记，
    // 即使会话控制器已被对话任务释放，「停止」仍能一键全停。
    for (const controller of this.jobControllers?.get(session.id) || []) controller.abort();
    this.jobControllers?.delete(session.id);
    this.busySessions.delete(session.id);
    if (active?.status === "stopping") this.startExecutionClock();
    if (active?.status === "waiting_user") {
      active.status = "cancelled";
    }
    for (const id of this.activeGenerationIds.get(session.id) || [])
      void this.state.nodeManager.stopGeneration(id);
    this.activeGenerationIds.delete(session.id);
    for (const job of this.backgroundJobs.get(session.id) || []) {
      void this.cancelJobRequest(
        `/api/generate/image/jobs/${encodeURIComponent(job.jobId)}`,
        "图片生成任务",
      );
    }
    this.backgroundJobs.delete(session.id);
    this.persist();
    this.render();
  }

  setBusy(sessionId, busy) {
    const trigger = document.querySelector('[data-action="toggle-agent"]');
    if (busy) {
      this.busySessions.add(sessionId);
      this.activeGenerationIds.set(
        sessionId,
        this.activeGenerationIds.get(sessionId) || new Set(),
      );
      trigger?.classList.add("has-agent-task");
      trigger?.classList.remove("has-agent-result");
    } else {
      this.busySessions.delete(sessionId);
      this.activeGenerationIds.delete(sessionId);
      if (!this.busySessions.size) trigger?.classList.remove("has-agent-task");
      const message = this.state.agentSessions
        ?.find((item) => item.id === sessionId)
        ?.messages?.at(-1);
      if (
        this.root.hidden &&
        ["complete", "error", "pending"].includes(message?.status)
      ) {
        trigger?.classList.add("has-agent-result");
        this.showToast(
          message.status === "error"
            ? "Agent 任务失败"
            : message.status === "pending"
              ? "Agent 等待确认"
              : "Agent 任务已完成",
        );
      }
    }
    this.renderComposer();
  }

  showToast(content) {
    document.querySelector(".agent-page-toast")?.remove();
    const toast = document.createElement("div");
    toast.className = "agent-page-toast";
    toast.textContent = content;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
  }

  isBusy() {
    return this.busySessions.has(this.state.activeAgentSessionId);
  }

  hasPendingPlan() {
    return Boolean(
      this.session()?.messages?.some((message) => ["pending", "sync_pending", "synced"].includes(message.status)),
    );
  }

  persist() {
    void this.state.saveProject?.();
  }

  notice(content) {
    const session = this.session();
    session?.messages.push({
      id: uid("message"),
      role: "assistant",
      content,
      status: "error",
      createdAt: Date.now(),
    });
    this.persist();
    this.render();
  }

  handleClick(event) {
    const action = event.target.closest("[data-agent-action]")?.dataset.agentAction;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();

    const actions = {
      close: () => this.close(),
      'skills-menu': () => {
        const open = !this.skillsMenuOpen;
        this.closeSessionMenu();
        this.ratioMenuOpen = this.modelMenuOpen = false;
        this.skillsMenuOpen = open;
        if (open) {
          this.skillSearch.value = "";
          this.renderSkills();
        }
        this.renderMenus();
        if (open) this.skillSearch.focus();
      },
      'select-skill': () => {
        const id = getDataset(event, "[data-skill-id]")?.skillId;
        if (!this.skills.some((skill) => skill.id === id)) return;
        this.selectedSkillId = id;
        this.renderSkills();
        this.closeSkillsMenu(true);
      },
      'remove-skill': () => {
        this.selectedSkillId = "";
        this.renderSkills();
        this.closeSkillsMenu(true);
      },
      sessions: () => {
        this.closeSkillsMenu();
        this.sessionMenuOpen = !this.sessionMenuOpen;
        this.ratioMenuOpen = this.modelMenuOpen = false;
        if (!this.sessionMenuOpen) {
          this.editingSessionId = "";
          this.deleteSessionId = "";
        }
        this.renderMenus();
        this.renderSessions();
      },
      'ratio-menu': () => {
        this.closeSkillsMenu();
        this.ratioMenuOpen = !this.ratioMenuOpen;
        this.closeSessionMenu();
        this.modelMenuOpen = false;
        this.renderMenus();
      },
      'set-ratio': () => {
        const ratio = getDataset(event, "[data-ratio]")?.ratio;
        if (this.settings.ratioAuto || !GENERATION_RATIOS.has(ratio)) return;
        this.settings.ratio = ratio;
        this.renderMenus();
        void this.saveSettings();
      },
      'set-resolution': () => {
        const resolution = getDataset(event, "[data-resolution]")?.resolution;
        if (this.settings.ratioAuto || !GENERATION_RESOLUTIONS.has(resolution)) return;
        this.settings.resolution = resolution;
        this.renderMenus();
        void this.saveSettings();
      },
      preferences: () => {
        this.closeSkillsMenu();
        this.modelMenuOpen = !this.modelMenuOpen;
        this.closeSessionMenu();
        this.ratioMenuOpen = false;
        this.renderMenus();
      },
      upload: () => this.fileInput.click(),
      'new-session': () => {
        this.closeSkillsMenu();
        this.createSession();
      },
      'switch-session': () => {
        this.closeSkillsMenu();
        const id = getDataset(event, "[data-session-id]")?.sessionId;
        if (id) this.switchSession(id);
      },
      'edit-session': () => {
        const id = getDataset(event, "[data-session-id]")?.sessionId;
        if (!id) return;
        this.editingSessionId = id;
        this.renderSessions();
      },
      'delete-session': () => {
        const id = getDataset(event, "[data-session-id]")?.sessionId;
        if (!id) return;
        this.deleteSessionId = id;
        this.renderSessions();
      },
      'cancel-delete-session': () => {
        this.deleteSessionId = "";
        this.renderSessions();
      },
      'confirm-delete-session': () => {
        const id = getDataset(event, "[data-session-id]")?.sessionId;
        if (id) this.deleteSession(id);
      },
      'remove-attachment': () => {
        const id = getDataset(event, "[data-node-id]")?.nodeId;
        if (!id) return;
        this.draftAttachments = this.draftAttachments.filter((item) => String(item.nodeId) !== id);
        this.renderAttachments();
      },
      'retry-sync': () => {
        const id = getDataset(event, "[data-message-id]")?.messageId;
        const message = this.session()?.messages.find((item) => item.id === id);
        if (message?.status === "sync_pending") void this.retryOperationSync(this.session(), message);
      },
      'continue-agent': () => {
        const id = getDataset(event, "[data-message-id]")?.messageId;
        const message = this.session()?.messages.find((item) => item.id === id);
        if (message?.status === "synced") void this.resumeAgentChatTask(this.session(), message);
      },
      'execute-plan': () => {
        const id = getDataset(event, "[data-message-id]")?.messageId;
        const message = id && this.session()?.messages.find((item) => item.id === id);
        if (message?.status === "pending")
          void (async () => {
            await this.execute(message, message.pendingOperations || [], this.state.activeAgentSessionId, true);
            if (message.agentRequest?.protocolVersion === 3 && message.status === "complete")
              await this.resumeAgentChatTask(this.session(), message);
          })().catch((error) => {
            message.status = "error";
            message.content += `\n\n${error?.message || "Agent 任务恢复失败"}`;
            this.persist();
            this.render();
          });
      },
      'cancel-plan': () => {
        const id = getDataset(event, "[data-message-id]")?.messageId;
        const message = id && this.session()?.messages.find((item) => item.id === id);
        if (message) {
          message.pendingOperations = [];
          message.status = "cancelled";
          if (message.agentRequest?.protocolVersion === 3)
            void this.cancelJobRequest(`/api/agent/chat/jobs/${encodeURIComponent(message.agentJobId)}`, "对话任务");
          this.persist();
          this.render();
        }
      },
      'answer-question': () => {
        const id = getDataset(event, "[data-message-id]")?.messageId;
        const answer = getDataset(event, "[data-answer]")?.answer;
        const message = id && this.session()?.messages.find((item) => item.id === id);
        if (message && answer) void this.answerAgentQuestion(message, answer);
      },
      'cancel-question': () => {
        const id = getDataset(event, "[data-message-id]")?.messageId;
        const message = id && this.session()?.messages.find((item) => item.id === id);
        if (!message || message.status !== "waiting_user") return;
        message.status = "cancelled";
        this.persist();
        this.render();
      },
      'resume-question': () => {
        const id = getDataset(event, "[data-message-id]")?.messageId;
        const message = id && this.session()?.messages.find((item) => item.id === id);
        if (!message || message.status !== "cancelled" || !message.question || !message.agentRequest) return;
        message.status = "waiting_user";
        this.persist();
        this.render();
      },
      'locate-node': () => {
        const id = Number(getDataset(event, "[data-node-id]")?.nodeId);
        if (this.state.nodeManager.nodes.has(id)) {
          this.state.nodeManager.restoreSelection([id]);
          this.state.focusSelection?.();
        }
      },
      'open-result': () => {
        const id = getDataset(event, "[data-message-id]")?.messageId;
        const message = id && this.session()?.messages.find((item) => item.id === id);
        const trigger = event.target.closest("[data-image-id]");
        if (!trigger) return;
        const imageId = trigger.dataset.imageId;
        const image = message?.images?.find((item) => String(item.id) === imageId);
        if (!image) return;
        if (image.meta || !Number.isFinite(Number(image.nodeId))) {
          this.state.imageLightbox?.open({ nodeId: image.nodeId, imageId: image.id, images: message.images, trigger });
          return;
        }
        const node = this.state.nodeManager?.nodes.get(Number(image.nodeId));
        if (node?.type === "image-generation") {
          const index = (node.data.results || []).findIndex((item) => String(item.id) === String(image.id));
          if (index >= 0 && this.state.nodeManager.openGenerationResult(node.id, index, trigger)) return;
        }
        if (node?.type === "preview" && this.state.nodeManager.openPreviewImage(node.id, image.id, false, trigger)) return;
        this.state.imageLightbox?.open({ nodeId: image.nodeId, imageId: image.id, images: message.images, trigger });
      }
    };

    const handler = actions[action];
    if (handler) handler();
  }

  render() {
    if (!this.root || this.root.hidden) return;
    this.root.querySelector(".agent-conversation-title").textContent =
      this.session()?.title || "未命名对话";
    this.renderSessions();
    this.renderMessages();
    this.renderAttachments();
    this.renderComposer();
    this.renderModels();
  }

  renderSessions() {
    this.sessionMenu.hidden = !this.sessionMenuOpen;
    if (!this.sessionMenuOpen) return;
    this.sessionMenu.replaceChildren(
      ...this.state.agentSessions.map((session) => {
        const row = document.createElement("div");
        row.className = `agent-session-row${session.id === this.state.activeAgentSessionId && !this.draftNewSession ? " is-active" : ""}`;
        row.dataset.sessionId = session.id;
        if (this.deleteSessionId === session.id) {
          row.classList.add("is-confirming");
          row.innerHTML =
            '<span>删除这个对话？</span><button data-agent-action="confirm-delete-session">删除</button><button data-agent-action="cancel-delete-session">取消</button>';
        } else if (this.editingSessionId === session.id) {
          const input = document.createElement("input");
          input.className = "agent-session-name-input";
          input.value = session.title || "未命名对话";
          let saved = false;
          const finish = (commit) => {
            if (saved) return;
            saved = true;
            if (commit)
              session.title = input.value.trim().slice(0, 40) || session.title;
            this.editingSessionId = "";
            session.updatedAt = Date.now();
            this.persist();
            this.render();
          };
          input.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              finish(true);
            }
            if (event.key === "Escape") {
              event.preventDefault();
              finish(false);
            }
          });
          input.addEventListener("blur", () => finish(true));
          row.appendChild(input);
          queueMicrotask(() => {
            input.focus();
            input.select();
          });
        } else {
          const open = document.createElement("button");
          open.className = "agent-session-open";
          open.dataset.agentAction = "switch-session";
          open.textContent = session.title || "未命名对话";
          const actions = document.createElement("span");
          actions.className = "agent-session-actions";
          const edit = document.createElement("button");
          edit.type = "button";
          edit.dataset.agentAction = "edit-session";
          edit.setAttribute("aria-label", "重命名对话");
          this.appendSvg(edit, this.icons["template-edit"], "编辑");
          const remove = document.createElement("button");
          remove.type = "button";
          remove.dataset.agentAction = "delete-session";
          remove.setAttribute("aria-label", "删除对话");
          this.appendSvg(remove, this.icons["template-delete"], "删除");
          actions.append(edit, remove);
          row.append(open, actions);
        }
        return row;
      }),
    );
  }

  renderMessages() {
    const session = this.session();
    const messages = session?.messages || [];
    if (!messages.length) {
      const empty = document.createElement("div");
      empty.className = "agent-empty";
      empty.innerHTML =
        `<span class="agent-svg-icon" aria-hidden="true">${this.state.nodeManager.inlineIcon('agent')}</span><strong>和Agent聊聊你的想法</strong>`;
      this.messagesEl.replaceChildren(empty);
      return;
    }
    this.messagesEl.replaceChildren(
      ...messages.map((message) => {
        const item = document.createElement("article");
        item.className = `agent-message agent-message-${message.role} is-${message.status || "complete"}`;
        item.dataset.messageId = message.id;
        const status = this.messageStatus(message);
        const liveStatus = ["executing", "stopping"].includes(message.status);
        if (status && !liveStatus) {
          const indicator = document.createElement("div");
          indicator.className = "agent-message-status";
          indicator.innerHTML = '<i aria-hidden="true"></i><span></span>';
          indicator.querySelector("span").textContent = status;
          item.appendChild(indicator);
        }
        const modelRequests = (message.activity || []).filter((event) =>
          ["model_selected", "model_failed"].includes(event.type)
          && Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0);
        if (
          modelRequests.length &&
          !["thinking", "responding"].includes(message.status)
        ) {
          const elapsedMs = modelRequests.reduce((total, event) => total + event.elapsedMs, 0);
          const thought = document.createElement("span");
          thought.className = "agent-thinking-complete";
          thought.textContent = `模型请求累计耗时 · ${(elapsedMs / 1000).toFixed(1)}s`;
          item.appendChild(thought);
        }
        const records = document.createElement("div");
        records.className = "agent-execution-records";
        // 统一渲染器：文本模型 / 生图 / 技能 / 工具 / 询问五类来源**逐条**收集成独立条目，
        // 再按执行顺序（归一化后的时间戳）混排。用户明确要求「不聚合」。
        // 条目构造交给纯函数 buildActivityEntries，便于直接断言排序与类型映射。
        const steps = this.renderExecutionSteps(message);
        // 工具步骤：独立计数与判定「已完成」折叠要用，不能依赖 steps 是否仍是 records 的子节点。
        const toolSteps = [];
        // 非工具步（询问卡片 / 旧回答摘要）：同样要进统一渲染流参与同一条时间轴混排，
        // 但**不计入**「N 次工具调用」，也不参与「已完成」折叠判定 —— 两者口径保持独立。
        const nonToolSteps = [];
        if (steps?.childElementCount) {
          for (const step of Array.from(steps.children)) {
            const classes = String(step.className || "").split(" ");
            if (classes.includes("agent-execution-step")) toolSteps.push(step);
            else if (classes.includes("agent-question")) nonToolSteps.push(step);
          }
        }
        const entries = buildActivityEntries(message.activity, toolSteps, {
          fallbackSortAt: normalizeAt(message.executionStartedAt),
          nonToolSteps,
        });
        for (const entry of entries) {
          const node = entry.kind === "model" ? this.renderModelEvent(entry.event)
            : entry.kind === "image" ? this.renderImageEvent(entry.event)
              : entry.kind === "skill" ? this.renderSkillEvent(entry.event)
                : entry.event;
          records.appendChild(node);
        }
        if (records.childElementCount) {
          const finished = message.status === "complete" && !message.activity?.some((event) => event.type === "skill_failed")
            && !message.pendingSync?.length
            && !message.executingOperation && (message.results || []).every((result) => result.success === true)
            && !toolSteps.some((step) =>
              (String(step.className || "").split(" ").includes("agent-execution-step") && step.open) || step.dataset?.unconfirmed === "1");
          if (finished) {
            const history = document.createElement("details");
            history.className = "agent-execution-history";
            history.open = message.status === "thinking";
            const summary = document.createElement("summary");
            const counts = [];
            // 模型请求数：首个候选记 model_attempt，切换备用模型记 model_switch，
            // 两者都是真实发起过的模型请求，都要计入（只数 model_attempt 会漏算备用模型那几次）。
            const requests = (message.activity || []).filter((event) => ["model_attempt", "model_switch"].includes(event.type)).length;
            if (requests) counts.push(`${requests} 次模型请求`);
            const toolCount = toolSteps.length;
            if (toolCount) counts.push(`${toolCount} 次工具调用`);
            if (!counts.length) counts.push("执行记录");
            if (message.executionStartedAt && message.executionEndedAt) {
              counts.push(`执行耗时 ${((message.executionEndedAt - message.executionStartedAt) / 1000).toFixed(1)}s`);
            }
            summary.textContent = counts.join(" · ");
            history.append(summary, records);
            item.appendChild(history);
          } else {
            item.appendChild(records);
          }
        }
        if (["sync_pending", "synced"].includes(message.status)) {
          const sync = document.createElement("div");
          sync.className = "agent-sync-notice";
          const detail = document.createElement("p");
          detail.textContent = message.operationError || "结果已同步。继续后才会请求后续步骤。";
          const retry = document.createElement("button");
          retry.type = "button";
          retry.dataset.agentAction = message.status === "sync_pending" ? "retry-sync" : "continue-agent";
          retry.textContent = message.status === "sync_pending" ? "仅重试保存 / 回执" : "继续任务";
          retry.disabled = this.busySessions.has(session.id);
          sync.append(detail, retry);
          item.appendChild(sync);
        }
        const questionContents = message.executionTimeline?.filter((entry) => entry.type === "question") || [];
        const questionContent = questionContents.some((entry) => entry.content === message.content
          || entry.question?.question === message.content || entry.fullQuestion?.question === message.content)
          || (message.question && ["waiting_user", "cancelled"].includes(message.status));
        if (message.content && !questionContent) {
          const content = document.createElement("div");
          content.className = "agent-message-content";
          if (message.role === "user" && message.skillId) {
            const chip = document.createElement("span");
            chip.className = "agent-skill-chip agent-message-skill";
            chip.innerHTML = `<span class="agent-skill-icon">${SKILL_BOOK_ICON}</span><span class="agent-skill-chip-name"></span>`;
            const label = chip.querySelector(".agent-skill-chip-name");
            label.textContent = message.skillName || message.skillId;
            label.title = label.textContent;
            const body = document.createElement("span");
            body.textContent = message.content;
            content.append(chip, body);
          } else content.textContent = message.content;
          item.appendChild(content);
        }
        if (message.attachments?.length) {
          const attachments = document.createElement("div");
          attachments.className = "agent-message-attachments";
          message.attachments.forEach((attachment) => {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.title = this.attachmentSummary(attachment);
            const thumb = attachment.imageUrls?.[0];
            if (thumb) {
              const image = document.createElement("img");
              image.src = thumb;
              image.alt = "";
              chip.appendChild(image);
              const preview = document.createElement("img");
              preview.className = "agent-chip-preview";
              preview.src = thumb;
              preview.alt = "";
              chip.appendChild(preview);
            }
            chip.append(document.createTextNode(`${attachment.label}${attachment.imageUrls?.length > 1 ? ` · ${attachment.imageUrls.length}张` : ''}`));
            if (Number.isFinite(Number(attachment.nodeId))) {
              chip.dataset.agentAction = "locate-node";
              chip.dataset.nodeId = attachment.nodeId;
            } else chip.disabled = true;
            attachments.appendChild(chip);
          });
          item.appendChild(attachments);
        }
        if (message.plan?.length) item.appendChild(this.renderAgentPlan(message));
        if (message.status === "pending") item.appendChild(this.renderPlan(message));
        const resultImages = [
          ...(message.images || []),
          ...(message.generatingImages || []),
        ];
        if (resultImages.length) {
          const gallery = document.createElement("div");
          gallery.className = "agent-results";
          resultImages.forEach((image) => {
            if (image.status === "failed") {
              // 失败卡片：平台/模型 + 失败原因 + 耗时，与「生成中」占位、成功按钮三者互斥。
              const failed = document.createElement("div");
              failed.className = "agent-result-failed";
              failed.setAttribute("role", "status");
              const title = document.createElement("strong");
              title.className = "agent-result-failed-title";
              title.textContent = this.imageModelText(image.model, image.platformId) || "未知模型";
              const reason = document.createElement("span");
              reason.className = "agent-result-error-text";
              reason.textContent = image.error || "图片生成失败";
              failed.append(title, reason);
              const elapsed = Number(image.elapsedMs);
              if (Number.isFinite(elapsed) && elapsed >= 0) {
                const cost = document.createElement("span");
                cost.className = "agent-result-failed-elapsed";
                cost.textContent = `耗时 ${(elapsed / 1000).toFixed(1)}s`;
                failed.appendChild(cost);
              }
              gallery.appendChild(failed);
              return;
            }
            if (image.status === "generating") {
              const loading = document.createElement("div");
              loading.className = "agent-result-generating";
              loading.setAttribute("role", "status");
              const width = Number(image.width);
              const height = Number(image.height);
              if (width > 0 && height > 0)
                loading.style.aspectRatio = `${width} / ${height}`;
              loading.innerHTML = '<i aria-hidden="true"></i><span>生成中</span>';
              // 「生成中」占位要把当前正在用的平台 / 模型显示出来（鼠标悬停才可见是不够的）：
              // model 可能是对象 { platformId, model } 或历史字符串，取名统一走 imageModelText。
              const generatingModel = this.imageModelText(image.model, image.platformId);
              const generatingText = loading.querySelector("span");
              if (generatingText) generatingText.textContent = generatingModel
                ? `生成中 · ${generatingModel}`
                : "生成中";
              loading.title = generatingModel ? `生成中 · ${generatingModel}` : "生成中";
              gallery.appendChild(loading);
              return;
            }
            const button = document.createElement("button");
            button.type = "button";
            button.dataset.agentAction = "open-result";
            button.dataset.imageId = image.id;
            const preview = document.createElement("img");
            const thumbSrc = image.url && !/^(?:data|blob):/i.test(image.url)
              ? `${image.url}${image.url.includes('?') ? '&' : '?'}thumb=1`
              : image.url;
            preview.src = thumbSrc;
            preview.alt = "生成结果";
            preview.draggable = true;
            button.draggable = true;
            const width = Number(image.width);
            const height = Number(image.height);
            if (width > 0 && height > 0) {
              button.style.aspectRatio = `${width} / ${height}`;
              preview.width = width;
              preview.height = height;
            } else
              preview.addEventListener(
                "load",
                () => {
                  if (preview.naturalWidth && preview.naturalHeight) {
                    button.style.aspectRatio = `${preview.naturalWidth} / ${preview.naturalHeight}`;
                    preview.width = preview.naturalWidth;
                    preview.height = preview.naturalHeight;
                  }
                },
                { once: true },
              );
            button.append(preview);
            if (Number.isFinite(Number(image.nodeId))) {
              const locate = document.createElement("span");
              locate.dataset.agentAction = "locate-node";
              locate.dataset.nodeId = image.nodeId;
              locate.className = "agent-result-locate agent-svg-icon";
              locate.innerHTML = this.state.nodeManager.inlineIcon('agent-locate');
              locate.title = "定位到节点";
              button.append(locate);
            }
            gallery.appendChild(button);
          });
          item.appendChild(gallery);
        }
        if (message.completion) {
          const completion = document.createElement("details");
          completion.className = `agent-message-completion is-${message.completion.status}`;
          const { success = 0, failed = 0, images = 0 } = message.completion;
          const elapsed = message.executionStartedAt && message.executionEndedAt
            ? ((message.executionEndedAt - message.executionStartedAt) / 1000).toFixed(1)
            : null;
          const summary = document.createElement("summary");
          summary.textContent =
            message.completion.status === "stopped"
              ? "任务已停止"
              : failed
                ? "任务已完成（部分失败）"
                : "已完成任务";
          if (elapsed) summary.textContent += ` · ${elapsed}s`;
          const details = [];
          details.push(`${success} 项成功${failed ? `，${failed} 项失败` : ""}${images ? `，生成 ${images} 张图片` : ""}`);
          if (message.modelFallback) {
            details.push(`已自动切换到备用模型：${this.platformName(message.modelFallback.actual.platformId)} / ${message.modelFallback.actual.model}（偏好模型 ${this.platformName(message.modelFallback.preferred.platformId)} / ${message.modelFallback.preferred.model} 不可用）`);
          }
          const operationErrors = (message.results || [])
            .filter((result) => !result.success && (result.errorMessage || result.error))
            .map((result) => `${OPERATION_LABELS[result.tool] || result.tool}：${result.errorMessage || result.error?.message || result.error}`);
          if (operationErrors.length) details.push(`失败原因：${operationErrors.join("；")}`);
          if (failed && message.content && !operationErrors.length) {
            const errorMatch = message.content.match(/\n\n([^\n]+失败[^\n]*)/g);
            if (errorMatch) {
              details.push(`失败原因：${errorMatch.map(e => e.trim()).join("；")}`);
            }
          }
          details.forEach((text, index) => {
            const p = document.createElement("p");
            p.textContent = text;
            if (index > 0) p.className = "agent-completion-detail";
            completion.appendChild(p);
          });
          completion.insertBefore(summary, completion.firstChild);
          item.appendChild(completion);
        }
        if (status && liveStatus) {
          const indicator = document.createElement("div");
          indicator.className = "agent-message-status";
          indicator.dataset.live = "1";
          indicator.innerHTML = '<i aria-hidden="true"></i><span></span>';
          indicator.querySelector("span").textContent = status;
          item.appendChild(indicator);
        }
        return item;
      }),
    );
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    const pending = [...(session?.messages || [])]
      .reverse()
      .find((message) => message.status === "pending");
    if (pending) {
      const ids = [
        ...new Set(
          (pending.pendingOperations || []).flatMap((operation) =>
            this.operationNodeIds(operation, pending.refs || {}),
          ),
        ),
      ].filter((id) => this.state.nodeManager?.nodes.has(id));
      if (ids.length) this.state.nodeManager.restoreSelection(ids);
    }
  }

  // 文本模型事件：每条一个独立条目（不再聚合），文案沿用原有措辞不改字。
  renderModelEvent(event) {
    const detail = document.createElement("details");
    detail.className = "agent-execution-step agent-model-event";
    const summary = document.createElement("summary");
    const name = `${this.platformName(event.platformId)} / ${event.model || ""}`;
    summary.textContent = event.type === "model_attempt" ? `正在调用模型：${name}`
      : event.type === "model_switch" ? `正在切换备用模型：${name}`
        : event.type === "model_failed" ? `模型调用失败：${name}${event.elapsedMs != null ? ` · ${(event.elapsedMs / 1000).toFixed(1)}s` : ""} · ${event.reason || "请求失败"}`
        : `模型响应成功：${name}${event.elapsedMs != null ? ` · ${(event.elapsedMs / 1000).toFixed(1)}s` : ""}`;
    const icon = document.createElement("span");
    icon.className = "agent-execution-tool-icon";
    icon.innerHTML = sharedIcons["agent-tool"];
    summary.appendChild(icon);
    detail.appendChild(summary);
    return detail;
  }

  // 生图事件：每条一个独立条目，文案区分「尝试 / 切换 / 失败 / 成功」。
  renderImageEvent(event) {
    const detail = document.createElement("details");
    detail.className = `agent-execution-step agent-image-event${event.type === "image_model_failed" ? " is-failed" : ""}`;
    const summary = document.createElement("summary");
    const name = `${this.platformName(event.platformId)} / ${event.model || ""}`;
    const elapsed = Number.isFinite(Number(event.elapsedMs))
      ? `${(Number(event.elapsedMs) / 1000).toFixed(1)}s` : "";
    const index = (Number(event.index) || 0) + 1;
    if (event.type === "image_model_attempt") {
      summary.textContent = `正在使用 ${name} 生成图片…（第 ${index} 张）`;
    } else if (event.type === "image_model_switch") {
      const target = `${this.platformName(event.switchTo?.platformId)} / ${event.switchTo?.model || ""}`;
      summary.textContent = `已切换平台：${name} → ${target}（原因：${event.reason || "请求失败"}）`;
    } else if (event.type === "image_model_failed") {
      summary.textContent = `生图失败：${name} — ${event.reason || "请求失败"}${elapsed ? `（等待 ${elapsed}）` : ""}`;
    } else {
      summary.textContent = `生图成功：${name}（耗时 ${elapsed || "未知"}，共尝试 ${Number(event.attempts) || 1} 个平台）`;
    }
    const icon = document.createElement("span");
    icon.className = "agent-execution-tool-icon";
    icon.innerHTML = sharedIcons["agent-tool"];
    summary.appendChild(icon);
    detail.appendChild(summary);
    return detail;
  }

  // 技能事件：沿用原有 DOM 逻辑，交给统一渲染器按时间混排。
  renderSkillEvent(event) {
    const failed = event.type === "skill_failed";
    const detail = document.createElement("details");
    detail.className = `agent-execution-step agent-skill-event${failed ? " is-unconfirmed" : ""}`;
    detail.open = failed;
    const summary = document.createElement("summary");
    summary.textContent = failed
      ? `技能加载失败 · ${skillNoticeText(event.skillId || "未知技能")}`
      : event.type === "skill_request" ? "技能正文已加入本次请求"
        : `技能加载完成 · ${skillNoticeText(event.name || event.skillId || "未知技能")}`;
    const icon = document.createElement("span");
    icon.className = "agent-execution-tool-icon";
    icon.innerHTML = sharedIcons["agent-tool"];
    summary.appendChild(icon);
    const metadata = document.createElement("pre");
    metadata.textContent = failed
      ? `错误代码：${skillNoticeText(event.code || "未知")}\n失败原因：${skillNoticeText(event.reason || "加载失败")}`
      : `技能：${skillNoticeText(event.name || event.skillId || "未知技能")}\n冻结 skillId：${skillNoticeText(event.skillId || "未知")}\n实际版本：${skillNoticeText(event.version || "未知")}${event.type === "skill_request" ? `\n模型：${skillNoticeText(this.platformName(event.platformId))} / ${skillNoticeText(event.model || "未知")}` : "\n仅表示技能正文加载并冻结成功"}`;
    detail.append(summary, metadata);
    return detail;
  }

  // 本轮消息里 ask_user 操作的 operationId：
  // 给「非工具步」（询问卡片 / 旧回答摘要）提供时间锚点。
  askUserOperationId(message) {
    const operations = message.operations || [];
    const matched = operations.find((operation) => operation.tool === "ask_user"
      && operation.args?.question === message.question?.question);
    return (matched || operations.find((operation) => operation.tool === "ask_user"))?.operationId || "";
  }

  // 「非工具步」（询问卡片 / 旧回答摘要）的混排排序键：
  // - 询问卡片锚定到发起它的 ask_user 操作事件时刻（与对应工具步同一时刻）；
  // - 时间未知的历史条目（旧回答摘要）落到本轮已知的最后一个时刻，与时间轴末尾一致。
  // 秒 / 毫秒统一经 normalizeAt 归一，与工具步、模型 / 生图 / 技能事件共用同一条时间轴。
  nonToolStepSortAt(message, entry) {
    if (entry?.type === "question") {
      const operationId = entry.operationId || this.askUserOperationId(message);
      const activity = operationId
        ? (message.activity || []).find((event) => event.type === "operation" && event.operationId === operationId)
        : null;
      if (activity && Number.isFinite(Number(activity.at))) return normalizeAt(activity.at);
    }
    const last = (message.activity || []).reduce((max, event) => {
      const at = normalizeAt(event?.at);
      return at > max ? at : max;
    }, 0);
    return last || normalizeAt(message.executionStartedAt);
  }

  renderExecutionSteps(message) {
    const list = document.createElement("div");
    list.className = "agent-execution-steps";
    const seen = new Set();
    const legacyQuestion = message.question && ["waiting_user", "cancelled"].includes(message.status)
      ? { type: "question", content: message.content, question: message.question } : null;
    const questionIndex = (message.operations || []).reduce((found, operation, index) =>
      operation.tool === "ask_user" && operation.args?.question === message.question?.question ? index : found, -1);
    const entries = message.executionTimeline || [
      ...(message.operations || []).flatMap((operation, operationIndex) => [
        { type: "operation", operationIndex },
        ...(legacyQuestion && operationIndex === questionIndex ? [legacyQuestion] : []),
      ]),
      ...(message.userAnswer ? [{ type: "legacy_answer", answer: message.userAnswer }] : []),
      ...(legacyQuestion && questionIndex < 0 ? [legacyQuestion] : []),
    ];
    for (const entry of entries) {
      if (entry.type === "question") {
        const question = this.renderQuestion(message, entry);
        // 混排排序键：与所属操作同一时刻（见 nonToolStepSortAt）。
        question.dataset.sortAt = String(this.nonToolStepSortAt(message, entry));
        list.appendChild(question);
        continue;
      }
      if (entry.type === "legacy_answer") {
        const answer = document.createElement("div");
        answer.className = "agent-question agent-answer-summary";
        answer.dataset.sortAt = String(this.nonToolStepSortAt(message, entry));
        answer.textContent = `旧回答（所属轮次 / 时间未知）：\n${entry.answer}`;
        list.appendChild(answer);
        continue;
      }
      const operation = entry.operationId
        ? message.operations?.find((item) => item.operationId === entry.operationId)
        : message.operations?.[entry.operationIndex];
      if (!operation) continue;
      if (operation.operationId && seen.has(operation.operationId)) continue;
      if (operation.operationId) seen.add(operation.operationId);
      // 旧记录只按同工具匹配，重复同工具无法可靠关联时明确未知，绝不按列表下标猜测。
      const candidates = (message.results || []).filter((result) => operation.operationId
        ? result.operationId === operation.operationId : !result.operationId && result.tool === operation.tool);
      const uniqueOperation = operation.operationId || message.operations.filter((item) => !item.operationId && item.tool === operation.tool).length === 1;
      const result = uniqueOperation && candidates.length === 1 ? candidates[0] : null;
      const pending = operation.operationId && message.pendingSync?.find((entry) => entry.operation?.operationId === operation.operationId);
      const activity = (message.activity || []).find((event) => event.type === "operation" && event.operationId && event.operationId === operation.operationId);
      const running = !result && activity && message.status === "executing";
      const status = pending ? pending.phase === "save" ? "待保存" : "待回执"
        : result ? result.success === true ? "已完成" : result.success === false ? "失败" : "结果未确认"
          : running ? "执行中" : "结果未确认";
      const step = document.createElement("details");
      step.className = `agent-execution-step${pending || result?.success === false ? " is-unconfirmed" : ""}`;
      step.open = !!pending || result?.success !== true;
      // 混排排序键：优先用该步骤的活动事件时间（本地为毫秒、服务端为秒，统一归一化），
      // 缺失时回退到本轮执行开始时间。
      const sortAt = Number.isFinite(Number(activity?.at))
        ? normalizeAt(activity.at)
        : Number(message.executionStartedAt) || 0;
      step.dataset.sortAt = String(sortAt);
      const summary = document.createElement("summary");
      const elapsed = result?.elapsedMs ?? (running ? Date.now() - activity.at : null);
      summary.textContent = `${OPERATION_LABELS[operation.tool] || operation.tool} · ${status}${elapsed != null ? ` · ${(elapsed / 1000).toFixed(1)}s` : ""}`;
      if (operation.tool === "skill_read_file") {
        const page = result?.result;
        const range = result?.success === true && Number.isInteger(page?.offset) && Number.isInteger(page?.nextOffset)
          ? ` · 字符 [${page.offset}, ${page.nextOffset})${Number.isInteger(page.totalChars) ? ` / ${page.totalChars}` : ""}` : "";
        summary.textContent += ` · UTF8文本 · ${page?.path || operation.args?.path || "路径未知"}${range} · 版本：${page?.version || "未知"}`;
      }
      const icon = document.createElement("span");
      icon.className = "agent-execution-tool-icon";
      icon.innerHTML = sharedIcons["agent-tool"];
      summary.appendChild(icon);
      const detail = document.createElement("pre");
      detail.textContent = `${operation.tool}\n参数：${JSON.stringify(operation.args || {}, null, 2)}\n结果：${result ? JSON.stringify(result, null, 2) : "未确认"}`;
      step.append(summary, detail);
      list.appendChild(step);
    }
    return list;
  }

  executionElapsed(message) {
    const started = Number(message.executionStartedAt);
    if (!started) return "";
    return ` · ${((Date.now() - started) / 1000).toFixed(1)}s`;
  }

  startExecutionClock() {
    // [§5.5] 改为引用计数：多个并发任务共享一个计时器，只有当所有任务都结束时才停止
    this.executionClockRefs = (this.executionClockRefs || 0) + 1;
    if (this.executionClock) return;
    this.executionClock = setInterval(() => {
      this.messagesEl?.querySelectorAll(".agent-message-status[data-live='1'] span").forEach((span) => {
        const message = this.session()?.messages?.find(
          (item) => item.id === span.closest("[data-message-id]")?.dataset.messageId,
        );
        if (message) span.textContent = this.messageStatus(message);
      });
    }, 100);
  }

  stopExecutionClock() {
    // [§5.5] 引用计数递减，只有归零时才真正清除计时器（避免并发任务互相干扰）
    this.executionClockRefs = Math.max(0, (this.executionClockRefs || 0) - 1);
    if (this.executionClockRefs === 0) {
      clearInterval(this.executionClock);
      this.executionClock = 0;
    }
  }

  messageStatus(message) {
    if (message.status === "thinking") {
      const latest = [...(message.activity || [])].reverse().find((event) => event.jobId === message.agentJobId && ["model_attempt", "model_switch", "model_selected", "model_failed"].includes(event.type));
      return latest && ["model_attempt", "model_switch"].includes(latest.type)
        ? `正在调用 ${this.platformName(latest.platformId)} / ${latest.model} · 已等待 ${Math.max(0, Math.floor((Date.now() - latest.at * 1000) / 1000))}s`
        : latest?.type === "model_failed" ? "正在准备备用模型" : latest ? "正在处理模型结果" : "正在准备模型请求";
    }
    if (message.status === "sync_pending") return message.pendingSync?.some((entry) => entry.phase === "save") ? "结果待保存 · 不会重复执行" : "结果待回执 · 不会重复执行";
    if (message.status === "synced") return "结果已同步 · 等待继续";
    if (message.status === "responding") return "正在组织回复";
    if (message.status === "executing") {
      const base = `正在执行 ${message.currentOperationIndex || 1}/${message.currentOperationTotal || 1}${message.currentOperation ? ` · ${OPERATION_LABELS[message.currentOperation] || message.currentOperation}` : ""}`;
      // 生图进行中：追加「正在用 平台/模型 生图（第 n 张）」，不影响文本模型的 latest 判定。
      const imageEvent = [...(message.activity || [])].reverse().find((event) =>
        event.kind === "image" && ["image_model_attempt", "image_model_switch"].includes(event.type));
      const imageHint = imageEvent
        ? ` · 正在用 ${this.platformName(imageEvent.platformId)}/${imageEvent.model} 生图（第 ${(Number(imageEvent.index) || 0) + 1} 张）`
        : "";
      return `${base}${imageHint}${this.executionElapsed(message)}`;
    }
    if (message.status === "stopping") return `正在停止${this.executionElapsed(message)}`;
    if (message.status === "waiting_user") return "等待你的回答";
    return "";
  }

  hasCanvasOperations(message) {
    const tools = new Set([
      "canvas_get_state",
      "canvas_list_nodes",
      "canvas_get_node",
      "canvas_read_connections",
      "canvas_read_selection",
      "canvas_list_node_types",
      "create_node",
      "send_images_to_canvas",
      "update_node",
      "duplicate_nodes",
      "delete_nodes",
      "move_nodes",
      "resize_node",
      "connect_nodes",
      "disconnect_nodes",
      "layout_nodes",
      "focus_nodes",
      "run_text_generation",
      "run_image_generation",
      "retry_generation",
      "stop_generation",
    ]);
    const list =
      message.status === "pending"
        ? message.pendingOperations || []
        : message.operations || [];
    return list.some((item) => tools.has(item.tool));
  }

  renderAgentPlan(message) {
    const plan = document.createElement("details");
    plan.className = "agent-plan agent-run-plan";
    plan.open = true;
    const summary = document.createElement("summary");
    summary.textContent = "执行计划";
    plan.appendChild(summary);
    const list = document.createElement("ol");
    message.plan.forEach((step) => {
      const row = document.createElement("li");
      row.className = `is-${step.status || "pending"}`;
      row.textContent = `${step.status === "completed" ? "✓" : step.status === "running" ? "…" : step.status === "cancelled" ? "×" : "○"} ${step.title}`;
      list.appendChild(row);
    });
    plan.appendChild(list);
    return plan;
  }

  renderQuestion(message, record = null) {
    const snapshot = record?.question || message.question;
    const full = record?.fullQuestion || snapshot;
    const active = (!record?.id || record.id === message.activeQuestionId)
      && !record?.answerStatus && !!message.question && ["waiting_user", "cancelled"].includes(message.status);
    const answered = record?.answerStatus === "answered";
    const question = document.createElement(answered ? "details" : "div");
    question.className = `agent-question${answered ? " is-answered" : ""}`;
    const header = answered ? document.createElement("summary") : question;
    const body = answered ? document.createElement("div") : question;
    if (answered) {
      body.className = "agent-question-body";
      question.open = !record.collapsed;
      question.addEventListener("toggle", () => {
        if (Boolean(record.collapsed) === !question.open) return;
        record.collapsed = !question.open;
        this.persist();
      });
      question.appendChild(header);
    }
    if (record?.content && record.content !== (full.question || snapshot.question)) {
      const context = document.createElement("div");
      context.className = "agent-question-context";
      context.textContent = record.content;
      body.appendChild(context);
    }
    const title = document.createElement("strong");
    title.textContent = active && message.status === "cancelled" ? `已取消：${full.question || snapshot.question}` : full.question || snapshot.question;
    header.appendChild(title);
    if (record?.answerStatus || !active) {
      const label = document.createElement("span");
      label.className = `agent-question-label${answered ? " is-answered" : ""}`;
      label.textContent = record?.answerStatus === "answered" ? "已回答"
        : record?.answerStatus === "submitted" ? "已提交 · 等待确认"
          : record?.answerStatus === "unconfirmed" ? "回答未确认 · 请核对服务端状态" : "历史问题";
      header.appendChild(label);
      if (answered) {
        const arrow = document.createElement("span");
        arrow.className = "agent-question-chevron";
        arrow.setAttribute("aria-hidden", "true");
        header.appendChild(arrow);
      }
      if (record?.answerStatus && record.answerStatus !== "answered") question.dataset.unconfirmed = "1";
    }
    const options = document.createElement("div");
    options.className = "agent-question-options";
    const fullOptions = Array.isArray(full.options) ? full.options : snapshot.options || [];
    fullOptions.forEach((option, index) => {
      const answer = questionOptionText(option);
      const selectable = active && message.status !== "cancelled" && !!answer
        && (snapshot.options || []).some((value) => questionOptionText(value) === answer);
      const row = document.createElement(selectable ? "button" : "div");
      if (selectable) {
        row.type = "button";
        row.dataset.agentAction = "answer-question";
        row.dataset.messageId = message.id;
        row.dataset.answer = answer;
      }
      row.textContent = `${index + 1}. ${typeof option === "object" && option !== null ? JSON.stringify(option, null, 2) : String(option ?? "")}`;
      options.appendChild(row);
    });
    body.appendChild(options);
    if (!active) {
      if (record && Object.hasOwn(record, "answer")) {
        const answer = document.createElement("div");
        answer.className = "agent-question-answer";
        answer.textContent = `提交回答：\n${record.answer}`;
        body.appendChild(answer);
      }
      if (answered) question.appendChild(body);
      return question;
    }
    if (message.status === "cancelled") {
      const resume = document.createElement("button");
      resume.type = "button";
      resume.dataset.agentAction = "resume-question";
      resume.dataset.messageId = message.id;
      resume.textContent = "继续回答";
      question.appendChild(resume);
      return question;
    }
    if (snapshot.allowFreeform) {
      const form = document.createElement("form");
      form.className = "agent-question-form";
      const input = document.createElement("input");
      input.placeholder = "输入你的回答";
      input.setAttribute("aria-label", "输入你的回答");
      input.maxLength = 1000;
      const submit = document.createElement("button");
      submit.type = "submit";
      submit.textContent = "回答";
      form.append(input, submit);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void this.answerAgentQuestion(message, input.value.trim());
      });
      question.appendChild(form);
    }
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.dataset.agentAction = "cancel-question";
    cancel.dataset.messageId = message.id;
    cancel.textContent = "取消任务";
    cancel.className = "agent-question-cancel";
    question.appendChild(cancel);
    return question;
  }

  renderPlan(message) {
    const plan = document.createElement("details");
    plan.className = "agent-plan";
    if (message.status === "pending") plan.open = true;
    const success = (message.results || []).filter(
      (item) => item.success,
    ).length;
    const failed = (message.results || []).filter(
      (item) => !item.success,
    ).length;
    const summary = document.createElement("summary");
    summary.textContent =
      message.status === "pending"
        ? `等待执行 ${message.pendingOperations.length} 项操作`
        : `画布操作 ${success} 项成功${failed ? `，${failed} 项失败` : ""}`;
    plan.appendChild(summary);
    const list = document.createElement("ol");
    (message.status === "pending"
      ? message.pendingOperations
      : message.operations
    ).forEach((operation, index) => {
      const row = document.createElement("li");
      const result = operation.operationId ? message.results?.find((item) => item.operationId === operation.operationId) : null;
      const model = result?.model?.model ? ` · ${result.model.model}` : "";
      const elapsed = Number.isFinite(result?.elapsedMs)
        ? ` · ${(result.elapsedMs / 1000).toFixed(1)}s`
        : "";
      const partialFailed = result?.failed?.length
        ? ` · ${result.failed.length} 张失败`
        : "";
      row.textContent = `${OPERATION_LABELS[operation.tool] || operation.tool} · ${this.operationDetail(operation)}${model}${elapsed}${partialFailed}`;
      list.appendChild(row);
    });
    (message.results || [])
      .filter((result) => !result.success)
      .forEach((result) => {
        const row = document.createElement("li");
        row.className = "is-error";
        row.textContent = `${OPERATION_LABELS[result.tool] || result.tool}失败：${result.errorMessage || result.error?.message || result.error}`;
        list.appendChild(row);
      });
    plan.appendChild(list);
    if (message.status === "pending") {
      const actions = document.createElement("div");
      actions.className = "agent-plan-actions";
      actions.innerHTML =
        '<button type="button" data-agent-action="execute-plan">执行</button><button type="button" data-agent-action="cancel-plan">取消</button>';
      plan.appendChild(actions);
    }
    return plan;
  }

  operationDetail(operation) {
    const args = operation.args || {};
    if (operation.tool === "create_node")
      return `${args.type || "图片"}${args.text ? `：${text(args.text, 36)}` : args.prompt ? `：${text(args.prompt, 36)}` : ""}`;
    if (operation.tool === "generate_images")
      return text(args.prompt || args.text || "", 36);
    if (operation.tool === "send_images_to_canvas")
      return args.imageIds?.length ? `${args.imageIds.length} 张图片` : "最近生成的图片";
    if (operation.tool === "update_node") {
      const id = args.nodeId;
      const node = Number.isFinite(Number(id))
        ? this.state.nodeManager?.nodes.get(Number(id))
        : null;
      const key = Object.hasOwn(args.patch || {}, "text")
        ? "text"
        : Object.hasOwn(args.patch || {}, "prompt")
          ? "prompt"
          : "";
      if (node && key)
        return `#${id} · 原：${text(node.data?.[key], 28)} → 新：${text(args.patch[key], 28)}`;
    }
    const ids =
      args.nodeIds ||
      args.nodeId ||
      [args.fromNodeId, args.toNodeId].filter(Boolean);
    return Array.isArray(ids) ? ids.join("、") : String(ids || "");
  }

  renderAttachments() {
    this.attachmentsEl.replaceChildren(
      ...this.draftAttachments.map((attachment) => {
        const chip = document.createElement("span");
        chip.dataset.nodeId = String(attachment.nodeId);
        chip.title = this.attachmentSummary(attachment);
        if (attachment.imageUrls?.[0]) {
          const image = document.createElement("img");
          image.src = attachment.imageUrls[0];
          image.alt = "";
          chip.appendChild(image);
          const preview = document.createElement("img");
          preview.className = "agent-chip-preview";
          preview.src = attachment.imageUrls[0];
          preview.alt = "";
          chip.appendChild(preview);
        }
        chip.append(document.createTextNode(`${attachment.label}${attachment.imageUrls?.length > 1 ? ` · ${attachment.imageUrls.length}张` : ''}`));
        const remove = document.createElement("button");
        remove.type = "button";
        remove.dataset.agentAction = "remove-attachment";
        remove.setAttribute("aria-label", `移除${attachment.label}`);
        remove.textContent = "×";
        chip.appendChild(remove);
        return chip;
      }),
    );
    this.attachmentsEl.hidden = !this.draftAttachments.length;
    this.renderComposeNotice();
  }

  renderComposer() {
    this.renderComposeNotice();
    const busy = this.isBusy();
    const pending = this.hasPendingPlan();
    this.input.disabled = pending;
    this.sendButton.disabled = pending;
    this.sendButton.classList.toggle("is-stop", busy);
    this.sendButton.setAttribute(
      "aria-label",
      busy ? "停止" : pending ? "等待确认" : "发送",
    );
    const icon = document.createElement("span");
    icon.className = busy ? "agent-stop-glyph" : "agent-svg-icon";
    if (!busy) icon.innerHTML = this.state.nodeManager.inlineIcon('agent-send');
    icon.setAttribute("aria-hidden", "true");
    this.sendButton.replaceChildren(icon);
  }
}

Object.assign(AgentPanel.prototype, agentCanvasMethods);
