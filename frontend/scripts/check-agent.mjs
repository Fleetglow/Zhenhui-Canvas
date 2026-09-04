import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const frontend = readFileSync(join(here, "..", "src", "AgentPanel.js"), "utf8");
const main = readFileSync(join(here, "..", "src", "main.js"), "utf8");
const nodes = readFileSync(join(here, "..", "src", "NodeManager.js"), "utf8");
const html = readFileSync(join(here, "..", "canvas.html"), "utf8");
const backend = readFileSync(
  join(here, "..", "..", "backend", "main.py"),
  "utf8",
);

assert.match(html, /id="app-shell"[\s\S]*?id="canvas-workspace"[\s\S]*?data-action="toggle-agent"[\s\S]*?agent-icon-agent/);
assert.match(frontend, /getElementById\(["']app-shell["']\)\?\.appendChild\(root\)/);
assert.match(main, /agentSessions[\s\S]*?activeAgentSessionId/);
assert.match(main, /new AgentPanel\(state, svgIcons\)/);
assert.match(main, /function resizeCanvas\(\)[\s\S]*?backgroundColor[\s\S]*?renderer\.resize[\s\S]*?state\.app\.render\(\)/);
assert.match(main, /new ResizeObserver\(\(\) => resizeCanvas\(\)\)/);
assert.match(
  nodes,
  /send-to-agent[\s\S]*?attachNodes\(\[\.\.\.this\.selectedIds\]\)/,
);
assert.match(nodes, /async stopGeneration\(id\)[\s\S]*?method: 'DELETE'/);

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
  /agent-conversation-trigger[\s\S]*?agent-icon-new-chat[\s\S]*?agent-icon-sidebar/,
);
assert.match(
  frontend,
  /data-agent-action="upload"[\s\S]*?agent-icon-preferences[\s\S]*?agent-icon-send/,
);
assert.match(frontend, /addLocalImages\(files\)[\s\S]*?persistAsset/);
assert.match(frontend, /startResize\(event\)[\s\S]*?zhenhui-agent-panel-width/);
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
assert.match(frontend, /generateImages\(args, session\)/);
assert.match(frontend, /rewriteImageOperations\(operations, session\)/);
assert.match(frontend, /executionStartedAt[\s\S]*?正在执行/);
assert.match(frontend, /hasCanvasOperations\(message\)/);
assert.match(frontend, /agent-chip-preview/);
assert.match(frontend, /button.style.aspectRatio/);
assert.match(backend, /generate_images[\s\S]*?不要创建画布节点/);
assert.match(main, /draggingImage[\s\S]*?createPreviewDerivedNode\(agentImage, agentImage.meta \? 'split' : 'send'/);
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
  /messageStatus\(message\)[\s\S]*?正在思考[\s\S]*?正在组织回复/,
);
assert.match(
  frontend,
  /requiresConfirmation[\s\S]*?delete_nodes[\s\S]*?disconnect_nodes/,
);
assert.match(frontend, /beginHistoryBatch[\s\S]*?endHistoryBatch/);
assert.match(frontend, /attachmentBaselines[\s\S]*?assertFresh/);
assert.match(frontend, /单次最多创建/);
assert.match(backend, /@app\.post\("\/api\/agent\/chat\/jobs\/\{job_id\}"\)/);
assert.match(backend, /@app\.get\("\/api\/agent\/chat\/jobs\/\{job_id\}"\)/);
assert.match(backend, /@app\.delete\("\/api\/agent\/chat\/jobs\/\{job_id\}"\)/);
assert.match(backend, /agent-chat-tasks\.json/);
assert.match(backend, /request_agent_with_fallback[\s\S]*?fallbackTextModels/);
assert.match(backend, /@app\.post\("\/api\/agent\/chat"\)/);
assert.match(backend, /AGENT_TOOLS[\s\S]*?parse_agent_payload/);
assert.match(backend, /agentSessions: (?:List\[Dict|list\[dict)\[str, Any\]\]/);
assert.match(backend, /agent-tasks\.json/);
assert.match(
  backend,
  /restore_agent_chat_jobs[\s\S]*?status": "interrupted"[\s\S]*?不会自动重新执行/,
);
const chatRestore = backend.slice(
  backend.indexOf("async def restore_agent_chat_jobs"),
  backend.indexOf(
    '@app.post("/api/agent/chat/jobs',
    backend.indexOf("async def restore_agent_chat_jobs"),
  ),
);
assert.doesNotMatch(chatRestore, /asyncio\.create_task/);
assert.match(
  backend,
  /@asynccontextmanager[\s\S]*?lifespan[\s\S]*?restore_generation_jobs/,
);
assert.match(
  backend,
  /@app\.delete\("\/api\/generate\/image\/jobs\/\{job_id\}"\)/,
);

console.log(
  "agent panel, canvas tools, sessions, and durable generation jobs are wired",
);
