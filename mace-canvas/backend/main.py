# Mace Canvas Backend
# FastAPI 后端服务

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from typing import Any, Dict, Optional, List
from pathlib import Path
import asyncio
import base64
import binascii
import httpx
import json
import re
import time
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
GENERATION_TIMEOUT = 1800
POLL_INTERVAL = 5
INITIAL_POLL_DELAY = 10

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

def convert_size_to_apimart(width: int, height: int):
    """将像素尺寸转换为 APIMart 比例+分辨率格式"""
    ratio = width / height
    common_ratios = [
        (1, 1, "1:1"), (3, 2, "3:2"), (2, 3, "2:3"), (4, 3, "4:3"), (3, 4, "3:4"),
        (5, 4, "5:4"), (4, 5, "4:5"), (16, 9, "16:9"), (9, 16, "9:16"),
        (2, 1, "2:1"), (1, 2, "1:2"), (3, 1, "3:1"), (1, 3, "1:3"),
        (21, 9, "21:9"), (9, 21, "9:21"),
    ]
    best_ratio = min(common_ratios, key=lambda item: abs(ratio - item[0] / item[1]))
    long_edge = max(width, height)
    pixels = width * height
    if long_edge >= 3000 or pixels > 4_500_000:
        resolution = "4k"
    elif long_edge >= 1800 or pixels > 1_800_000:
        resolution = "2k"
    else:
        resolution = "1k"
    return best_ratio[2], resolution

async def submit_apimart_task(platform, model: str, prompt: str, size_ratio: str, resolution: str, reference_images: List[str]):
    """提交 APIMart 异步生成任务"""
    base_url = platform["baseURL"].rstrip("/")
    api_key = platform["apiKey"]
    
    # 构造正确的提交URL
    if base_url.endswith("/v1"):
        submit_url = f"{base_url}/images/generations"
    else:
        submit_url = f"{base_url}/v1/images/generations"
    
    body = {
        "model": model,
        "prompt": prompt,
        "n": 1,
        "size": size_ratio,
        "resolution": resolution,
        "official_fallback": False,
    }
    
    if reference_images:
        body["image_urls"] = reference_images
    
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    
    timeout = httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.post(submit_url, headers=headers, json=body)
        response.raise_for_status()
        raw = response.json()
    
    # 提取 task_id
    data = raw.get("data", [])
    if not data or not isinstance(data, list):
        raise HTTPException(status_code=502, detail=f"上游未返回任务ID：{str(raw)[:300]}")
    
    task_id = data[0].get("task_id")
    if not task_id:
        raise HTTPException(status_code=502, detail=f"上游未返回 task_id：{str(raw)[:300]}")
    
    return str(task_id)

async def poll_apimart_task(platform, task_id: str):
    """轮询 APIMart 任务直到完成"""
    base_url = platform["baseURL"].rstrip("/")
    api_key = platform["apiKey"]
    
    # 构造正确的任务URL
    if base_url.endswith("/v1"):
        task_url = f"{base_url}/tasks/{task_id}"
    else:
        task_url = f"{base_url}/v1/tasks/{task_id}"
    
    headers = {"Authorization": f"Bearer {api_key}"}
    timeout = httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0)
    
    deadline = time.monotonic() + GENERATION_TIMEOUT
    await asyncio.sleep(INITIAL_POLL_DELAY)
    
    async with httpx.AsyncClient(timeout=timeout) as client:
        while time.monotonic() < deadline:
            response = await client.get(task_url, headers=headers)
            response.raise_for_status()
            raw = response.json()
            
            data = raw.get("data", {})
            status = str(data.get("status", "")).upper()
            
            if status == "COMPLETED":
                result = data.get("result", {})
                images = result.get("images", [])
                if not images:
                    raise HTTPException(status_code=502, detail="生成完成但未返回图片")
                
                first_image = images[0]
                url = first_image.get("url")
                if isinstance(url, list) and url:
                    return url[0]
                if isinstance(url, str) and url:
                    return url
                raise HTTPException(status_code=502, detail="无法识别图片URL格式")
            
            if status in {"FAILED", "CANCELED", "TIMEOUT", "REJECTED", "EXPIRED"}:
                error_msg = data.get("error", {}).get("message") if isinstance(data.get("error"), dict) else "生成失败"
                raise HTTPException(status_code=502, detail=f"上游任务失败：{error_msg}")
            
            await asyncio.sleep(POLL_INTERVAL)
    
    raise HTTPException(status_code=504, detail=f"生成超时（已等待 {GENERATION_TIMEOUT} 秒），task_id={task_id}")

async def download_image_to_output(url: str, width: int, height: int):
    """下载图片到本地 output 目录"""
    filename = f"generated_{uuid.uuid4().hex[:10]}.png"
    output_dir = ASSET_DIR / "output"
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / filename
    
    timeout = httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.get(url)
        response.raise_for_status()
        output_path.write_bytes(response.content)
    
    return f"/api/assets/output/{filename}"

