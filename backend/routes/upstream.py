import asyncio
import logging
from typing import Optional

import httpx
from constants import MAX_ASSET_MB, PROBE_TIMEOUT
from fastapi import APIRouter, HTTPException
from models import (
    ImageToTextRequest,
    PlatformValidationDraft,
    ModelConnectionDraft,
    TextGenerateRequest,
    TranslateOptimizeRequest,
)
from services.common import strip_prompt_layout_directives
from upstream.adapt import classify_upstream_model, normalize_image_url
from utils import mask_secrets

logger = logging.getLogger(__name__)


def build_router(app, config, settings_service, upstream_service):
    router = APIRouter()

    @router.post("/api/settings/platforms/{platform_id}/fetch-models")
    async def fetch_platform_models(platform_id: str, draft: Optional[PlatformValidationDraft] = None):
        """从上游 OpenAI 兼容接口拉取 /v1/models 列表"""
        base_url, api_key, connection_mode = upstream_service.resolve_platform_validation_draft(platform_id, draft)
    
        # 构建 /v1/models 端点
        models_url = f"{base_url}/models" if base_url.endswith("/v1") else f"{base_url}/v1/models"
    
        try:
            headers = {"Content-Type": "application/json"}
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            response = await upstream_service.request(
                connection_mode, "GET", models_url,
                headers=headers,
                timeout=PROBE_TIMEOUT,
            )
            if response.status_code == 401:
                raise HTTPException(status_code=401, detail="API Key 无效或已过期")
            if response.status_code == 403:
                raise HTTPException(status_code=403, detail="API Key 无权限访问模型列表")
            if response.status_code >= 400:
                # [P0-9] 上游响应正文只写日志（可能含内网信息），不回带调用方
                logger.error("[P0-9] 拉取模型列表失败 status=%s body=%s", response.status_code, mask_secrets(response.text)[:500])
                raise HTTPException(
                    status_code=response.status_code,
                    detail=f"上游服务返回错误（HTTP {response.status_code}）"
                )
            data = response.json()
            items = data.get("data") if isinstance(data, dict) else None
            if not items and isinstance(data, dict):
                items = data.get("models") or data.get("list") or []
            if not isinstance(items, list):
                items = []
            models = []
            for item in items:
                if isinstance(item, str):
                    model_id = item
                elif isinstance(item, dict):
                    model_id = item.get("id") or item.get("name") or item.get("model")
                else:
                    model_id = None
                if model_id:
                    models.append(str(model_id))
            models = sorted(set(models))
            grouped = {"image": [], "text": [], "video": []}
            for model_id in models:
                grouped[classify_upstream_model(model_id)].append(model_id)
            return {
                "ok": True,
                "allModels": models,
                "imageModels": grouped["image"],
                "textModels": grouped["text"],
                "videoModels": grouped["video"],
                "total": len(models),
                "message": f"成功拉取 {len(models)} 个模型"
            }
            
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail="连接超时，请检查网络或请求地址")
        except httpx.ConnectError:
            raise HTTPException(status_code=503, detail="无法连接到上游服务，请检查请求地址")
        except Exception as e:
            # [R-1] httpx 异常字符串常带完整 URL（如 ConnectError: ... url='https://user:pass@host'），
            # 直接回带会绕过脱敏把 baseURL 里的凭据交给调用方 → 先过 mask_secrets。
            raise HTTPException(status_code=500, detail=f"拉取失败：{mask_secrets(str(e))[:200]}")


    @router.post("/api/settings/platforms/{platform_id}/detect-protocol")
    async def detect_platform_protocol(platform_id: str, draft: Optional[PlatformValidationDraft] = None):
        base_url, api_key, connection_mode = upstream_service.resolve_platform_validation_draft(platform_id, draft)

        api_root = base_url if base_url.endswith("/v1") else f"{base_url}/v1"
        headers = {"Accept": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        try:
            task_response = await upstream_service.request(
                connection_mode, "GET", f"{api_root}/tasks/healthcheck_probe_do_not_submit",
                headers=headers,
                timeout=PROBE_TIMEOUT,
            )
            try:
                task_body = task_response.json()
            except Exception:
                task_body = {}
            error = task_body.get("error") if isinstance(task_body, dict) else None
            error_message = str(error.get("message") if isinstance(error, dict) else error or "").lower()
            if task_response.status_code == 400 and "invalid task id" in error_message:
                return {"ok": True, "protocol": "apimart", "message": "已识别为 APIMart 异步协议"}
            if task_response.status_code in {401, 403}:
                raise HTTPException(status_code=task_response.status_code, detail="API Key 无效或无权访问任务接口")
            models_response = await upstream_service.request(
                connection_mode, "GET", f"{api_root}/models",
                headers=headers,
                timeout=PROBE_TIMEOUT,
            )
            if models_response.status_code in {401, 403}:
                raise HTTPException(status_code=models_response.status_code, detail="API Key 无效或无权访问模型接口")
            if models_response.status_code < 400:
                return {"ok": True, "protocol": "openai", "message": "已识别为 OpenAI 直连协议"}
            raise HTTPException(status_code=400, detail="未识别到可用的 APIMart 或 OpenAI 协议")
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail="协议验证超时")
        except httpx.ConnectError:
            raise HTTPException(status_code=503, detail="无法连接到上游服务")


    @router.post("/api/settings/platforms/{platform_id}/test-connection")
    async def test_platform_connection(platform_id: str, draft: Optional[PlatformValidationDraft] = None):
        base_url, api_key, connection_mode = upstream_service.resolve_platform_validation_draft(platform_id, draft)
        models_url = f"{base_url}/models" if base_url.endswith("/v1") else f"{base_url}/v1/models"
        try:
            headers = {"Accept": "application/json"}
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            response = await upstream_service.request(
                connection_mode, "GET", models_url,
                headers=headers,
                timeout=PROBE_TIMEOUT,
            )
            if response.status_code in {401, 403}:
                raise HTTPException(status_code=response.status_code, detail="API Key 无效或无权访问模型接口")
            if response.status_code >= 400:
                raise HTTPException(status_code=400, detail=f"模型接口不可用（HTTP {response.status_code}）")
            data = response.json()
            items = data.get("data") if isinstance(data, dict) else []
            if not isinstance(items, list) and isinstance(data, dict):
                items = data.get("models") or data.get("list") or []
            return {"ok": True, "modelCount": len(items) if isinstance(items, list) else 0, "message": "地址验证通过" if not api_key else "地址和 API Key 验证通过"}
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail="地址验证超时")
        except httpx.ConnectError:
            raise HTTPException(status_code=503, detail="无法连接到上游服务")


    @router.post("/api/settings/platforms/{platform_id}/test-model-connection")
    async def test_model_connection(platform_id: str, draft: ModelConnectionDraft):
        try:
            # 覆盖 DNS 校验、请求和响应读取的总时限，防止慢响应绕过 read timeout。
            async def run_probe():
                base_url, api_key, connection_mode = upstream_service.resolve_model_validation_draft(platform_id, draft)
                if draft.modelType == "text":
                    return await upstream_service.probe_text_model(base_url, api_key, draft.model, connection_mode)
                models_url = f"{base_url}/models" if base_url.endswith("/v1") else f"{base_url}/v1/models"
                headers = {"Accept": "application/json"}
                if api_key:
                    headers["Authorization"] = f"Bearer {api_key}"
                response = await upstream_service.request(connection_mode, "GET", models_url, headers=headers, timeout=PROBE_TIMEOUT)
                if response.status_code == 401:
                    raise HTTPException(status_code=401, detail="API Key 无效或已过期")
                if response.status_code == 403:
                    raise HTTPException(status_code=403, detail="API Key 无权限访问模型列表")
                if response.status_code >= 300:
                    raise HTTPException(status_code=502, detail=f"模型列表接口不可用（HTTP {response.status_code}）")
                data = response.json()
                items = next((data[key] for key in ("data", "models", "list") if isinstance(data.get(key), list)), None) if isinstance(data, dict) and not data.get("error") else None
                if items is None:
                    raise HTTPException(status_code=502, detail="模型列表接口返回异常响应，缺少有效模型列表")
                model_ids = set()
                for item in items:
                    model_id = item if isinstance(item, str) else (item.get("id") or item.get("name") or item.get("model")) if isinstance(item, dict) else None
                    if not isinstance(model_id, str) or not model_id:
                        raise HTTPException(status_code=502, detail="模型列表接口返回异常响应，模型条目无效")
                    model_ids.add(model_id)
                if draft.model not in model_ids:
                    raise HTTPException(status_code=404, detail="连接正常，但模型列表未包含该图片模型（未测试图片生成）")
                return {"ok": True, "type": "success", "message": "连接正常，模型已列出"}
            return await asyncio.wait_for(run_probe(), timeout=PROBE_TIMEOUT)
        except HTTPException:
            raise
        except (httpx.TimeoutException, asyncio.TimeoutError):
            raise HTTPException(status_code=504, detail="模型连接检测超时（45 秒），请检查网络或请求地址")
        except httpx.ConnectError:
            raise HTTPException(status_code=503, detail="无法连接到上游服务，请检查模型或平台请求地址")
        except ValueError:
            raise HTTPException(status_code=502, detail="模型检测接口未返回有效 JSON 或响应格式异常")
        except httpx.HTTPError:
            raise HTTPException(status_code=502, detail="模型连接检测通信异常")
        except Exception:
            # 不回传异常字符串/上游正文，避免泄露 URL 凭据或任意格式的密钥。
            raise HTTPException(status_code=500, detail="模型连接检测失败，服务端处理异常")


    @router.post("/api/generate/text")
    async def generate_text(request: TextGenerateRequest):
        platform = upstream_service.resolve_text_platform(request, settings_service.load_settings(config.settings_file))
        if request.imageUrls:
            # 转换本地图片 URL 为 data URL
            image_urls = []
            for index, image_url in enumerate(request.imageUrls, start=1):
                original_url = image_url.strip()
                if original_url.startswith(("/api/assets/", "/api/projects/")):
                    image_url = await upstream_service.convert_reference_to_data_url(original_url, project_id=request.projectId)
                elif original_url.startswith("data:"):
                    image_url = normalize_image_url(original_url)
                else:
                    # [R-08] 远程地址不再透传给上游（此前走 else 直通，等于把「让上游抓取哪个
                    # 地址」的控制权交出去：内网探测 / 带外外传信道）。
                    image_url = ""
                if not image_url:
                    raise HTTPException(status_code=400, detail=f"第 {index} 张图片地址无效、不支持远程地址或图片超过 {MAX_ASSET_MB}MB")
                image_urls.append(image_url)
            return {"success": True, "text": await upstream_service.request_openai_vision(platform, request.model, image_urls, request.prompt)}
        else:
            return {"success": True, "text": await upstream_service.request_openai_text(platform, request.model, request.prompt)}


    @router.post("/api/translate-optimize")
    async def translate_optimize(request: TranslateOptimizeRequest):
        platform, model = upstream_service.resolve_translation_platform(settings_service.load_settings(config.settings_file))
        if request.action == "translate":
            system_prompt = """你是翻译助手。根据输入内容的主要语言和语义判断合适的目标语言：中文通常译为英文，英文和其他语言通常译为中文；中英文混合内容由你自行判断最自然、最有用的目标语言。保留原意、格式、专有名词和必要的换行。只输出翻译结果，不要解释。"""
        else:
            system_prompt = """你是文本与 AI 生图提示词专家。根据输入内容判断最佳优化方式：普通文本应润色得更清晰、自然、精炼并保留原意；涉及画面、风格、主体或创作意图的内容应扩写为具体、连贯、可直接用于 AI 生图的提示词。不得输出画幅比例、横竖版方向或构图说明。只输出优化结果，不要解释。"""
        text = await upstream_service.request_text_with_fallback(platform, request.text, system_prompt, model)
        return {"success": True, "text": text if request.action == "translate" else strip_prompt_layout_directives(text)}


    @router.post("/api/image-to-text")
    async def image_to_text(request: ImageToTextRequest):
        platform = upstream_service.resolve_text_platform(request, settings_service.load_settings(config.settings_file))
        image_urls = []
        for index, image_url in enumerate(request.imageUrls, start=1):
            original_url = image_url.strip()
            if original_url.startswith(("/api/assets/", "/api/projects/")):
                image_url = await upstream_service.convert_reference_to_data_url(original_url, project_id=request.projectId)
            elif original_url.startswith("data:"):
                image_url = normalize_image_url(original_url)
            else:
                # [R-08] 远程地址不再透传给上游（同 /api/generate/text，两处策略保持一致）
                image_url = ""
            if not image_url:
                raise HTTPException(status_code=400, detail=f"第 {index} 张图片地址无效、不支持远程地址或图片超过 {MAX_ASSET_MB}MB")
            image_urls.append(image_url)
        return {"success": True, "text": await upstream_service.request_openai_vision(platform, request.model, image_urls, request.prompt)}

    return router
