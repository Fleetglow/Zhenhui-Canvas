import asyncio
import base64
import binascii
import ipaddress
import json
import logging
import os
import re
import socket
import ssl
import time
import uuid
from pathlib import Path
from typing import List, Optional
from urllib.parse import urlparse

import httpx
from constants import (
    _BLOCKED_OUTBOUND_NETWORKS,
    _BLOCKED_OUTBOUND_SUFFIXES,
    AGENT_SYSTEM_PROMPT,
    AGENT_TOOLS,
    GENERATION_TIMEOUT,
    INITIAL_POLL_DELAY,
    MAX_ASSET_MB,
    MULTI_IMAGE_OUTPUT_INSTRUCTION,
    POLL_INTERVAL,
    POLL_MAX_ERRORS,
    PROBE_TIMEOUT,
)
from fastapi import HTTPException, UploadFile
from models import (
    MAX_REFERENCE_IMAGES,
    AgentChatRequest,
    ImageGenerateRequest,
    PlatformValidationDraft,
    ModelConnectionDraft,
    TextGenerateRequest,
)
from upstream.adapt import (
    MAX_ASSET_BYTES,
    _ensure_key_decryptable,
    extract_chat_content,
    image_model_capabilities,
    normalize_image_url,
)
from services.agent_runtime import AgentToolDispatcher, READ_ONLY_TOOLS
from utils import (
    IMAGE_MIME_EXTENSIONS,
    atomic_write_bytes,
    mask_payload,
    mask_secrets,
    raise_for_upstream,
    sniff_image_mime,
    upstream_error_message,
)


logger = logging.getLogger(__name__)

class ModelUnavailableError(HTTPException):
    """上游明确拒绝该模型（403/404），可换同平台其他候选模型重试"""

    def __init__(self, model, status):
        super().__init__(status_code=502, detail=f"模型 {model} 在上游不可用（HTTP {status}），请在 API 配置中更换模型")


