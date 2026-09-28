// [7.1 门禁升级] 本脚本原来全部是源码文本正则断言。Agent 面板里有一批纯决策逻辑
// （危险操作确认、状态文案、模型回退顺序、"生成图片"操作改写），这些改为 import
// AgentPanel 后**真跑**——文本断言只看"方法体里有没有 delete_nodes 这个词"，
// 把确认逻辑改成永远返回 false 只要那个词还在就会假绿。
//
// 仍保留文本断言的部分是本质约束：AgentPanel 的 DOM 渲染、main.js（Node 下不可 import）、
// EventRouter 的事件绑定，以及后端 Python 路由（跨语言，只能文本对照）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { AgentPanel } from "../src/AgentPanel.js";

const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// 行为面：危险操作确认
// ---------------------------------------------------------------------------
const panel = Object.create(AgentPanel.prototype);
panel.activeAttachments = () => [];

assert.equal(panel.requiresConfirmation({ tool: "delete_nodes" }), true, "deleting nodes must require confirmation");
assert.equal(panel.requiresConfirmation({ tool: "disconnect_nodes" }), true, "disconnecting nodes must require confirmation");
assert.equal(panel.requiresConfirmation({ tool: "create_node" }), false, "creating a node must not require confirmation");
assert.equal(
  panel.requiresConfirmation({ tool: "update_node", args: { nodeId: 1, patch: { prompt: "x" } } }),
  false,
  "editing an existing node's prompt must not require confirmation",
);
assert.equal(
  panel.requiresConfirmation({ tool: "update_node", args: { nodeId: 1, patch: { text: "x" } } }),
  false,
  "editing an existing node's text must not require confirmation",
);
assert.equal(
  panel.requiresConfirmation({ tool: "update_node", args: { nodeId: "$1", patch: { prompt: "x" } } }),
  false,
  "editing a node created in the same plan must not require confirmation",
);
assert.equal(
  panel.requiresConfirmation({ tool: "update_node", args: { nodeId: 1, patch: { x: 10 } } }),
  false,
  "moving a node must not require confirmation",
);
assert.equal(panel.requiresConfirmation(null), false, "a missing operation must not require confirmation");

// ---------------------------------------------------------------------------
// 行为面：状态文案
// ---------------------------------------------------------------------------
panel.executionElapsed = () => "";
assert.equal(panel.messageStatus({ status: "thinking" }), "正在准备模型请求", "thinking must describe itself");
assert.equal(panel.messageStatus({ status: "responding" }), "正在组织回复", "responding must describe itself");
assert.equal(panel.messageStatus({ status: "complete" }), "", "a finished message must not show a live status");
assert.match(
  panel.messageStatus({ status: "executing", currentOperationIndex: 2, currentOperationTotal: 5, currentOperation: "create_node" }),
  /正在执行 2\/5 · 创建节点/,
  "an executing message must name the current operation",
);
assert.equal(panel.hasCanvasOperations({ status: "complete", operations: [{ tool: "create_node" }] }), true, "canvas operations must be detected");
assert.equal(panel.hasCanvasOperations({ status: "complete", operations: [{ tool: "generate_images" }] }), false, "image generation alone is not a canvas operation");
assert.equal(panel.hasCanvasOperations({ status: "pending", pendingOperations: [{ tool: "delete_nodes" }] }), true, "pending operations must be checked too");

// ---------------------------------------------------------------------------
// 行为面：模型回退顺序 —— 首选模型必须排在最前，且不重复
// ---------------------------------------------------------------------------
panel.apiSettings = {
  activePlatformId: "p1",
  platforms: [
    { id: "p1", name: "平台一", imageModels: ["img-a", "img-b"], textModels: ["text-a"] },
    { id: "p2", name: "平台二", imageModels: ["img-c"], textModels: [] },
  ],
};
panel.persistedPlatformIds = new Set(["p1", "p2"]);
panel.settings = { imagePlatformId: "p2", imageModel: "img-c", autoModel: true };
const ordered = panel.orderedModels("image");
assert.deepEqual(ordered.map((item) => item.model), ["img-c", "img-a", "img-b"], "the preferred model must come first, then the fallbacks");
assert.equal(new Set(ordered.map((item) => item.model)).size, ordered.length, "models must not be duplicated");

panel.settings.autoModel = false;
assert.deepEqual(panel.orderedModels("image").map((item) => item.model), ["img-c"], "with auto model off there must be no fallback");

