"""Shared immutable policies and defaults; no application state."""
import ipaddress
import os

from upstream.adapt import MAX_ASSET_BYTES

SSE_QUEUE_MAXSIZE = 32

SSE_IDLE_TIMEOUT = 15

SSE_MAX_SUBSCRIBERS = 32

SSE_MAX_SUBSCRIBERS_PER_CLIENT = 12

MAX_ASSET_MB = MAX_ASSET_BYTES // (1024 * 1024)

PROBE_TIMEOUT = 15.0

_DEFAULT_MAX_IMPORT_BYTES = 10 * 1024 ** 3
try:
    MAX_IMPORT_BYTES = int(os.environ.get("ZHC_MAX_IMPORT_GIB", "10")) * 1024 ** 3
except ValueError:
    MAX_IMPORT_BYTES = _DEFAULT_MAX_IMPORT_BYTES
if MAX_IMPORT_BYTES <= 0:
    MAX_IMPORT_BYTES = _DEFAULT_MAX_IMPORT_BYTES

MAX_IMPORT_RATIO = 100

MAX_IMPORT_MEMBERS = 10000

MAX_IMPORT_META_BYTES = 16 * 1024 * 1024

MAX_RUNNING_JOBS = 8

MULTI_IMAGE_OUTPUT_INSTRUCTION = "多图默认输出格式（仅在用户没有指定冲突格式时生效）：按图片顺序分别描述，每张图片单独输出一段，段落之间空一行；不要合并成一段，不要输出共同总结，不加标题、编号或解释。如果用户提示词明确要求其他输出格式，优先遵循用户提示词。"

GENERATION_TIMEOUT = 1800

GENERATION_JOB_TTL = 24 * 60 * 60

AGENT_CHAT_JOB_TTL = 24 * 60 * 60

POLL_INTERVAL = 5

INITIAL_POLL_DELAY = 10

POLL_MAX_ERRORS = 3

_BLOCKED_OUTBOUND_NETWORKS = (
    ipaddress.ip_network("169.254.0.0/16"),   # 链路本地，含云元数据 169.254.169.254
    ipaddress.ip_network("10.0.0.0/8"),       # RFC1918
    ipaddress.ip_network("172.16.0.0/12"),    # RFC1918
    ipaddress.ip_network("192.168.0.0/16"),   # RFC1918
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),    # CGNAT
    ipaddress.ip_network("fe80::/10"),        # IPv6 链路本地
    ipaddress.ip_network("fc00::/7"),         # IPv6 唯一本地
)

_BLOCKED_OUTBOUND_SUFFIXES = (".local", ".internal", ".localhost")

_ALLOWED_ORIGINS = {
    "http://127.0.0.1:3004",
    "http://localhost:3004",
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:8000",
    "http://localhost:8000",
}

AGENT_TOOLS = {
    "create_node": "创建文本、图片生成或预览节点。args: ref,type,text,prompt,params",
    "update_node": "修改已附加或本轮创建的节点。args: nodeId,patch",
    "duplicate_nodes": "复制节点。args: nodeIds",
    "delete_nodes": "删除节点。args: nodeIds",
    "move_nodes": "移动节点。args: nodeIds,x,y 或 dx,dy",
    "resize_node": "调整节点尺寸。args: nodeId,width,height",
    "connect_nodes": "创建连线。args: fromNodeId,toNodeId",
    "disconnect_nodes": "删除连线。args: fromNodeId,toNodeId",
    "layout_nodes": "布局节点。args: nodeIds,action(left/right/top/bottom/center-x/center-y/distribute-x/distribute-y/arrange)",
    "focus_nodes": "聚焦节点。args: nodeIds",
    "run_text_generation": "运行文本节点。args: nodeId",
    "generate_images": "后台生成图片，不创建画布节点，结果只出现在对话里。args: prompt,count,quality,resolution,ratio,customWidth,customHeight,referenceImages",
    "run_image_generation": "在已有图片节点上运行生成。args: nodeId",
    "stop_generation": "停止节点生成。args: nodeId",
    "retry_generation": "重试节点生成。args: nodeId",
}

AGENT_SYSTEM_PROMPT = """你是甄绘画布 Agent，帮助用户创作并代替用户操作当前画布。
你只能看到用户消息和用户主动附加到对话的节点，绝不能假装看到了其他画布内容。
只返回一个合法 JSON 对象，不要 Markdown、代码围栏或额外文字：
{"reply":"给用户的中文回复","operations":[{"tool":"工具名","args":{}}]}
operations 可为空。只使用下面列出的工具。现有节点只能引用附件中的 nodeId；本轮新节点用 create_node 的 ref（例如 n1），后续 nodeId 可写 "$n1"。
模型选择由界面控制，不要根据用户文字切换模型。用户明确说“生成/画出来”才运行图片生成；只说准备提示词时不要运行。
默认使用 generate_images 在后台生成，不要创建画布节点，不要连线，也不要发送到画布。用户把节点发到对话里，只表示把它当作参考或上下文，并不等于要求在画布上生成。只有用户明确说放到画布、创建节点、或在这个节点上生成时，才使用 create_node / connect_nodes / run_image_generation。触发图片生成时，reply 必须展示最终使用的提示词。
未给图片参数时根据创作需求推断比例、分辨率、质量和数量。generate_images 与节点 params 可设置 count(1-4)、quality(自动/低/中/高)、resolution(1K/2K/4K)、ratio(自动或常见比例)、customWidth、customHeight、fitImage、alignTo16、referenceImages。一次 generate_images 的 count 为 1-4；多个不同方案可多次调用。
普通文本创作默认在回复中给出；用户要求放到画布、拆分或创建节点时才创建文本节点。
不明确的低风险细节可合理补全；删除、覆盖或目标不明确时先在 reply 中追问并返回空 operations。
工具：\n""" + "\n".join(f"- {name}: {description}" for name, description in AGENT_TOOLS.items())

GENERATION_STORE_NAME = "image-tasks.json"

LEGACY_GENERATION_STORE_NAME = "agent-tasks.json"

AGENT_CHAT_STORE_NAME = "agent-chat-tasks.json"

IMPORT_CHUNK_SIZE = 1024 * 1024

ROLLBACK_FAILED_SUFFIX = "；自动回滚未成功，数据可能不完整，导入前的备份已保留在备份目录，可重新导入该备份恢复"
