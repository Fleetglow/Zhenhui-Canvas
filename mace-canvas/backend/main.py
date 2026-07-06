# Mace Canvas Backend
# FastAPI 后端服务

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import Optional, List
import uvicorn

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
    apiKey: str
    model: str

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

# 启动服务
if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
