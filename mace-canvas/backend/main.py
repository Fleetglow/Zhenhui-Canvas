# Mace Canvas Backend
# FastAPI 后端服务

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from typing import Any, Dict, Optional, List
from pathlib import Path
import base64
import binascii
import json
import re
import uuid
import uvicorn

PROJECT_FILE = Path(__file__).resolve().parents[1] / ".mace" / "project.json"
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

# 配置 CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # 生产环境应该限制域名
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 数据模型
class GenerateRequest(BaseModel):
    prompt: str
    model: str = "dall-e-3"
    size: str = "1024x1024"
    quality: str = "standard"
    n: int = 1
    apiConfig: Optional[dict] = None

class ImageToTextRequest(BaseModel):
    imageUrl: str
    apiConfig: Optional[dict] = None

class ConfigModel(BaseModel):
    baseURL: str
    apiKey: str = ""
    model: str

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

def asset_path(kind: str, filename: str):
    if kind not in ASSET_TYPES or filename != Path(filename).name:
        raise HTTPException(status_code=400, detail="无效的图片资源路径")
    return ASSET_DIR / kind / filename

# 健康检查
@app.get("/api/health")
async def health_check():
    return {"status": "ok", "version": "0.1.0"}

# 图像生成（Mock）
@app.post("/api/generate")
async def generate_image(request: GenerateRequest):
    # TODO: 调用 OpenAI API
    # 当前返回 mock 数据
    return {
        "success": True,
        "images": [
            {
                "url": "https://example.com/mock-image.png",
                "b64_json": None
            }
        ]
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

# 获取配置
@app.get("/api/config")
async def get_config():
    # TODO: 从数据库或环境变量读取
    return {
        "baseURL": "",
        "model": ""
    }

# 保存配置
@app.post("/api/config")
async def save_config(config: ConfigModel):
    # TODO: 保存到数据库或环境变量
    return {"success": True}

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
    uvicorn.run(app, host="0.0.0.0", port=8000)
