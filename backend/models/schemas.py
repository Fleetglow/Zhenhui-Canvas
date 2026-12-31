"""Pydantic 数据模型"""
import math
import json

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from typing import Annotated, Any, Dict, Literal, Optional, List, Union

from utils.file_utils import is_safe_basename

# 与 frontend/src/constants.js 保持一致；超限由入口明确报错，不静默截断。
MAX_REFERENCE_IMAGES = 32

# [D-13] 提示词长度上限。此前 prompt 完全没有长度约束：超长文本会原样转发给上游
# （上游普遍有自己的截断/计费口径，容易被放大成意料外的开销），也会让落盘的
# project.json / image-tasks.json 体积失控。
# 取 20000 是**防滥用而非防合法输入**的量级：正常创作提示词远小于此。
# 注意：不为 ImageGenerateRequest 加 min_length —— 「只给参考图、不写提示词」的
# 图生图/编辑场景 prompt 为空是合法用法，强制非空会误伤。
MAX_PROMPT_LENGTH = 20000

# [D-14] 项目规模与视口的上限。
#
# 取值原则是**防滥用、不防合法数据**：正常画布远小于这些量级，超出基本可判定为
# 损坏或被构造的 payload。设得过紧会把用户已有的合法项目挡在门外（导入/加载直接 422），
# 那比缺少约束更糟，所以这里刻意留了很大余量。
MAX_PROJECT_NODES = 10000
MAX_PROJECT_CONNECTIONS = 20000
MAX_VIEWPORT_COORDINATE = 1_000_000_000
MAX_VIEWPORT_SCALE = 100


