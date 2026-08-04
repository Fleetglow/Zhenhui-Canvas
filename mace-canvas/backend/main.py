# Mace Canvas Backend
# FastAPI 后端服务

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from typing import Any, Dict, Optional, List
from pathlib import Path
import base64
import binascii
import json
import re
import uuid
import uvicorn
from urllib.parse import urlparse

PROJECT_FILE = Path(__file__).resolve().parents[1] / ".mace" / "project.json"
SETTINGS_FILE = PROJECT_FILE.parent / "settings.json"
ASSET_DIR = PROJECT_FILE.parent / "assets"
ASSET_TYPES = {"input", "output"}
IMAGE_MIME_EXTENSIONS = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "image/bmp": "bmp",
}
MAX_ASSET_BYTES = 50 * 1024 * 1024

# 创建 FastAPI 应用
app = FastAPI(title="Mace Canvas API", version="0.1.0")

# 仅允许本机开发前端访问
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:3004", "http://localhost:3004"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.exception_handler(RequestValidationError)
async def validation_error_handler(_request: Request, _error: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": "请求参数无效"})

# 数据模型
class ImageGenerateRequest(BaseModel):
    platformId: str = Field(min_length=1)
    model: str = Field(min_length=1)
    prompt: str = ""
    count: int = Field(default=1, ge=1, le=4)
    width: int = Field(default=1024, ge=16, le=8192)
    height: int = Field(default=1024, ge=16, le=8192)
    quality: str = "自动"
    referenceImages: List[str] = Field(default_factory=list)

    class Config:
        extra = "forbid"

class ImageToTextRequest(BaseModel):
    imageUrl: str
    apiConfig: Optional[dict] = None

class ApiSettingsModel(BaseModel):
    activePlatformId: str = ""
    platforms: List[Dict[str, Any]] = Field(default_factory=list)

class ProjectModel(BaseModel):
    version: int = 1
    nodes: List[Dict[str, Any]] = Field(default_factory=list)
    connections: List[Dict[str, Any]] = Field(default_factory=list)
    viewport: Dict[str, Any] = Field(default_factory=lambda: {"x": 0, "y": 0, "scale": 1})
    theme: str = "light"
    canvasBackground: Dict[str, Any] = Field(default_factory=lambda: {"light": None, "dark": None})
    generationLogs: List[Dict[str, Any]] = Field(default_factory=list)

class AssetSaveRequest(BaseModel):
    dataUrl: str
    kind: str = "input"
    name: str = "image"

def project_dict(project: ProjectModel):
    return project.model_dump() if hasattr(project, "model_dump") else project.dict()

def default_settings():
    platforms = [
        {"id": "63355", "name": "63355", "baseURL": "https://", "apiKey": "", "imageModels": [], "textModels": []},
        {"id": "plato-ai", "name": "柏拉图AI", "baseURL": "https://", "apiKey": "", "imageModels": ["gpt-image-2", "gpt-image-gemini-3-flash"], "textModels": ["gpt-5.5", "deepseek-v3.2"]},
        {"id": "apikui", "name": "APIkui", "baseURL": "https://", "apiKey": "", "imageModels": [], "textModels": []},
    ]
    return {"activePlatformId": "plato-ai", "platforms": platforms}

def normalize_settings(payload):
    platforms = []
    for item in payload.get("platforms", []):
        platform_id = str(item.get("id") or uuid.uuid4().hex[:12])
        platforms.append({
            "id": platform_id,
            "name": str(item.get("name") or "新API"),
            "baseURL": str(item.get("baseURL") or "https://"),
            "apiKey": str(item.get("apiKey") or ""),
            "imageModels": [str(model) for model in item.get("imageModels", []) if str(model).strip()],
            "textModels": [str(model) for model in item.get("textModels", []) if str(model).strip()],
        })
    active = str(payload.get("activePlatformId") or "")
    if platforms and active not in {platform["id"] for platform in platforms}:
        active = platforms[0]["id"]
    return {"activePlatformId": active, "platforms": platforms}

def load_settings(path=SETTINGS_FILE):
    if not path.exists():
        return default_settings()
    try:
        return normalize_settings(json.loads(path.read_text(encoding="utf-8")))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"设置读取失败：{error}") from error

def save_settings(payload, path=SETTINGS_FILE):
    existing = load_settings(path) if path.exists() else {"platforms": []}
    existing_keys = {platform["id"]: platform.get("apiKey", "") for platform in existing.get("platforms", [])}
    incoming = payload.model_dump() if hasattr(payload, "model_dump") else payload.dict() if hasattr(payload, "dict") else payload
    normalized = normalize_settings(incoming)
    for platform in normalized["platforms"]:
        if not platform["apiKey"]:
            platform["apiKey"] = existing_keys.get(platform["id"], "")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(normalized, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)
    return normalized