// ---------------------------------------------------------------------------
// 行为面：未要求上画布时，"建节点再生成"必须被改写成一次 generate_images
// ---------------------------------------------------------------------------
panel.settings.autoModel = true;
panel.activeAttachments = () => [{ nodeId: 1, imageUrls: ["/attached.png"] }];
const session = { messages: [{ content: "帮我生成一张猫" }, { content: "好的" }] };
const rewritten = panel.rewriteImageOperations(
  [
    { tool: "create_node", args: { type: "image-generation", ref: "$1", params: { prompt: "一只猫" } } },
    { tool: "run_image_generation", args: { nodeId: "$1" } },
    { tool: "connect_nodes", args: { fromNodeId: "$1", toNodeId: 2 } },
  ],
  session,
);
assert.equal(rewritten.length, 1, "creating a node only to generate must collapse into one operation");
assert.equal(rewritten[0].tool, "generate_images", "the collapsed operation must generate images directly");
assert.equal(rewritten[0].args.prompt, "一只猫", "the prompt must survive the rewrite");
assert.ok(rewritten[0].args.referenceImages.includes("/attached.png"), "attached images must become reference images");

// 明确说"放到画布"时必须保持原样
const canvasSession = { messages: [{ content: "放到画布上" }] };
const kept = panel.rewriteImageOperations(
  [{ tool: "create_node", args: { type: "image-generation", ref: "$1" } }],
  canvasSession,
);
assert.equal(kept[0].tool, "create_node", "an explicit canvas request must not be rewritten");

// ---------------------------------------------------------------------------
// 结构面：DOM 渲染 / 事件绑定 / 后端路由仍用文本断言
// ---------------------------------------------------------------------------

const frontend = readFileSync(join(here, "..", "src", "AgentPanel.js"), "utf8");
const main = readFileSync(join(here, "..", "src", "main.js"), "utf8");
const nodes = readFileSync(join(here, "..", "src", "NodeManager.js"), "utf8");
// [R8-stale] stopGeneration 断言目标已从 NodeManager.js 迁至 GenerationController.js：
// NodeManager.stopGeneration 现为委托壳（NodeManager.js:2791-2797，转调
// generationController.stopGeneration），真正向 /api/generate/image/jobs 发 DELETE
// 的实现下沉到 GenerationController.stopGeneration（GenerationController.js:215-222）。
const generationController = readFileSync(join(here, "..", "src", "GenerationController.js"), "utf8");
// [R8-stale] ResizeObserver 断言的目标已从 main.js 迁至 EventRouter.js（统一事件绑定），
// 见 EventRouter.js:240 的 new ResizeObserver(() => this.callbacks.resizeCanvas())。
const eventRouter = readFileSync(join(here, "..", "src", "EventRouter.js"), "utf8");
const html = readFileSync(join(here, "..", "canvas.html"), "utf8");
const backend = readFileSync(
  join(here, "..", "..", "backend", "main.py"),
  "utf8",
);
// [7.2] 工具文案和任务文件名在 constants.py；恢复/回退在 services/jobs.py；
// parse_agent_payload 在 services/upstream.py；lifespan 在 lifecycle.py。main.py 只留装配。
const backendConstants = readFileSync(join(here, "..", "..", "backend", "constants.py"), "utf8");
const backendJobs = readFileSync(join(here, "..", "..", "backend", "services", "jobs.py"), "utf8");
const backendUpstream = readFileSync(join(here, "..", "..", "backend", "services", "upstream.py"), "utf8");
const backendLifecycle = readFileSync(join(here, "..", "..", "backend", "lifecycle.py"), "utf8");
// [R8-stale] agentSessions 类型注解已从 main.py 迁至 models/schemas.py
// （Pydantic 模型抽离，schemas.py:97），断言目标随之迁移。
const backendSchemas = readFileSync(
  join(here, "..", "..", "backend", "models", "schemas.py"),
  "utf8",
);
// [R8-stale] agent / generation 的 job 路由早已从 main.py 迁到 api/ 下
// （main.py 里只剩说明性注释，注释掉的旧签名已在 R-38 中删除），断言目标随之迁移。
const backendAgentRoutes = readFileSync(
  join(here, "..", "..", "backend", "api", "agent.py"),
  "utf8",
);
const backendGenerationRoutes = readFileSync(
  join(here, "..", "..", "backend", "api", "generation.py"),
  "utf8",
);
// [R-36] job 三件套已抽到 api/job_routes.py 的工厂，两个模块只保留差异配置
const backendJobRoutes = readFileSync(
  join(here, "..", "..", "backend", "api", "job_routes.py"),
  "utf8",
);