class TaskSource(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projectId: Optional[str] = None
    conversationId: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{32}$")

    @model_validator(mode="after")
    def exclusive_source(self):
        if self.projectId and self.conversationId:
            raise ValueError("画布与独立会话不能同时作为任务来源")
        return self


class ImageGenerateRequest(TaskSource):
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    prompt: str = Field(default="", max_length=MAX_PROMPT_LENGTH)
    count: int = Field(default=1, ge=1, le=4)
    width: int = Field(default=1024, ge=16, le=8192)
    height: int = Field(default=1024, ge=16, le=8192)
    quality: str = "自动"
    background: Optional[str] = Field(default=None, pattern=r"^(opaque|transparent)$")
    mask: Optional[str] = None
    layerOutput: Optional[Literal['foreground', 'background']] = None
    size: Optional[str] = Field(default=None, pattern=r"^auto$")
    # R-08：限制参考图数量，避免畸形请求用超长数组拖垮处理；
    # 远程 http(s) URL 在 convert_reference_to_data_url 中直接拒绝（见 backend/main.py）。
    referenceImages: List[str] = Field(default_factory=list, max_length=MAX_REFERENCE_IMAGES)


class TextGenerateRequest(TaskSource):
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    prompt: str = Field(min_length=1, max_length=MAX_PROMPT_LENGTH)
    imageUrls: Optional[List[str]] = Field(default=None, max_length=MAX_REFERENCE_IMAGES)


class TranslateOptimizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: str = Field(pattern="^(translate|optimize)$")
    # [D-13] 与 prompt 同源的风险：text 也是原样转发上游的自由文本
    text: str = Field(min_length=1, max_length=MAX_PROMPT_LENGTH)


class ImageToTextRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projectId: Optional[str] = None
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    imageUrls: List[str] = Field(min_length=1, max_length=MAX_REFERENCE_IMAGES)
    prompt: str = Field(default="你必须用中文回答。请按图片顺序分别描述每张图片,详细描述图片的主体、风格、构图、色彩、光影和氛围,生成适合 AI 生图的提示词。每张图片单独输出一段,段落之间空一行;不要把多张图片合并成一段,不要输出共同总结。只输出中文段落,不加标题、编号或解释。", max_length=MAX_PROMPT_LENGTH)


class AgentReadScope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: str = Field(pattern="^(attachments|selection|viewport|all)$")
    allowedNodeIds: List[int] = Field(default_factory=list, max_length=10000)


class AgentChatRequest(TaskSource):
    protocolVersion: int = Field(default=2, ge=1, le=3)
    projectId: str = ""
    sessionId: str = ""
    skillId: str = Field(default="", strict=True)
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    imagePlatformId: str = ""
    imageModel: str = ""
    autoModel: bool = True
    fallbackTextModels: List[Dict[str, str]] = Field(default_factory=list, max_length=32)
    message: str = Field(min_length=1, max_length=MAX_PROMPT_LENGTH)
    history: List[Dict[str, Any]] = Field(default_factory=list, max_length=10000)
    readScope: Optional[AgentReadScope] = None
    toolContext: List[Dict[str, Any]] = Field(default_factory=list, max_length=2048)
    attachments: List[Dict[str, Any]] = Field(default_factory=list, max_length=32)
    # Agent Runtime 的只读画布快照；缺省时保留旧版前端执行协议。
    canvasContext: Optional[Dict[str, Any]] = None

    @field_validator("skillId")
    @classmethod
    def skill_id_safe_basename(cls, value):
        # Empty selection means no Skill; every nonempty ID stays byte-for-byte intact.
        if value != "" and not is_safe_basename(value):
            raise ValueError("Skill ID 必须为安全的单层目录名")
        return value

    @model_validator(mode="after")
    def context_size_limit(self):
        if self.conversationId:
            if (self.canvasContext or {}).get("projectId") or (self.canvasContext or {}).get("nodes"):
                raise ValueError("独立会话不能携带画布上下文")
            self.canvasContext = {"conversationId": self.conversationId, "projectId": "", "nodes": [], "connections": [], "readAllowed": False}
            self.readScope = AgentReadScope(mode="attachments", allowedNodeIds=[])
        if len(json.dumps(self.model_dump(), ensure_ascii=False).encode("utf-8")) > 16 * 1024 * 1024:
            raise ValueError("Agent 请求超过 16 MiB 安全上限，请减少历史或附件")
        return self


class AgentOperationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operationId: str = Field(min_length=1, max_length=80)
    approved: bool = False
    canvasContext: Dict[str, Any]


class AgentOperationResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operationId: str = Field(min_length=1, max_length=80)
    executionId: str = Field(min_length=1, max_length=80)
    success: bool
    result: Dict[str, Any] = Field(default_factory=dict)
    canvasContext: Dict[str, Any]


class AgentQuestionAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answer: str = Field(max_length=2000)
    canvasContext: Dict[str, Any]


class AgentSettingsModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: str = Field(default="auto", pattern="^auto$")
    ratioAuto: bool = True
    ratio: str = Field(default="自动", pattern=r"^(自动|1:1|2:3|3:2|4:3|3:4|16:9|9:16|21:9|9:21|3:1|1:3)$")
    resolution: str = Field(default="1K", pattern=r"^[124]K$")
    textPlatformId: str = ""
    textModel: str = ""
    imagePlatformId: str = ""
    imageModel: str = ""
    autoModel: bool = True


class ApiSettingsModel(BaseModel):
    activePlatformId: str = ""
    platforms: List[Dict[str, Any]] = Field(default_factory=list)
    modelPreferences: Optional[Dict[str, Any]] = None
    generalSettings: Dict[str, Union[bool, Literal['inspiration', 'chat', 'projects', 'history', 'recentCanvas']]] = Field(default_factory=dict)


class SupplierSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: Optional[Dict[str, Any]] = None
    deleteId: Optional[str] = None
    order: Optional[List[str]] = None


class ModelPreferencesUpdate(BaseModel):
    modelPreferences: Dict[str, Any]


class PlatformValidationDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    baseURL: Optional[str] = None
    apiKey: Optional[str] = None
    connectionMode: Optional[str] = Field(default=None, pattern="^(system|direct)$")
    groupId: Optional[str] = None
    groupBaseURL: Optional[str] = None
    groupApiKey: Optional[str] = None


class ModelConnectionDraft(PlatformValidationDraft):
    model: str = Field(min_length=1)
    modelType: str = Field(pattern="^(image|text)$")
    modelBaseURL: Optional[str] = None
    # null 保留服务端专属密钥；空串改用平台密钥，与模型编辑/保存一致。
    modelApiKey: Optional[str] = None
    sourceId: Optional[str] = None


class NodeDataModel(BaseModel):
    """[P0-3] 节点 data 的内层校验模型（**仅用于校验**，不替换原始 dict）。

    攻击面：`data.promptHeight` 会被前端拼进 `style="height:${...}px"`，若放行字符串，
    恶意 project.json 可注入 `116px" onmouseover="..."` 形成存储型 XSS。这里强制为数字。
    注意必须是 **float 而非 int**：前端 `updatePromptResize` 会算出 `116.5` 这类带小数的
    高度（`Math.max(80, startHeight + dy / scale)`），用 int 会把正常项目判成 422。
    未知字段用 ignore：老项目里的未知字段不应导致 422；又因为调用方保留原始 dict
    （见 ProjectModel 的节点校验器），已声明之外的字段也不会被丢弃。
    """

    model_config = ConfigDict(extra="ignore")

    promptHeight: Optional[float] = Field(default=None, ge=0, le=100000)
    text: Optional[str] = None
    prompt: Optional[str] = None
    image: Optional[str] = None
    status: Optional[str] = None


class NodeModel(BaseModel):
    """[P0-3] 画布节点内层模型（仅校验用，不用于回写，避免丢字段）。

    id 允许 int 或 str：前端 `NodeManager` 用自增数字作为节点 id（`id: node.id`），
    若强制 str 会把所有正常项目判成 422。位置/尺寸等字段不在此声明（不影响本项修复）。
    """

    model_config = ConfigDict(extra="ignore")

    id: Optional[Union[int, str]] = None
    type: str = ""
    # [F-02 回归] data 必须允许 null：`{"data": null}` 是存量/第三方写入可能出现的形态，
    # 且不含任何 XSS 向量（没有 promptHeight 就没有注入面）。若沿用非 Optional，GET 会把它
    # 判成「项目损坏」→ 隔离原文件 + 返回空项目，用户会看到自己的项目突然变空
    # （实测：GET 200 但 nodes=[] 且生成 project.json.corrupt-*）。
    # 非 dict 的 data（[] / "x"）仍然拒绝：那种节点结构本身就是坏的。
    data: Optional[NodeDataModel] = None


class ConnectionModel(BaseModel):
    """[P0-3] 连线内层模型（仅校验用）。字段与 `ConnectionManager.createConnection`
    的 `{fromNodeId, toNodeId}` 对应，允许数字 id；字段全部给默认值，避免老项目因缺键被 422。"""

    model_config = ConfigDict(extra="ignore")

    fromNodeId: Optional[Union[int, str]] = None
    toNodeId: Optional[Union[int, str]] = None


class ProjectModel(BaseModel):
    version: int = 1
    revision: int = 0
    nodes: List[Dict[str, Any]] = Field(default_factory=list, max_length=MAX_PROJECT_NODES)
    connections: List[Dict[str, Any]] = Field(default_factory=list, max_length=MAX_PROJECT_CONNECTIONS)
    viewport: Dict[str, Any] = Field(default_factory=lambda: {"x": 0, "y": 0, "scale": 1})
    theme: str = "light"
    canvasBackground: Dict[str, Any] = Field(default_factory=lambda: {"light": None, "dark": None})
    generationLogs: List[Dict[str, Any]] = Field(default_factory=list)
    agentSessions: List[Dict[str, Any]] = Field(default_factory=list)
    activeAgentSessionId: str = ""

    @field_validator("nodes")
    @classmethod
    def _validate_nodes(cls, nodes: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """[P0-3] 逐节点校验结构后**原样返回**。

        故意不回写成 NodeModel 列表：那样 model_dump 只会保留已声明字段，老项目
        的未知字段会在下次保存时被静默丢弃。这里只用内层模型做校验（失败 → 422）。
        """
        for node in nodes:
            NodeModel.model_validate(node)
        return nodes

    @field_validator("connections")
    @classmethod
    def _validate_connections(cls, connections: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """[P0-3] 连线同样校验后原样返回（保留未知字段）。"""
        for connection in connections:
            ConnectionModel.model_validate(connection)
        return connections

    @field_validator("viewport")
    @classmethod
    def _validate_viewport(cls, viewport: Dict[str, Any]) -> Dict[str, Any]:
        """[D-14] 视口只拒绝「荒谬值」，不约束合法的平移/缩放范围。

        缺键、非数字（含 bool —— 它看着像数字但语义不是）一律放过：老项目可能存了
        null 或字符串坐标，在这里拒绝会让整个项目加载失败（422），代价远高于放过
        一个不规范的坐标 —— 后者最多是前端读到怪值，而前者是用户打不开自己的画布。
        校验器是 mode="after"，viewport 已按 Dict[str, Any] 完成校验，这里必然是 dict。
        scale 另外要求为正：0 会让变换矩阵退化、负值会镜像，都不是合法缩放值。
        """
        def check_number(key: str, limit: float, positive: bool = False) -> None:
            value = viewport.get(key)
            if value is None or isinstance(value, bool) or not isinstance(value, (int, float)):
                return
            # 只把 float 交给 isfinite：超大整数字面量（如 400 位）转 float 会抛
            # OverflowError，而它不是 ValueError 的子类，会绕过校验直接冒泡成 500。
            if isinstance(value, float) and not math.isfinite(value):
                raise ValueError(f"viewport.{key} 必须是有限数字（不能是 NaN 或无穷大）")
            if positive and value <= 0:
                raise ValueError(f"viewport.{key} 必须为正数")
            if abs(value) > limit:
                raise ValueError(f"viewport.{key} 超出允许范围（|值| ≤ {limit:,}）")

        check_number("x", MAX_VIEWPORT_COORDINATE)
        check_number("y", MAX_VIEWPORT_COORDINATE)
        check_number("scale", MAX_VIEWPORT_SCALE, positive=True)
        return viewport


class ProjectSaveModel(ProjectModel):
    # 仅用于传输。未加载历史时提交新增记录，删除时提交待回收的素材地址。
    generationLogAdditions: Optional[List[Dict[str, Any]]] = None
    deleteAssets: List[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _validate_log_additions(self):
        if self.deleteAssets and "generationLogs" not in self.model_fields_set:
            raise ValueError("回收素材时必须提交完整生成记录")
        if "generationLogAdditions" not in self.model_fields_set:
            return self
        if self.generationLogAdditions is None:
            raise ValueError("新增生成记录必须是列表")
        if "generationLogs" in self.model_fields_set:
            raise ValueError("不能同时提交完整生成记录和新增记录")
        if any(not isinstance(log.get("id"), str) or not log["id"] for log in self.generationLogAdditions):
            raise ValueError("新增生成记录缺少 ID")
        return self


class ProjectLoadModel(ProjectModel):
    """[D-14] 磁盘加载专用：去掉规模与视口的上限校验。

    ProjectModel 的规模/视口上限会让超限的**存量**项目抛 ValidationError，而
    ValidationError 继承 ValueError，正好落进 `load_project_by_id` 的
    `except (OSError, ValueError)` 兜底 —— 那条分支是为「文件损坏」准备的，会
    quarantine 改名原文件并返回空项目，用户视角等同于「项目被清空」。

    读取路径的职责是尽可能把用户数据读出来，所以这里去掉上限；上限仍然守在写入
    与导入入口（ProjectModel），那里才是构造型 payload 的入口。节点/连线的内层
    结构校验（NodeModel / ConnectionModel）照旧保留 —— 那是 XSS 面，不是量级问题。
    """

    nodes: List[Dict[str, Any]] = Field(default_factory=list)
    connections: List[Dict[str, Any]] = Field(default_factory=list)

    @field_validator("viewport")
    @classmethod
    def _validate_viewport(cls, viewport: Dict[str, Any]) -> Dict[str, Any]:
        """只拦 NaN / 无穷大（不是合法 JSON，会让前端 JSON.parse 直接失败），量级一律原样放行。"""
        for key in ("x", "y", "scale"):
            value = viewport.get(key)
            if isinstance(value, float) and not math.isfinite(value):
                raise ValueError(f"viewport.{key} 必须是有限数字（不能是 NaN 或无穷大）")
        return viewport


class ProjectCreateRequest(BaseModel):
    workspaceId: str
    name: str = ""


class ProjectUpdateRequest(BaseModel):
    name: Optional[str] = None
    workspaceId: Optional[str] = None


class WorkspaceCreateRequest(BaseModel):
    name: str = "未命名项目"


class WorkspaceUpdateRequest(BaseModel):
    name: Optional[str] = None
    projectIds: Optional[List[str]] = None
    pinned: Optional[bool] = None


class GeneralSettingsModel(BaseModel):
    """PUT /api/settings/general 请求体。键集合与 state.RuntimeState.general_settings 一一对应，
    支持启动页面及布尔开关。"""

    model_config = ConfigDict(extra="forbid")

    loadRecent: bool = True
    startupPage: str = 'inspiration'
    reduceMotion: bool = False
    muteFeedback: bool = False
    preserveConnections: bool = True
    showGenerationTime: bool = True
    wheelZoom: bool = True
    nodeHoverMotion: bool = False
    nodeCardRadius: bool = True
    connectionFlow: bool = True
    xDelete: bool = False
    outputToPreview: bool = False

    @field_validator('startupPage')
    @classmethod
    def validate_startup_page(cls, value: str) -> str:
        if value not in {'inspiration', 'chat', 'projects', 'history', 'recentCanvas'}:
            raise ValueError('无效的启动页面')
        return value


class PromptTemplateGroupModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    isDefault: bool = False
    order: int = 0


class PromptTemplateItemModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    groupId: str = Field(min_length=1)
    content: str = Field(min_length=1)
    image: str = ""
    updatedAt: int = 0
    favorite: bool = False
    source: str = ""


class PromptTemplatesPayloadModel(BaseModel):
    """PUT /api/prompt-templates 请求体，结构与前端 promptTemplateState.createPromptTemplateState 对应。"""

    model_config = ConfigDict(extra="forbid")

    version: int = 1
    groups: List[PromptTemplateGroupModel] = Field(default_factory=list)
    templates: List[PromptTemplateItemModel] = Field(default_factory=list)
    nextTemplateId: int = 100
    nextGroupId: int = 100


class InspirationFavorites(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    builtin: List[str]
    skills: List[str]


class InspirationSource(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: Annotated[str, Field(min_length=1)]
    name: Optional[str] = None
    enabled: bool = True


class InspirationPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    favorites: InspirationFavorites
    sources: List[InspirationSource]
