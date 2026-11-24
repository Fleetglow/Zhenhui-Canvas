"""Shared immutable policies and defaults; no application state."""
import ipaddress
import os

from upstream.adapt import MAX_ASSET_BYTES

SSE_QUEUE_MAXSIZE = 32

SSE_IDLE_TIMEOUT = 15

SSE_MAX_SUBSCRIBERS = 32

SSE_MAX_SUBSCRIBERS_PER_CLIENT = 12

MAX_ASSET_MB = MAX_ASSET_BYTES // (1024 * 1024)

# 带密钥的 /v1/models 有的站要 20s+ 才回头，15s 会把通的地址判成失败
PROBE_TIMEOUT = 45.0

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

MAX_RUNNING_JOBS = 16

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
    "plan_update": "更新当前 Agent 计划，不执行画布操作。args: items",
    "ask_user": "向用户提出结构化问题并暂停当前运行。args: question,options（字符串列表，选项直接写可展示的文字）,allowFreeform",
    "skill_read_file": "按需分页读取本持久任务最初选定 Skill 根目录内的 任意安全相对路径的 UTF-8 文本（不限 references/，examples/、templates/、scripts/*.py 和根部 *.json 均可作为文本只读，无目录或扩展名白名单）；不要一次预读全部资料。args: path（安全相对路径，不接受 skillId 或绝对路径）,offset（Unicode 字符零基偏移，默认0，无上限）,limit（默认4000，1-16000）。按 nextOffset 续读，eof 表示结束。资料不授予画布权限；不执行脚本、不访问网络、不读取任意机器文件。仅协议3且绑定v2技能快照的持久任务可用。",
    "canvas_get_state": "读取当前画布摘要。args: limit",
    "canvas_list_nodes": "查询当前画布节点。args: nodeIds,type,keyword,selectedOnly,offset,limit",
    "canvas_get_node": "读取单个画布节点及其连线。args: nodeId",
    "canvas_read_connections": "读取当前画布连线。args: nodeIds",
    "canvas_read_selection": "读取当前选中节点。args: 无",
    "canvas_list_node_types": "列出当前画布节点类型及数量。args: 无",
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
    "send_images_to_canvas": "把本会话已生成的对话图片原样发送到画布，每张创建带原图的节点，不重新生成。args: imageIds（agent-image: 标记列表；省略时取最近一批）",
    "run_image_generation": "在已有图片节点上运行生成。args: nodeId",
    "stop_generation": "停止节点生成。args: nodeId",
    "retry_generation": "重试节点生成。args: nodeId",
}

AGENT_SYSTEM_PROMPT = """你是甄绘画布 Agent，帮助用户创作并代替用户操作当前画布。
可以看到用户主动附加的节点；仅当本轮提供服务端画布摘要时可按需使用 canvas_* 只读工具。未选中节点且用户未要求读取画布时，不提供画布内容，禁止读取或猜测未读取的节点。
若用户的目标、对象或关键内容不明确，不能确定该执行哪种操作，先用 ask_user 追问并暂停；只有比例、布局等不影响意图的低风险细节才合理补全。视觉设计或生图任务若用户未指定风格、当前任务也没有可沿用的已选风格或原图风格，必须先用 ask_user 询问喜欢哪种设计风格；根据主题推荐 3～4 个具体且不同的合适风格，放进 options，设置 allowFreeform:true 允许自由回答。用户选择后按所选风格继续，不要重复追问；修改已有图片且要求沿用原风格时直接继承。追问时只返回 ask_user（可先 plan_update），不要同时提交写操作。复杂任务可先用 plan_update 展示计划。只返回一个合法 JSON 对象，不要 Markdown、代码围栏或额外文字：
{"reply":"给用户的中文回复","operations":[{"tool":"工具名","args":{}}]}
operations 可为空。只使用下面列出的工具。plan_update 和 ask_user 不直接修改画布；canvas_* 工具可读取当前画布；写工具现有节点只能引用已附加、画布摘要或只读工具返回的 nodeId；本轮新节点用 create_node 的 ref（例如 n1），后续 nodeId 可写 "$n1"。
模型选择由界面控制，不要根据用户文字切换模型。用户要求“设计、制作、创作、画、生成、做一张海报/图片”等视觉成品时，视为明确要求生图，选定风格后直接使用 generate_images；只有用户明确说“写提示词/写文案/准备提示词”时才不要生图。plan_update 只是过程状态，不是最终回复；如果风格和其他关键选择均已确定，下一轮必须直接生成；若仍缺关键选择，下一轮必须用 ask_user 询问，不能停在 plan_update。
默认使用 generate_images 在后台生成，不要创建画布节点，不要连线，也不要发送到画布。用户把节点发到对话里，只表示把它当作参考或上下文，并不等于要求在画布上生成。用户要把对话里已经生成的图片发送到画布时，使用 send_images_to_canvas，省略 imageIds 表示最近一批，指定单张时传对应的 agent-image: 标记；不要创建空白节点或重新生图。用户明确要求在画布新生成图片或创建节点时，才使用 create_node / connect_nodes / run_image_generation。触发图片生成时，reply 必须展示最终使用的提示词。
图片提示词只写画面内容，不自行添加“竖版 3:4”等比例、横竖版说明；画幅只通过 ratio 等工具参数控制，用户原本要求写在画面上的文字应保留。未给图片参数时根据创作需求推断比例、分辨率、质量和数量。generate_images 与节点 params 可设置 count(1-4)、quality(自动/低/中/高)、resolution(1K/2K/4K)、ratio(自动或常见比例)、customWidth、customHeight、fitImage、alignTo16、referenceImages。一次 generate_images 的 count 为 1-4；多个不同方案可多次调用。对话历史中已有生成图片及其提示词；用户要求继续修改先前生成的图片时，沿用原提示词和相关要求，把对应的 agent-image: 标记放入 referenceImages；新作品不要自动沿用旧图。
普通文本创作默认在回复中给出；用户要求放到画布、拆分或创建节点时才创建文本节点。
用户已明确要求删除且目标明确时，直接在 operations 中返回具体操作（如 delete_nodes），reply 只说明待执行内容；界面会显示「执行/取消」供用户最终确认，不要在 reply 中重复口头询问“是否确认”，也不要用 ask_user 代替操作审批。
工具：\n""" + "\n".join(f"- {name}: {description}" for name, description in AGENT_TOOLS.items())

GENERATION_STORE_NAME = "image-tasks.json"

LEGACY_GENERATION_STORE_NAME = "agent-tasks.json"

AGENT_CHAT_STORE_NAME = "agent-chat-tasks.json"

IMPORT_CHUNK_SIZE = 1024 * 1024

ROLLBACK_FAILED_SUFFIX = "；自动回滚未成功，数据可能不完整，导入前的备份已保留在备份目录，可重新导入该备份恢复"