async def convert_reference_to_data_url(ref_url: str, max_size: int = 1536):
    """将本地参考图转换为 data URL"""
    if not ref_url or ref_url.startswith("http://") or ref_url.startswith("https://"):
        return ref_url
    
    # 解析本地路径
    if ref_url.startswith("/api/assets/"):
        parts = ref_url.split("/")
        if len(parts) >= 5:
            kind = parts[3]
            filename = parts[4]
            if kind in ASSET_TYPES:
                path = ASSET_DIR / kind / filename
                if not path.exists():
                    return ""
            else:
                return ""
        else:
            return ""
    else:
        return ""
    
    try:
        # 读取并可能缩放图片
        from PIL import Image
        from io import BytesIO
        
        with Image.open(path) as img:
            img.load()
            width, height = img.size
            
            # 限制最长边
            if max(width, height) > max_size:
                img.thumbnail((max_size, max_size), Image.LANCZOS)
            
            # 转换模式
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGB")
            
            # 编码为 JPEG 或 PNG
            buffer = BytesIO()
            format_name = "PNG" if img.mode == "RGBA" else "JPEG"
            img.save(buffer, format=format_name, quality=88 if format_name == "JPEG" else None)
            encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
            mime = "image/png" if format_name == "PNG" else "image/jpeg"
            return f"data:{mime};base64,{encoded}"
    except Exception:
        return ""

@app.get("/api/settings/platforms/{platform_id}/fetch-models")
async def fetch_platform_models(platform_id: str):
    """从上游 OpenAI 兼容接口拉取 /v1/models 列表"""
    settings = load_settings(SETTINGS_FILE)
    platform = next((p for p in settings.get("platforms", []) if p["id"] == platform_id), None)
    
    if not platform:
        raise HTTPException(status_code=404, detail="平台不存在")
    
    base_url = platform.get("baseURL", "").strip().rstrip("/")
    api_key = platform.get("apiKey", "").strip()
    
    if not base_url or not base_url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="平台未配置有效的请求地址")
    
    if not api_key:
        raise HTTPException(status_code=400, detail="平台未配置 API Key")
    
    # 构建 /v1/models 端点
    models_url = f"{base_url}/models" if base_url.endswith("/v1") else f"{base_url}/v1/models"
    
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get(
                models_url,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                }
            )
            
            if response.status_code == 401:
                raise HTTPException(status_code=401, detail="API Key 无效或已过期")
            
            if response.status_code == 403:
                raise HTTPException(status_code=403, detail="API Key 无权限访问模型列表")
            
            if response.status_code >= 400:
                raise HTTPException(
                    status_code=response.status_code,
                    detail=f"上游服务返回错误：{response.text[:200]}"
                )
            
            data = response.json()
            
            # 解析模型列表
            models = []
            if isinstance(data.get("data"), list):
                models = [item.get("id", "") for item in data["data"] if isinstance(item, dict) and item.get("id")]
            elif isinstance(data.get("models"), list):
                models = data["models"]
            
            # 按名称智能分类
            image_models = []
            text_models = []
            
            image_keywords = ["image", "img", "dalle", "midjourney", "stable-diffusion", "sd", "flux", "kolors", "gpt-image"]
            text_keywords = ["gpt", "claude", "gemini", "qwen", "deepseek", "llama", "mistral", "chat", "text"]
            
            for model_id in models:
                model_lower = model_id.lower()
                if any(kw in model_lower for kw in image_keywords):
                    image_models.append(model_id)
                elif any(kw in model_lower for kw in text_keywords):
                    text_models.append(model_id)
            
            return {
                "ok": True,
                "imageModels": image_models,
                "textModels": text_models,
                "total": len(models),
                "message": f"成功拉取 {len(models)} 个模型"
            }
            
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="连接超时，请检查网络或请求地址")
    except httpx.ConnectError:
        raise HTTPException(status_code=503, detail="无法连接到上游服务，请检查请求地址")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"拉取失败：{str(e)[:200]}")


# 统一图片生成协议
@app.post("/api/generate/image")
async def generate_image(request: ImageGenerateRequest):
    platform = resolve_image_platform(request, load_settings(SETTINGS_FILE))
    
    size_ratio, resolution = convert_size_to_apimart(request.width, request.height)
    
    # 转换参考图为 data URL
    reference_images = []
    for ref_url in request.referenceImages:
        data_url = await convert_reference_to_data_url(ref_url)
        if data_url:
            reference_images.append(data_url)
    
    results = []
    for index in range(request.count):
        task_id = await submit_apimart_task(
            platform,
            request.model,
            request.prompt,
            size_ratio,
            resolution,
            reference_images
        )
        
        remote_url = await poll_apimart_task(platform, task_id)
        local_url = await download_image_to_output(remote_url, request.width, request.height)
        
        results.append({
            "index": index,
            "url": local_url,
            "width": request.width,
            "height": request.height,
        })
    
    return {"success": True, "images": results}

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