assert.match(html, /id="app-shell"[\s\S]*?id="canvas-workspace"[\s\S]*?data-action="toggle-agent"[\s\S]*?(?:agent-icon-agent|data-icon="agent")/);
assert.match(frontend, /getElementById\(["']app-shell["']\)\?\.appendChild\(root\)/);
assert.match(main, /agentSessions[\s\S]*?activeAgentSessionId/);
assert.match(main, /new AgentPanel\(state, svgIcons\)/);
assert.match(main, /function resizeCanvas\(\)[\s\S]*?backgroundColor[\s\S]*?renderer\.resize[\s\S]*?state\.app\.render\(\)/);
// [R8-stale] 原断言 `main.js 内 new ResizeObserver(() => resizeCanvas())` 已过期：
// ResizeObserver 已迁入 EventRouter 统一事件绑定（EventRouter.js:240，经
// this.callbacks.resizeCanvas 回调 main.js:1653 的 resizeCanvas），意图不变。
assert.match(eventRouter, /new ResizeObserver\(\(\) => this\.callbacks\.resizeCanvas\(\)\)/);
assert.match(
  nodes,
  /send-to-agent[\s\S]*?attachNodes\(\[\.\.\.this\.selectedIds\]\)/,
);
// [R8-stale] 原断言"NodeManager 内 async stopGeneration(id) 带 method: 'DELETE'"已过期：
// 实现下沉至 GenerationController（意图不变：停止生成须对 job API 发 DELETE）。
assert.match(generationController, /async stopGeneration\(id\)[\s\S]*?method: 'DELETE'/);

for (const tool of [
  "create_node",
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
  "generate_images",
  "run_image_generation",
  "stop_generation",
  "retry_generation",
])
  assert.match(frontend, new RegExp(`case '${tool}'|case "${tool}"`));

assert.match(frontend, /agentJobId:\s*uid\(["']agent-job["']\)[\s\S]*?pollAgentJob/);
assert.match(
  frontend,
  /agent-conversation-trigger[\s\S]*?agent-new-chat[\s\S]*?agent-sidebar/,
);
assert.match(
  frontend,
  /data-agent-action="upload"[\s\S]*?agent-preferences[\s\S]*?agent-send/,
);
assert.match(frontend, /addLocalImages\(files\)[\s\S]*?persistAsset/);
// [R-39] 面板宽度键已收拢到 storageKeys.js，断言随之改为引用形式
assert.match(frontend, /startResize\(event\)[\s\S]*?STORAGE_KEYS\.agentPanelWidth/);
assert.match(
  frontend,
  /agent-session-menu, \.agent-conversation-trigger[\s\S]*?closeSessionMenu\(\)/,
);
assert.match(
  frontend,
  /createSession\(\)[\s\S]*?draftNewSession = true[\s\S]*?commitDraftSession\(\)/,
);
assert.match(
  frontend,
  /openGenerationResult[\s\S]*?openPreviewImage/,
);
assert.match(frontend, /generateImages\(args, session(?:, modelOverride)?\)/);
assert.match(frontend, /rewriteImageOperations\(operations, session\)/);
assert.match(frontend, /executionStartedAt[\s\S]*?正在执行/);
assert.match(frontend, /hasCanvasOperations\(message\)/);
assert.match(frontend, /agent-chip-preview/);
assert.match(frontend, /button.style.aspectRatio/);
assert.match(backendConstants, /generate_images[\s\S]*?不要创建画布节点/);
// [R8-stale] 原断言锚定 main.js 内 draggingImage + createPreviewDerivedNode(agentImage, ...)。
// 拖放处理已统一迁入 EventRouter（与 ResizeObserver 同因，EventRouter.js:216-227）：
// agentImage 取自 this.state.agentPanel?.draggingImage。意图不变：Agent 图拖入画布时
// 按 meta 有无派生 split/send 预览节点。
assert.match(eventRouter, /draggingImage[\s\S]*?createPreviewDerivedNode\(agentImage, agentImage\.meta \? 'split' : 'send'/);
assert.match(nodes, /measureImageSize\(image\.url/);
assert.match(nodes, /mode === 'split'/);
assert.match(frontend, /fallbackTextModels[\s\S]*?orderedModels\(["']image["']\)/);
assert.match(frontend, /resumeAgentChatTask[\s\S]*?applyAgentPayload/);
assert.match(
  frontend,
  /\/api\/agent\/chat\/jobs\/\$\{encodeURIComponent\(message\.agentJobId\)\}/,
);
assert.match(frontend, /status:\s*["']thinking["'][\s\S]*?status = ["']responding["']/);
assert.match(frontend, /message\.completion[\s\S]*?已完成任务/);
assert.match(frontend, /任务已停止/);
assert.match(
  frontend,
  /messageStatus\(message\)[\s\S]*?正在准备模型请求[\s\S]*?正在组织回复/,
);
assert.match(
  frontend,
  /requiresConfirmation[\s\S]*?delete_nodes[\s\S]*?disconnect_nodes/,
);
assert.match(frontend, /beginHistoryBatch[\s\S]*?endHistoryBatch/);
assert.match(frontend, /attachmentBaselines[\s\S]*?assertFresh/);
assert.match(frontend, /单次最多创建/);
// [R-38] 完整 URL = APIRouter(prefix) + 装饰器子路径 + include_router 的附加前缀，
// 只断言装饰器子路径会让「前缀漂移」（改 prefix / 给 include_router 加 prefix）漏网，
// 而那正是本脚本最初要防的东西。三段都要锚定。
assert.match(backendAgentRoutes, /APIRouter\(prefix="\/api\/agent"/);
assert.match(backendGenerationRoutes, /APIRouter\(prefix="\/api\/generate\/image"/);
assert.match(backend, /include_router\(agent\.router\)/);
assert.match(backend, /include_router\(generation\.router\)/);
// 路由实现在工厂里（三件套共用一份实现）
assert.match(backendJobRoutes, /@router\.post\(f"\{spec\.jobs_path\}\/\{\{job_id\}\}"\)/);
assert.match(backendJobRoutes, /@router\.get\(f"\{spec\.jobs_path\}\/\{\{job_id\}\}"\)/);
assert.match(backendJobRoutes, /@router\.delete\(f"\{spec\.jobs_path\}\/\{\{job_id\}\}"\)/);
// 差异配置：Agent 的 job 子路径必须是 /chat/jobs（改错就等于把路由挪走了）
assert.match(backendAgentRoutes, /jobs_path="\/chat\/jobs"/);
assert.match(backendConstants, /agent-chat-tasks\.json/);
assert.match(backendJobs, /request_agent_with_fallback[\s\S]*?fallbackTextModels/);
// [R8-stale] /api/agent/chat 路由已迁至 api/agent.py（main.py 只剩注释且旧签名已在 R-38 删除）
assert.match(backendAgentRoutes, /@router\.post\("\/chat"\)/);
assert.match(backendUpstream, /AGENT_TOOLS[\s\S]*?parse_agent_payload/);
// [R8-stale] 原断言锚定 main.py 内 agentSessions 类型注解已过期：模型注解迁至
// models/schemas.py:97（agentSessions: List[Dict[str, Any]]，Pydantic 字段抽离）。
assert.match(backendSchemas, /agentSessions: (?:List\[Dict|list\[dict)\[str, Any\]\]/);
// [R-37] 图片生成任务文件已改名 image-tasks.json，旧名仅作为兼容常量保留
assert.match(backendConstants, /GENERATION_STORE_NAME = "image-tasks\.json"/);
assert.match(backendConstants, /LEGACY_GENERATION_STORE_NAME = "agent-tasks\.json"/);
assert.match(
  backendJobs,
  /restore_agent_chat_jobs[\s\S]*?status": "interrupted"[\s\S]*?(?:不会自动重新执行|请检查画布后重新发起任务)/,
);
// 先确认起点存在：找不到时 indexOf 返回 -1，后续切片会得到空串，
// doesNotMatch("") 恒成立 —— 守卫在目标消失时反而变绿，比断言失败更难发现。
const chatRestoreStart = backendJobs.indexOf("async def restore_agent_chat_jobs");
assert.notEqual(chatRestoreStart, -1, "未找到 restore_agent_chat_jobs");
// 方法在类里。终点取下一个同缩进 def，避免把后面的 create_task 扫进来。
const chatRestoreEnd = (() => {
  const rest = backendJobs.slice(chatRestoreStart + 1);
  const match = rest.match(/\n {4}(?:async )?def /);
  return match ? chatRestoreStart + 1 + match.index : -1;
})();
const chatRestore =
  chatRestoreEnd === -1
    ? backendJobs.slice(chatRestoreStart)
    : backendJobs.slice(chatRestoreStart, chatRestoreEnd);
assert.doesNotMatch(chatRestore, /asyncio\.create_task/);
assert.match(
  backendLifecycle,
  /@asynccontextmanager[\s\S]*?lifespan[\s\S]*?restore_generation_jobs/,
);
assert.match(
  backendGenerationRoutes,
  /jobs_path="\/jobs"/,
);

console.log(
  "agent panel, canvas tools, sessions, and durable generation jobs are wired",
);