def public_settings(settings):
    result = {"activePlatformId": settings.get("activePlatformId", ""), "platforms": []}
    for item in settings.get("platforms", []):
        platform = {key: value for key, value in item.items() if key != "apiKey"}
        api_key = item.get("apiKey", "")
        platform["hasApiKey"] = bool(api_key)
        platform["apiKeyMask"] = f"••••••••••••{api_key[-4:]}" if api_key else ""
        result["platforms"].append(platform)
    return result

def asset_path(kind: str, filename: str):
    if kind not in ASSET_TYPES or filename != Path(filename).name:
        raise HTTPException(status_code=400, detail="无效的图片资源路径")
    return ASSET_DIR / kind / filename

# 健康检查
@app.get("/api/health")
async def health_check():
    return {"status": "ok", "version": "0.1.0"}

def resolve_image_platform(request: ImageGenerateRequest, settings):
    platform = next((item for item in settings.get("platforms", []) if item.get("id") == request.platformId), None)
    if not platform:
        raise HTTPException(status_code=400, detail="图片生成平台不可用")
    if request.model not in platform.get("imageModels", []):
        raise HTTPException(status_code=400, detail="图片生成模型不可用")
    base_url = str(platform.get("baseURL") or "").strip()
    parsed_url = urlparse(base_url)
    if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc or not str(platform.get("apiKey") or "").strip():
        raise HTTPException(status_code=400, detail="图片生成平台请求配置不完整")
    return platform

# 统一图片生成协议（当前使用本地 Mock 结果，后续由平台适配器替换）
@app.post("/api/generate/image")
async def generate_image(request: ImageGenerateRequest):
    resolve_image_platform(request, load_settings(SETTINGS_FILE))
    return {
        "success": True,
        "images": [
            {
                "index": index,
                "url": f"/generated-placeholders/{index % 5 + 1}.jpg",
                "width": request.width,
                "height": request.height,
            }
            for index in range(request.count)
        ],
    }

# 反推提示词（Mock）
@app.post("/api/image-to-text")
async def image_to_text(request: ImageToTextRequest):
    # TODO: 调用 OpenAI Vision API
    # 当前返回 mock 数据
    return {
        "success": True,
        "text": "a cat sitting on a desk"
    }

@app.get("/api/settings")
async def get_settings():
    return public_settings(load_settings())

@app.put("/api/settings")
async def update_settings(settings: ApiSettingsModel):
    return public_settings(save_settings(settings))

@app.get("/api/project")
async def load_project():
    if not PROJECT_FILE.exists():
        return project_dict(ProjectModel())
    try:
        return project_dict(ProjectModel(**json.loads(PROJECT_FILE.read_text(encoding="utf-8"))))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"项目读取失败：{error}") from error

@app.put("/api/project")
async def save_project(project: ProjectModel):
    try:
        PROJECT_FILE.parent.mkdir(parents=True, exist_ok=True)
        temporary = PROJECT_FILE.with_suffix(".tmp")
        temporary.write_text(
            json.dumps(project_dict(project), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        temporary.replace(PROJECT_FILE)
        return {"success": True}
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"项目保存失败：{error}") from error

@app.post("/api/assets")
async def save_asset(request: AssetSaveRequest):
    if request.kind not in ASSET_TYPES:
        raise HTTPException(status_code=400, detail="无效的图片资源类型")
    match = re.fullmatch(r"data:([^;,]+);base64,(.+)", request.dataUrl, re.DOTALL)
    if not match or match.group(1).lower() not in IMAGE_MIME_EXTENSIONS:
        raise HTTPException(status_code=400, detail="不支持的图片格式")
    try:
        content = base64.b64decode(match.group(2), validate=True)
    except (ValueError, binascii.Error) as error:
        raise HTTPException(status_code=400, detail="图片数据无效") from error
    if not content or len(content) > MAX_ASSET_BYTES:
        raise HTTPException(status_code=400, detail="图片为空或超过 50MB")

    extension = IMAGE_MIME_EXTENSIONS[match.group(1).lower()]
    stem = re.sub(r"[^a-zA-Z0-9_-]+", "-", Path(request.name).stem).strip("-")[:40] or request.kind
    filename = f"{stem}-{uuid.uuid4().hex[:12]}.{extension}"
    target = asset_path(request.kind, filename)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp")
    temporary.write_bytes(content)
    temporary.replace(target)
    return {"url": f"/api/assets/{request.kind}/{filename}", "filename": filename}

@app.get("/api/assets/{kind}/{filename}")
async def get_asset(kind: str, filename: str):
    target = asset_path(kind, filename)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="图片资源不存在")
    return FileResponse(target)

@app.delete("/api/assets/{kind}/{filename}")
async def delete_asset(kind: str, filename: str):
    target = asset_path(kind, filename)
    if target.is_file():
        target.unlink()
    return {"success": True}

# 启动服务
if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
