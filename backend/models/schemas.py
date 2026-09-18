"""Pydantic 数据模型"""
from pydantic import BaseModel, ConfigDict, Field, field_validator
from typing import Any, Dict, Optional, List, Union


class ImageGenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projectId: Optional[str] = None
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    prompt: str = ""
    count: int = Field(default=1, ge=1, le=4)
    width: int = Field(default=1024, ge=16, le=8192)
    height: int = Field(default=1024, ge=16, le=8192)
    quality: str = "自动"
    size: Optional[str] = Field(default=None, pattern=r"^auto$")
    referenceImages: List[str] = Field(default_factory=list)


class TextGenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projectId: Optional[str] = None
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    prompt: str = Field(min_length=1)
    imageUrls: Optional[List[str]] = None


class TranslateOptimizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: str = Field(pattern="^(translate|optimize)$")
    text: str = Field(min_length=1)


class ImageToTextRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projectId: Optional[str] = None
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    imageUrls: List[str] = Field(min_length=1, max_length=32)
    prompt: str = "你必须用中文回答。请按图片顺序分别描述每张图片,详细描述图片的主体、风格、构图、色彩、光影和氛围,生成适合 AI 生图的提示词。每张图片单独输出一段,段落之间空一行;不要把多张图片合并成一段,不要输出共同总结。只输出中文段落,不加标题、编号或解释。"


class AgentChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    projectId: str
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    imagePlatformId: str = ""
    imageModel: str = ""
    autoModel: bool = True
    fallbackTextModels: List[Dict[str, str]] = Field(default_factory=list, max_length=32)
    message: str = Field(min_length=1, max_length=20000)
    history: List[Dict[str, Any]] = Field(default_factory=list, max_length=40)
    attachments: List[Dict[str, Any]] = Field(default_factory=list, max_length=32)


class AgentSettingsModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: str = Field(default="ask", pattern="^(ask|auto)$")
    textPlatformId: str = ""
    textModel: str = ""
    imagePlatformId: str = ""
    imageModel: str = ""
    autoModel: bool = True


class ApiSettingsModel(BaseModel):
    activePlatformId: str = ""
    platforms: List[Dict[str, Any]] = Field(default_factory=list)
    translationPlatform: Optional[Dict[str, Any]] = None
    generalSettings: Dict[str, bool] = Field(default_factory=dict)


class PlatformValidationDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    baseURL: Optional[str] = None
    apiKey: Optional[str] = None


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
    nodes: List[Dict[str, Any]] = Field(default_factory=list)
    connections: List[Dict[str, Any]] = Field(default_factory=list)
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


class ProjectCreateRequest(BaseModel):
    workspaceId: str
    name: str = ""


class ProjectUpdateRequest(BaseModel):
    name: Optional[str] = None
    workspaceId: Optional[str] = None


class WorkspaceCreateRequest(BaseModel):
    name: str = "新工作空间"


class WorkspaceUpdateRequest(BaseModel):
    name: Optional[str] = None
    projectIds: Optional[List[str]] = None
    pinned: Optional[bool] = None


class GeneralSettingsModel(BaseModel):
    """PUT /api/settings/general 请求体。键集合与 main.py GENERAL_SETTINGS 一一对应，
    前端开关（SettingsPanel.renderGeneral 的 9 个 data-setting name）已逐键核对。"""

    model_config = ConfigDict(extra="forbid")

    loadRecent: bool = True
    preserveConnections: bool = True
    showGenerationTime: bool = True
    wheelZoom: bool = True
    nodeHoverMotion: bool = False
    nodeCardRadius: bool = True
    connectionFlow: bool = True
    xDelete: bool = False
    outputToPreview: bool = False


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


class PromptTemplatesPayloadModel(BaseModel):
    """PUT /api/prompt-templates 请求体，结构与前端 promptTemplateState.createPromptTemplateState 对应。"""

    model_config = ConfigDict(extra="forbid")

    version: int = 1
    groups: List[PromptTemplateGroupModel] = Field(default_factory=list)
    templates: List[PromptTemplateItemModel] = Field(default_factory=list)
    nextTemplateId: int = 100
    nextGroupId: int = 100
