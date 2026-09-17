"""Pydantic 数据模型"""
from pydantic import BaseModel, ConfigDict, Field
from typing import Any, Dict, Optional, List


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