class UpstreamService:
    def __init__(self, app, assets, config, settings):
        self.app = app
        self.assets = assets
        self.config = config
        self.settings = settings

    def client_for(self, connection_mode="system"):
        # 每次出站读取当前代理；独立上下文避免切换设置时关闭在途请求。
        try:
            verify = True
            if connection_mode == "direct":
                if os.environ.get("SSL_CERT_FILE"):
                    verify = ssl.create_default_context(cafile=os.environ["SSL_CERT_FILE"])
                elif os.environ.get("SSL_CERT_DIR"):
                    verify = ssl.create_default_context(capath=os.environ["SSL_CERT_DIR"])
            return httpx.AsyncClient(
                trust_env=connection_mode != "direct",
                verify=verify,
                timeout=httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0),
                limits=httpx.Limits(max_connections=100, max_keepalive_connections=20),
                follow_redirects=False,
                event_hooks={"request": [self._outbound_request_hook]},
            )
        except ImportError:
            raise HTTPException(status_code=502, detail="系统代理缺少 SOCKS 支持组件，请调整代理配置或将此平台切换为强制直连") from None
        except (ValueError, httpx.InvalidURL, OSError):
            raise HTTPException(status_code=502, detail="网络连接配置无效，请检查系统或环境代理及 SSL_CERT_FILE、SSL_CERT_DIR 证书配置；若为代理问题，可尝试强制直连") from None

    async def request(self, connection_mode, method, url, **kwargs):
        async with self.client_for(connection_mode) as client:
            return await client.request(method, url, **kwargs)

    async def read_upload_limited(self, file: UploadFile, limit: int = MAX_ASSET_BYTES) -> bytes:
        chunks = []
        total = 0
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise HTTPException(status_code=400, detail=f"图片为空或超过 {MAX_ASSET_MB}MB")
            chunks.append(chunk)
        content = b"".join(chunks)
        if not content:
            raise HTTPException(status_code=400, detail=f"图片为空或超过 {MAX_ASSET_MB}MB")
        return content


    def _blocked_outbound_ip(self, value: str) -> bool:
        """
        [§6.4] 判断 IP 地址是否在出站黑名单中。
    
        处理 IPv4-mapped IPv6（::ffff:192.168.1.1）：归一化为 IPv4 后再判断，
        避免伪装绕过（例如用 ::ffff:169.254.169.254 访问云元数据）。
        """
        try:
            address = ipaddress.ip_address(value)
            # [§6.4] IPv4-mapped IPv6 归一化：::ffff:192.168.1.1 -> 192.168.1.1
            # [审查修正] ipv4_mapped 属性只存在于 IPv6Address，IPv4Address 没有此属性
            if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
                address = address.ipv4_mapped
        except ValueError:
            return False
        return any(address in network for network in _BLOCKED_OUTBOUND_NETWORKS)


    async def validate_outbound_url(self, url: str) -> None:
        """
        [P0-9] 出站前校验目标地址；对域名做一次 DNS 解析并复检解析出的 IP。
    
        [§6.4] 注意：这只能防止**钩子调用时**解析到内网 IP 的情况，无法完全防御 DNS rebinding
        （攻击者可在钩子解析后、httpx 实际建连前修改 DNS 记录指向内网）。完全闭合需要在 socket
        层拦截实际连接的 IP（需自定义 httpx transport）。当前实现已覆盖常见误用场景。
    
        用 loop.getaddrinfo 而非 socket.getaddrinfo：httpx 的请求钩子在事件循环里被 await，
        同步解析会阻塞整个事件循环。
        """
        parsed = urlparse(url)
        host = (parsed.hostname or "").strip().lower()
        if not host:
            return
        if host.endswith(_BLOCKED_OUTBOUND_SUFFIXES):
            raise HTTPException(status_code=400, detail="不允许访问内网或本地域名地址")
        if self._blocked_outbound_ip(host):
            raise HTTPException(status_code=400, detail="不允许访问内网或元数据地址")
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        try:
            infos = await asyncio.get_running_loop().getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
        except (OSError, ValueError):
            return  # 解析失败交给 httpx 自己报连接错误，避免把 DNS 故障伪装成策略拦截
        for info in infos:
            if self._blocked_outbound_ip(info[4][0]):
                logger.warning("[P0-9] 出站目标解析到内网地址，已拦截: %s -> %s", host, info[4][0])
                raise HTTPException(status_code=400, detail="不允许访问内网或元数据地址")


    async def _outbound_request_hook(self, request: httpx.Request) -> None:
        """挂在 AsyncClient 的 request 事件上，覆盖所有出站请求（含 api/* 模块）。

        注意：httpx 的 AsyncClient 会 `await hook(request)`，钩子必须是协程。
        """
        await self.validate_outbound_url(str(request.url))


    def model_platform(self, platform, model_id):
        model = (platform.get("modelSettings") or {}).get(model_id) or {}
        return {**platform, "baseURL": model.get("baseURL") or platform.get("baseURL"), "apiKey": model.get("apiKey") or platform.get("apiKey")}

    def resolve_image_platform(self, request: ImageGenerateRequest, settings):
        platform = next((item for item in settings.get("platforms", []) if item.get("id") == request.platformId), None)
        if not platform:
            raise HTTPException(status_code=400, detail="图片生成平台不可用")
        if request.model not in platform.get("imageModels", []):
            raise HTTPException(status_code=400, detail="图片生成模型不可用")
        platform = self.model_platform(platform, request.model)
        base_url = str(platform.get("baseURL") or "").strip()
        parsed_url = urlparse(base_url)
        if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc or not str(platform.get("apiKey") or "").strip():
            raise HTTPException(status_code=400, detail="图片生成平台请求配置不完整")
        _ensure_key_decryptable(str(platform.get("apiKey") or "").strip(), "图片生成平台")
        return platform


    def resolve_text_platform(self, request: TextGenerateRequest, settings):
        platform = next((item for item in settings.get("platforms", []) if item.get("id") == request.platformId), None)
        if not platform:
            raise HTTPException(status_code=400, detail="文本生成平台不可用")
        if request.model not in platform.get("textModels", []):
            raise HTTPException(status_code=400, detail="文本生成模型不可用")
        platform = self.model_platform(platform, request.model)
        parsed_url = urlparse(str(platform.get("baseURL") or "").strip())
        if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc or not str(platform.get("apiKey") or "").strip():
            raise HTTPException(status_code=400, detail="文本生成平台请求配置不完整")
        _ensure_key_decryptable(str(platform.get("apiKey") or "").strip(), "文本生成平台")
        return platform


    def resolve_translation_platform(self, settings):
        platform = settings.get("translationPlatform")
        if not platform:
            raise HTTPException(status_code=400, detail="请先在 API 配置的翻译优化中配置可用的默认模型")
        model = next((str(item).strip() for item in platform.get("textModels", []) if str(item).strip()), "")
        selected = self.model_platform(platform, model)
        parsed_url = urlparse(str(selected.get("baseURL") or "").strip())
        if not model or parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc or not str(selected.get("apiKey") or "").strip():
            raise HTTPException(status_code=400, detail="请先在 API 配置的翻译优化中配置可用的默认模型")
        _ensure_key_decryptable(str(selected.get("apiKey") or "").strip(), "翻译优化平台")
        return platform, model


    def text_model_candidates(self, platform, requested):
        """首选调用方指定（或平台默认）的模型，其余按平台已配置顺序跟随"""
        configured = [str(item).strip() for item in platform.get("textModels", []) if str(item).strip()]
        requested = str(requested or "").strip()
        return [requested, *(model for model in configured if model != requested)] if requested else configured


    async def request_openai_text(self, platform, model: str, prompt: str, system_prompt: str = ""):
        base_url = platform["baseURL"].rstrip("/")
        url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"
        messages = ([{"role": "system", "content": system_prompt}] if system_prompt else []) + [{"role": "user", "content": prompt}]
        try:
            response = await self.request(
                platform.get("connectionMode", "system"), "POST", url,
                headers={"Authorization": f"Bearer {platform['apiKey']}", "Content-Type": "application/json"},
                json={"model": model, "messages": messages},
            )
            if response.status_code in {403, 404}:
                raise ModelUnavailableError(model, response.status_code)
            if response.status_code >= 400:
                raise HTTPException(status_code=502, detail=f"文本生成上游返回 HTTP {response.status_code}")
            raw = response.json()
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail="文本生成超时")
        except httpx.ConnectError:
            raise HTTPException(status_code=503, detail="无法连接到文本生成服务")
        result = extract_chat_content(raw)
        return result["content"] if isinstance(result, dict) else result


    async def probe_text_model(self, base_url: str, api_key: str, model: str, connection_mode="system"):
        """单次最小请求；不重试、不返回或保存生成内容。总时限由检测入口控制。"""
        url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"
        # 已知 OpenAI 推理系列使用包含 reasoning 的总输出预算。
        budget_field = "max_completion_tokens" if re.match(r"^(?:gpt-5|o[134])(?:[.-]|$)", model.lower()) else "max_tokens"
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        response = await self.request(
            connection_mode, "POST", url,
            headers=headers,
            json={"model": model, "messages": [{"role": "user", "content": "Hi"}], "stream": False, budget_field: 1},
            timeout=PROBE_TIMEOUT,
        )
        if response.status_code == 401:
            raise HTTPException(status_code=401, detail="API Key 无效或已过期")
        if response.status_code == 403:
            raise HTTPException(status_code=403, detail="API Key 无权访问该文本模型")
        if response.status_code in {400, 422}:
            raise HTTPException(status_code=502, detail=f"文本检测请求被拒绝（HTTP {response.status_code}），请检查模型 ID 或是否支持 {budget_field}=1")
        if response.status_code >= 300:
            raise HTTPException(status_code=502, detail=f"文本检测请求失败（HTTP {response.status_code}）")
        raw = response.json()
        choices = raw.get("choices") if isinstance(raw, dict) and not raw.get("error") else None
        choice = choices[0] if isinstance(choices, list) and choices and isinstance(choices[0], dict) else None
        message = choice.get("message") if choice else None
        if not isinstance(message, dict) or message.get("role") != "assistant" or choice.get("finish_reason") not in {"stop", "length"}:
            raise HTTPException(status_code=502, detail="文本检测接口返回异常响应，缺少有效的完成结果")
        content = message.get("content")
        if (content is None or (isinstance(content, str) and not content.strip())) and choice.get("finish_reason") == "length":
            return {"ok": True, "type": "warning", "message": "连接正常，文本请求已被接受，但最小输出预算内未返回文本"}
        # 复用文本解析规则，不要求回复特定单词；解析产物立即丢弃。
        extract_chat_content(raw)
        return {"ok": True, "type": "success", "message": "连接正常，文本请求测试通过"}


    async def request_openai_vision(self, platform, model: str, image_urls: List[str], prompt: str):
        base_url = platform["baseURL"].rstrip("/")
        url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"
        content = [{"type": "text", "text": f"{prompt.strip()}\n\n{MULTI_IMAGE_OUTPUT_INSTRUCTION}" if len(image_urls) > 1 else prompt}]
        content.extend({"type": "image_url", "image_url": {"url": image_url}} for image_url in image_urls)
        try:
            response = await self.request(
                platform.get("connectionMode", "system"), "POST", url,
                headers={
                    "Authorization": f"Bearer {platform['apiKey']}",
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                },
                json={"model": model, "messages": [{"role": "user", "content": content}], "stream": False},
                )
            if response.status_code >= 400:
                try:
                    error_body = response.json()
                except ValueError:
                    error_body = {}
                error_text = json.dumps(error_body, ensure_ascii=False).lower()
                if response.status_code in {400, 404} and any(
                    keyword in error_text for keyword in ("image", "vision", "multimodal", "modality", "图片", "视觉")
                ):
                    raise HTTPException(status_code=400, detail="当前文本模型不支持图片输入，请选择视觉模型")
                if response.status_code in {403, 404}:
                    raise ModelUnavailableError(model, response.status_code)
                raise HTTPException(status_code=502, detail=f"图像理解上游返回 HTTP {response.status_code}")
            raw = response.json()
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail="图像理解超时")
        except httpx.ConnectError:
            raise HTTPException(status_code=503, detail="无法连接到图像理解服务")
        except ValueError:
            content_type = response.headers.get("Content-Type", "未知")
            raise HTTPException(status_code=502, detail=f"图像理解上游未返回有效 JSON（Content-Type: {content_type}）")
        except (httpx.DecodingError, httpx.RemoteProtocolError) as error:
            # [R-1] 异常字符串可能带完整请求 URL（含 userinfo 凭据），回带前先过脱敏
            message = mask_secrets(" ".join(str(error).split()))[:200]
            detail = f"图像理解响应传输异常（{type(error).__name__}）：{message}" if message else f"图像理解响应传输异常（{type(error).__name__}）"
            raise HTTPException(status_code=502, detail=detail)
        except httpx.HTTPError as error:
            raise HTTPException(status_code=502, detail=f"图像理解请求通信异常（{type(error).__name__}）")
        result = extract_chat_content(raw)
        return result["content"] if isinstance(result, dict) else result


    async def request_text_with_fallback(self, platform, prompt, system_prompt="", requested=None):
        """仅用于翻译/优化：平台未由用户逐节点指定模型，首选失效时按配置顺序换下一个候选。

        文本节点(含图片理解)不走这里——用户显式选了模型就必须用它，失效时直接报错，
        否则会出现「选了 claude 实际调 gpt」这类静默换模型。
        """
        last_error = None
        for model in self.text_model_candidates(platform, requested):
            try:
                return await self.request_openai_text(self.model_platform(platform, model), model, prompt, system_prompt)
            except ModelUnavailableError as error:
                logger.warning(f"翻译优化模型不可用，自动改用下一个候选: {model}")
                last_error = error
        raise last_error


    def parse_agent_payload(self, content: str):
        text = content.strip()
        if text.startswith("```"):
            text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE)
        try:
            payload = json.loads(text)
        except ValueError:
            start = text.find("{")
            if start < 0:
                raise HTTPException(status_code=502, detail="Agent 未返回有效 JSON")
            try:
                payload, _ = json.JSONDecoder().raw_decode(text[start:])
            except ValueError as error:
                raise HTTPException(status_code=502, detail="Agent 未返回有效 JSON") from error
        if not isinstance(payload, dict):
            raise HTTPException(status_code=502, detail="Agent 响应格式无效")
        reply = str(payload.get("reply") or "").strip()
        protocol_version = payload.get("protocolVersion", 2)
        if not isinstance(protocol_version, int) or protocol_version not in {1, 2}:
            protocol_version = 2
        operations = payload.get("operations") if isinstance(payload.get("operations"), list) else []
        clean = []
        for item in operations[:60]:
            if not isinstance(item, dict) or item.get("tool") not in AGENT_TOOLS or not isinstance(item.get("args", {}), dict):
                continue
            clean.append({"tool": item["tool"], "args": item.get("args", {})})
        if any(item["tool"] == "ask_user" for item in clean):
            question = next(item for item in clean if item["tool"] == "ask_user")
            clean = [item for item in clean if item["tool"] == "plan_update"] + [question]
        return {
            "protocolVersion": protocol_version,
            "reply": reply or ("已准备好画布操作。" if clean else "请补充你的创作需求。"),
            "operations": clean,
        }


    async def request_openai_agent(self, platform, request: AgentChatRequest):
        base_url = platform["baseURL"].rstrip("/")
        url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"
        system = f"{AGENT_SYSTEM_PROMPT}\n当前界面图片模型：{request.imagePlatformId or '未选择'} / {request.imageModel or '未选择'}。"
        messages = [{"role": "system", "content": system}]
        for item in request.history[-24:]:
            role = item.get("role")
            content = str(item.get("content") or "").strip()
            if role in {"user", "assistant"} and content:
                messages.append({"role": role, "content": content[:12000]})

        summaries = []
        image_urls = []
        for attachment in request.attachments:
            summaries.append({
                "nodeId": attachment.get("nodeId"),
                "type": attachment.get("type"),
                "text": str(attachment.get("text") or "")[:12000],
                "prompt": str(attachment.get("prompt") or "")[:12000],
                "params": attachment.get("params") if isinstance(attachment.get("params"), dict) else {},
                "connections": attachment.get("connections") if isinstance(attachment.get("connections"), list) else [],
            })
            for image_url in attachment.get("imageUrls", []) if isinstance(attachment.get("imageUrls"), list) else []:
                if len(image_urls) >= MAX_REFERENCE_IMAGES:
                    raise HTTPException(status_code=400, detail=f"对话参考图最多支持 {MAX_REFERENCE_IMAGES} 张，请先移除多余图片")
                original = str(image_url or "").strip()
                if original.startswith(("/api/assets/", "/api/projects/")):
                    original = await self.convert_reference_to_data_url(original, project_id=request.projectId)
                elif original.startswith("data:"):
                    # [R-08] 与其余路径同一份校验：此前 data: 无校验直接进上游
                    original = normalize_image_url(original)
                if original.startswith("data:image/"):
                    image_urls.append(original)
                else:
                    # 画布节点的图片一律是本地资源，走到这里说明数据异常（远程地址 / 非法内联图）。
                    # 这条路径只是「给模型的上下文」，不把远程地址交出去即可；为一张附件让整轮
                    # 对话失败不划算，故只记日志、不抛错（用户主动指定的参考图见 generate_image_result）。
                    logger.warning("Agent 附件图片已忽略（非本地资源或内联图非法）: %s", original[:200])

        user_text = request.message.strip()
        if summaries:
            user_text += "\n\n用户主动附加的节点：\n" + json.dumps(summaries, ensure_ascii=False)
        dispatcher = AgentToolDispatcher(request.canvasContext)
        if request.canvasContext and request.canvasContext.get("readAllowed") is not False:
            canvas_state = dispatcher.read("canvas_get_state", {"limit": 100})
            user_text += "\n\n服务端画布上下文（只读，后续工具结果以此为准）：\n" + json.dumps(canvas_state, ensure_ascii=False)
        elif request.canvasContext and request.canvasContext.get("readAllowed") is False:
            user_text += "\n\n用户未选中节点，也未要求读取画布；本轮禁止调用 canvas_* 读取工具，不得猜测画布内容。"
        if image_urls:
            if len(image_urls) > 1:
                user_text += f"\n\n本轮附加了 {len(image_urls)} 张图片，请按顺序读取并考虑全部图片，不要只读取第一张。"
            content = [{"type": "text", "text": user_text}]
            content.extend({"type": "image_url", "image_url": {"url": image_url}} for image_url in image_urls)
        else:
            content = user_text
        messages.append({"role": "user", "content": content})
        try:
            response = await self.request(platform.get("connectionMode", "system"), "POST", url, headers={"Authorization": f"Bearer {platform['apiKey']}", "Content-Type": "application/json"}, json={"model": request.model, "messages": messages})
            if image_urls and response.status_code in {400, 404}:
                try:
                    error_text = json.dumps(response.json(), ensure_ascii=False).lower()
                except ValueError:
                    error_text = response.text.lower()
                if any(keyword in error_text for keyword in ("image", "vision", "multimodal", "modality", "图片", "视觉")):
                    raise HTTPException(status_code=400, detail="当前 Agent 文本模型不支持图片输入，请在右下角更换视觉模型")
            raise_for_upstream(response, "Agent 请求失败")
            extracted = extract_chat_content(response.json())
            parsed = self.parse_agent_payload(extracted["content"] if isinstance(extracted, dict) else extracted)
            if any(op["tool"] in {"generate_images", "create_node", "update_node"} for op in parsed["operations"]) and not re.search(r"\d{1,2}\s*[:：]\s*\d{1,2}", request.message.split("\n\n上一轮")[0]):
                layout_phrase = r"[，,；;]?\s*(?:竖版|横版|画幅比例|宽高比|比例)\s*[:：]?\s*\d{1,2}\s*[:：]\s*\d{1,2}"
                for operation in parsed["operations"]:
                    if operation["tool"] not in {"generate_images", "create_node", "update_node"}:
                        continue
                    args = operation["args"]
                    for source in (args, args.get("params"), args.get("patch")):
                        if isinstance(source, dict) and isinstance(source.get("prompt"), str):
                            source["prompt"] = re.sub(layout_phrase, "", source["prompt"]).strip(" ，,；;")
                parsed["reply"] = re.sub(layout_phrase, "", parsed["reply"]).strip(" ，,；;")
            tool_results = []
            tool_checks = []
            validated_operations = []
            for operation in parsed["operations"]:
                check = dispatcher.dispatch(operation["tool"], operation["args"])
                check = {**check, "operation": operation}
                tool_checks.append(check)
                if operation["tool"] in READ_ONLY_TOOLS:
                    tool_results.append({"tool": operation["tool"], **check})
                if check.get("ok") or check.get("error", {}).get("code") == "approval_required":
                    validated_operations.append(operation)
            parsed["operations"] = validated_operations
            if tool_results:
                parsed["toolResults"] = tool_results
            if tool_checks:
                parsed["toolChecks"] = tool_checks
            if isinstance(extracted, dict) and extracted.get("thinking"):
                parsed["thinking"] = extracted["thinking"]
            return parsed
        except HTTPException:
            raise
        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail="Agent 请求超时")
        except httpx.ConnectError:
            raise HTTPException(status_code=503, detail="无法连接到 Agent 文本模型")
        except (httpx.HTTPError, ValueError):
            raise HTTPException(status_code=502, detail="Agent 服务响应无效")


    async def submit_apimart_task(self, platform, model: str, prompt: str, width: int, height: int, resolution: str, reference_images: List[str], size: Optional[str] = None, *, background: Optional[str] = None, mask: Optional[str] = None):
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
            "size": size or f"{width}x{height}",
            "resolution": resolution,
            "official_fallback": False,
        }
    
        if mask and (not image_model_capabilities(platform, model)["mask"] or not reference_images):
            raise HTTPException(status_code=400, detail="原生蒙版需要支持的模型及原图")
        if reference_images:
            # shortcut: 暂沿用 Data URL，若平台拒绝则接入上传接口获取公网 URL。
            body["image_urls"] = reference_images
        if mask:
            body["mask_url"] = mask
        if background is not None:
            body["background"] = background
            if background == "transparent":
                body["output_format"] = "png"
    
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
    
        try:
            response = await self.request(platform.get("connectionMode", "system"), "POST", submit_url, headers=headers, json=body)
        except httpx.HTTPError as error:
            # [R-15b] 不能把异常原文直接抛出去：httpx 的错误串带完整 URL，而 baseURL 允许
            # 内嵌凭据（https://user:pass@host），异常会经 job["error"] 回给前端并落盘。
            logger.warning("[R-15b] 提交上游任务失败: %s", mask_payload({"url": submit_url, "error": str(error)}))
            raise HTTPException(status_code=502, detail=f"图片生成任务提交失败（{type(error).__name__}）") from error
        raise_for_upstream(response, "图片生成任务提交失败")
        raw = response.json()
    
        # 提取 task_id
        data = raw.get("data", [])
        if not data or not isinstance(data, list):
            # [P0-9] 不再回带上游响应正文（可能含内网信息），原文只写日志
            logger.error("[P0-9] 上游未返回任务ID: %s", mask_secrets(str(raw))[:500])
            raise HTTPException(status_code=502, detail="上游未返回任务ID")
    
        task_id = data[0].get("task_id")
        if not task_id:
            logger.error("[P0-9] 上游未返回 task_id: %s", mask_secrets(str(raw))[:500])
            raise HTTPException(status_code=502, detail="上游未返回 task_id")
    
        return str(task_id)


    async def poll_apimart_task(self, platform, task_id: str):
        """轮询 APIMart 任务直到完成"""
        base_url = platform["baseURL"].rstrip("/")
        api_key = platform["apiKey"]
    
        # 构造正确的任务URL
        if base_url.endswith("/v1"):
            task_url = f"{base_url}/tasks/{task_id}"
        else:
            task_url = f"{base_url}/v1/tasks/{task_id}"
    
        headers = {"Authorization": f"Bearer {api_key}"}
        deadline = time.monotonic() + GENERATION_TIMEOUT
        consecutive_errors = 0
        await asyncio.sleep(INITIAL_POLL_DELAY)
        while time.monotonic() < deadline:
            try:
                response = await self.request(platform.get("connectionMode", "system"), "GET", task_url, headers=headers)
            except httpx.HTTPError as error:
                # [R-15b] 同 submit：异常原文带 URL，可能内嵌凭据，脱敏后再记录/抛出。
                # 瞬时网络抖动不再立刻判死：连续失败达到 POLL_MAX_ERRORS 才抛，
                # 否则一次抖动就让整个生成任务 502（上游其实还在正常跑）。
                consecutive_errors += 1
                logger.warning("[R-15b] 轮询上游任务失败（连续第 %s 次）: %s",
                               consecutive_errors, mask_payload({"url": task_url, "error": str(error)}))
                if consecutive_errors >= POLL_MAX_ERRORS:
                    raise HTTPException(status_code=502, detail=f"图片生成任务轮询失败（{type(error).__name__}）") from error
                await asyncio.sleep(POLL_INTERVAL)
                continue
            consecutive_errors = 0
            raise_for_upstream(response, "图片生成任务轮询失败")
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


    async def request_openai_image(self, platform, model: str, prompt: str, width: int, height: int, quality: str, reference_images: List[str], size: Optional[str] = None, background: Optional[str] = None, mask: Optional[str] = None):
        base_url = platform["baseURL"].rstrip("/")
        generation_url = f"{base_url}/images/generations" if base_url.endswith("/v1") else f"{base_url}/v1/images/generations"
        edit_url = f"{base_url}/images/edits" if base_url.endswith("/v1") else f"{base_url}/v1/images/edits"
        body = {
            "model": model,
            "prompt": prompt,
            "n": 1,
            "size": size or f"{width}x{height}",
        }
        capabilities = image_model_capabilities(platform, model)
        if background is not None:
            if not capabilities["background"]:
                raise HTTPException(status_code=400, detail="当前模型或接口未确认支持原生背景设置")
            body.update(background=background, output_format="png")
        if mask and (not capabilities["mask"] or not reference_images):
            raise HTTPException(status_code=400, detail="原生蒙版需要支持的模型及原图")
        if "gpt-image-2" not in model.lower():
            body["response_format"] = "url"
        quality_value = {"低": "low", "中": "medium", "高": "high"}.get(quality)
        if quality_value:
            body["quality"] = quality_value
        headers = {"Authorization": f"Bearer {platform['apiKey']}", "Content-Type": "application/json"}
        if reference_images:
            files = []
            for index, reference in enumerate(reference_images):
                if reference.startswith("data:"):
                    # [M-05] 与 `normalize_image_url` 对齐：只认 image/*。此前这里是
                    # `([^;,]+)`，会放行 `data:text/html;base64,...` 这类非图片内容。
                    #
                    # 可达性已追到底：**当前不可达** —— 所有调用路径（含任务恢复）都会先经
                    # `generate_image_result` 里的 `convert_reference_to_data_url`，而它已经用
                    # 严格版 `normalize_image_url` 校验过，非 image/* 在 400 处就被拒了。
                    # 收紧这里是纵深防御：万一将来有人绕过前置过滤，这里不该成为第二个口子。
                    match = re.fullmatch(r"data:(image/[^;,]+);base64,(.+)", reference, re.DOTALL | re.IGNORECASE)
                    if not match:
                        continue
                    try:
                        content = base64.b64decode(match.group(2), validate=True)
                    except (ValueError, binascii.Error):
                        continue
                    mime = match.group(1).lower()
                else:
                    downloaded = await self.request(platform.get("connectionMode", "system"), "GET", reference)
                    raise_for_upstream(downloaded, "参考图下载失败")
                    content = downloaded.content
                    mime = downloaded.headers.get("Content-Type", "image/png").split(";", 1)[0].lower()
                if not content or len(content) > MAX_ASSET_BYTES:
                    continue
                extension = IMAGE_MIME_EXTENSIONS.get(mime, "png")
                files.append(("image", (f"reference-{index}.{extension}", content, mime)))
            if not files:
                raise HTTPException(status_code=400, detail="没有可用于 OpenAI 编辑接口的参考图")
            data = {"model": model, "prompt": prompt, "n": "1", "size": size or f"{width}x{height}"}
            if quality_value:
                data["quality"] = quality_value
            if background is not None:
                data.update(background=background, output_format="png")
            if mask:
                mask_content = base64.b64decode(mask.split(",", 1)[1], validate=True)
                files.append(("mask", ("mask.png", mask_content, "image/png")))
            response = await self.request(platform.get("connectionMode", "system"), "POST", edit_url, headers={"Authorization": f"Bearer {platform['apiKey']}"}, data=data, files=files)
        else:
            response = await self.request(platform.get("connectionMode", "system"), "POST", generation_url, headers=headers, json=body)
        raise_for_upstream(response, "OpenAI 图片生成失败")
        try:
            raw = response.json()
        except ValueError as error:
            raise HTTPException(status_code=502, detail="OpenAI 图片生成返回了无效 JSON") from error
        if isinstance(raw, dict) and any(key in raw for key in ("error", "detail", "message")):
            raise HTTPException(status_code=502, detail=f"OpenAI 图片生成失败：{upstream_error_message(raw)}")
        images = raw.get("data") if isinstance(raw, dict) else None
        if not isinstance(images, list) or not images or not isinstance(images[0], dict):
            raise HTTPException(status_code=502, detail="OpenAI 生图接口没有返回图片数据")
        if images[0].get("url"):
            return {"type": "url", "value": images[0]["url"]}
        if images[0].get("b64_json"):
            return {"type": "b64", "value": images[0]["b64_json"]}
        raise HTTPException(status_code=502, detail="无法识别 OpenAI 生图返回格式")


    def save_base64_image_to_output(self, value: str, project_id: Optional[str] = None):
        try:
            content = base64.b64decode(value, validate=True)
        except (ValueError, binascii.Error) as error:
            raise HTTPException(status_code=502, detail="OpenAI 返回的图片数据无效") from error
        if not content or len(content) > MAX_ASSET_BYTES:
            raise HTTPException(status_code=502, detail=f"OpenAI 返回的图片为空或超过 {MAX_ASSET_MB}MB")
        extension = IMAGE_MIME_EXTENSIONS.get(sniff_image_mime(content), "png")  # [R14] 扩展名统一由魔数嗅探
        filename = f"generated_{uuid.uuid4().hex[:10]}.{extension}"
        output_dir = self.assets.project_assets(project_id) / "output" if project_id else self.config.asset_dir / "output"
        output_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_bytes(output_dir / filename, content)  # [R14] tmp+replace 原子写
        return f"/api/projects/{project_id}/assets/output/{filename}" if project_id else f"/api/assets/output/{filename}"


    async def download_image_to_output(self, url: str, width: int, height: int, project_id: Optional[str] = None, connection_mode="system"):
        """下载图片到本地 output 目录。

        流式读取 + 累计超限即断：上限检查发生在下载过程中而非完成后，
        防止异常大的上游响应（或恶意 Content-Length）先把整个响应体装进内存。
        """
        too_large = HTTPException(status_code=502, detail=f"生成图片下载为空或超过 {MAX_ASSET_MB}MB")

        async def _download_limited():
            chunks = []
            received = 0
            async with client.stream("GET", url) as response:
                if not response.is_success:
                    await response.aread()  # 错误体体积小，读出后才能提取上游错误信息
                    raise_for_upstream(response, "生成图片下载失败")
                declared = response.headers.get("Content-Length") or ""
                if declared.isdigit() and int(declared) > MAX_ASSET_BYTES:
                    raise too_large
                async for chunk in response.aiter_bytes():
                    received += len(chunk)
                    if received > MAX_ASSET_BYTES:
                        raise too_large
                    chunks.append(chunk)
            return b"".join(chunks), (response.headers.get("Content-Type") or "")

        async with self.client_for(connection_mode) as client:
            content, content_type = await _download_limited()
        if not content:
            raise too_large
        mime = sniff_image_mime(content) or sniff_image_mime(content, content_type)
        extension = IMAGE_MIME_EXTENSIONS.get(mime, "png")  # [R14] 魔数优先、声明兜底
        filename = f"generated_{uuid.uuid4().hex[:10]}.{extension}"
        output_dir = self.assets.project_assets(project_id) / "output" if project_id else self.config.asset_dir / "output"
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / filename
        atomic_write_bytes(output_path, content)  # [R14] tmp+replace 原子写
        return f"/api/projects/{project_id}/assets/output/{filename}" if project_id else f"/api/assets/output/{filename}"


    def prepare_masked_images(self, reference: str, mask: str):
        """原图不缩小；蒙版透明区域重绘，尺寸不一致直接报错。在线程中调用。"""
        from io import BytesIO
        from PIL import Image, ImageOps

        try:
            image_content = base64.b64decode(reference.split(",", 1)[1], validate=True)
            mask_content = base64.b64decode(mask.split(",", 1)[1], validate=True)
            with Image.open(BytesIO(image_content)) as image, Image.open(BytesIO(mask_content)) as mask_image:
                image = ImageOps.exif_transpose(image).convert("RGBA")
                if mask_image.format != "PNG" or not ("A" in mask_image.getbands() or "transparency" in mask_image.info):
                    raise HTTPException(status_code=400, detail="蒙版必须是含透明通道的 PNG 图片")
                if image.size != mask_image.size:
                    raise HTTPException(status_code=400, detail="蒙版尺寸必须与原图一致，请重新创建局部重绘")
                mask_image = mask_image.convert("RGBA")
                if mask_image.getchannel("A").getextrema()[0] != 0:
                    raise HTTPException(status_code=400, detail="蒙版没有透明的重绘区域，请重新涂抹")
                encoded = []
                for item, limit in ((image, MAX_ASSET_BYTES), (mask_image, 4 * 1024 * 1024)):
                    buffer = BytesIO()
                    item.save(buffer, format="PNG")
                    content = buffer.getvalue()
                    if len(content) >= limit:
                        raise HTTPException(status_code=400, detail="原图超过 50MB 或蒙版达到 4MB，请减小图片后重试")
                    encoded.append(f"data:image/png;base64,{base64.b64encode(content).decode('ascii')}")
                return encoded
        except (OSError, ValueError, IndexError, binascii.Error) as error:
            raise HTTPException(status_code=400, detail="原图或蒙版无法解码，请重新创建局部重绘") from error


    def _encode_reference_image(self, path: Path, max_size: Optional[int]) -> str:
        """同步的「解码 → 重采样 → 编码 base64」——**必须**经 `asyncio.to_thread` 调用。

        [C-01] 这段原本直接写在 `convert_reference_to_data_url`（async）里，一次请求最多
        16 张参考图，每张数百毫秒的纯 CPU 工作把整个事件循环按住：所有并发请求、SSE 心跳、
        任务轮询一起停摆。本项目「后端即整个应用」，等于界面冻结。项目已有 `to_thread`
        惯例（persist / prune / tkinter 选择器共 5 处），这里属**漏用**。

        拆成同步函数是为了让 `to_thread` 有干净的边界：它只碰文件与内存，不读全局状态。
        """
        from io import BytesIO

        from PIL import Image, ImageOps
        with Image.open(path) as img:
            img.load()
            if max_size is None:
                img = ImageOps.exif_transpose(img)
            elif max(img.size) > max_size:
                img.thumbnail((max_size, max_size), Image.LANCZOS)
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGBA" if "A" in img.getbands() or "transparency" in img.info else "RGB")
            buffer = BytesIO()
            format_name = "PNG" if max_size is None or img.mode == "RGBA" else "JPEG"
            img.save(buffer, format=format_name, quality=88 if format_name == "JPEG" else None)
            mime = "image/png" if format_name == "PNG" else "image/jpeg"
            return f"data:{mime};base64,{base64.b64encode(buffer.getvalue()).decode('ascii')}"


    async def convert_reference_to_data_url(self, ref_url: str, max_size: Optional[int] = 1536, project_id: Optional[str] = None):
        """将本地参考图转换为 data URL。

        R-08 安全约束：只接受本机资源（/api/... 路径）与已内联的 ``data:`` URL。
        远程 http(s) URL 拒绝——参考图 URL 会被原样转发给上游图片服务，
        透传任意远程地址等于把「让上游去抓取哪个 URL」的控制权交出去，
        既构成对内网的探测信道，也可能被用来把本地元数据带出带外。

        拒绝一律**抛 400 而不是返回空串**：调用方都用 ``if data_url:`` 静默过滤，
        返回空串会让用户看到「参考图莫名不生效」，安全限制不该以静默降级为代价。
        唯一保留返回空串的情形是「本地文件已不存在」——那属于历史数据漂移，
        让任务继续跑比让它失败更合理。
        """
        if not ref_url:
            return ""
        if ref_url.startswith("data:"):
            if not normalize_image_url(ref_url):
                raise HTTPException(status_code=400, detail=f"参考图不是有效的内联图片（需为 image/* 的 base64 data URL，且不超过 {MAX_ASSET_MB}MB）")
            return ref_url
        if ref_url.startswith(("http://", "https://")):
            logger.warning("拒绝将远程参考图 URL 转发给上游图片服务（潜在带外外传/探测信道）: %s", ref_url[:200])
            raise HTTPException(status_code=400, detail="参考图不支持远程地址，请先保存为本地资源后再使用")
        if ref_url.startswith("/api/projects/"):
            parts = ref_url.split("/")
            if len(parts) < 7:
                raise HTTPException(status_code=400, detail="参考图地址无效")
            path = self.assets.asset_path(parts[5], parts[6], parts[3])
        elif ref_url.startswith("/api/assets/"):
            parts = ref_url.split("/")
            if len(parts) < 5:
                raise HTTPException(status_code=400, detail="参考图地址无效")
            path = self.assets.asset_path(parts[3], parts[4])
        else:
            raise HTTPException(status_code=400, detail="参考图地址无效")

        if not path.is_file():
            logger.warning(f"参考图文件不存在: {path}")
            return ""

        try:
            # [C-01] 解码/重采样/编码是纯 CPU 阻塞操作，必须离开事件循环
            return await asyncio.to_thread(self._encode_reference_image, path, max_size)
        except ImportError as error:
            raise HTTPException(status_code=500, detail="当前环境缺少 Pillow，无法处理参考图") from error
        except (OSError, ValueError) as error:
            logger.error(f"图片转换失败: {path}, 错误: {error}")
            return ""


    def resolve_model_validation_draft(self, platform_id: str, draft: ModelConnectionDraft):
        settings = self.settings.load_settings(self.config.settings_file)
        platform = settings.get("translationPlatform") if platform_id == "translation" else next(
            (item for item in settings.get("platforms", []) if item.get("id") == platform_id), None
        )
        platform = platform or {}
        saved_model = (platform.get("modelSettings") or {}).get(draft.sourceId or draft.model) or {}
        platform_base = draft.baseURL if draft.baseURL is not None else platform.get("baseURL")
        model_base = draft.modelBaseURL if draft.modelBaseURL is not None else saved_model.get("baseURL")
        base_url = (str(model_base or "").strip() or str(platform_base or "").strip()).rstrip("/")
        platform_key = str(draft.apiKey or "").strip() or str(platform.get("apiKey") or "").strip()
        model_key = saved_model.get("apiKey") if draft.modelApiKey is None else draft.modelApiKey
        api_key = str(model_key or "").strip() or platform_key
        try:
            parsed = urlparse(base_url)
            valid = parsed.scheme in {"http", "https"} and bool(parsed.hostname)
            parsed.port  # 畸形端口不能进入 httpx，也不把原地址放进错误。
        except ValueError:
            valid = False
        if not valid:
            raise HTTPException(status_code=400, detail="请输入有效的模型请求地址（或平台请求地址）")
        if api_key:
            _ensure_key_decryptable(api_key, "该模型")
        connection_mode = draft.connectionMode or platform.get("connectionMode", "system")
        return base_url, api_key, connection_mode


    def resolve_platform_validation_draft(self, platform_id: str, draft: Optional[PlatformValidationDraft]):
        settings = self.settings.load_settings(self.config.settings_file)
        platform = next((item for item in settings.get("platforms", []) if item.get("id") == platform_id), None)
        if platform_id == "translation":
            platform = settings.get("translationPlatform")
        saved_base = str((platform or {}).get("baseURL") or "").strip().rstrip("/")
        draft_base = draft.baseURL if draft and draft.baseURL is not None else None
        base_url = str(draft_base if draft_base is not None else saved_base).strip().rstrip("/")
        draft_key = (draft.apiKey or "").strip() if draft and draft.apiKey else ""
        # 验证时允许自由修改请求地址；未重新填写 API Key 时沿用已保存密钥。
        api_key = str(draft_key or (platform or {}).get("apiKey") or "").strip()
        if not base_url.startswith(("http://", "https://")):
            raise HTTPException(status_code=400, detail="请输入有效的请求地址")
        if api_key:
            # [R-13] 本机解不开的密文不能当 Bearer 发出去。
            _ensure_key_decryptable(api_key, str((platform or {}).get("name") or "该平台"))
        connection_mode = draft.connectionMode if draft and draft.connectionMode is not None else (platform or {}).get("connectionMode", "system")
        return base_url, api_key, connection_mode
