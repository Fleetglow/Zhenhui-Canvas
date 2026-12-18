"""上游适配层的无状态纯函数。

只放不依赖存储、事件循环、运行时容器的函数。
需要 httpx 或项目存储的协程在 ``services.upstream.UpstreamService``。
``AGENT_TOOLS`` 在 ``constants.py``；``parse_agent_payload`` 在 UpstreamService，并引用它。
"""

import base64
import binascii
import re
from urllib.parse import urlparse

from fastapi import HTTPException

from utils import is_encrypted

# 单张图片（含内联 data URL）的字节上限。
#
# [R-30] 随 normalize_image_url 一起从 main.py 搬入 —— 沿用 R-29 的手法：
# 常量跟着需要它的函数走（IMAGE_MIME_EXTENSIONS 当初就是跟着 sniff_image_mime
# 进 utils/media.py 的），main.py 再 import 回来，对外名字与取值都不变。
MAX_ASSET_BYTES = 50 * 1024 * 1024


def connection_address(value):
    return str(value or "").strip().rstrip("/")


def valid_connection_address(value):
    try:
        parsed = urlparse(connection_address(value))
        parsed.port
        return parsed.scheme in {"http", "https"} and bool(parsed.hostname)
    except ValueError:
        return False


def model_group(platform, model_id):
    return next((group for group in platform.get("groups", [])
                 if model_id in group["imageModels"] or model_id in group["textModels"]), {})


def group_platform(platform, group):
    base = platform.get("baseURL")
    group_base = group.get("baseURL") or base
    key = group.get("apiKey")
    if not key and connection_address(group_base) == connection_address(base):
        key = platform.get("apiKey")
    return {**platform, "baseURL": group_base, "apiKey": key or ""}


def model_connection(platform, model, group):
    resolved = group_platform(platform, group)
    model_base = model.get("baseURL") or resolved["baseURL"]
    key = model.get("apiKey")
    if not key:
        if connection_address(model_base) == connection_address(resolved["baseURL"]):
            key = resolved["apiKey"]
        elif connection_address(model_base) == connection_address(platform.get("baseURL")):
            key = platform.get("apiKey")
        elif model.get("inheritPlatformKey") is not False and not (group.get("baseURL") or group.get("apiKey")):
            # 保留旧模型在自己地址上继续使用原平台密钥的配置。
            key = platform.get("apiKey")
    return {**resolved, "baseURL": model_base, "apiKey": key or ""}


def image_model_capabilities(platform, model: str):
    # 背景设置只按协议适配，由上游判断支持情况；蒙版保留现有模型限制。
    protocol = platform.get("protocol", "openai")
    supported = "gpt-image-2.5" in model.lower()
    return {"background": protocol in {"openai", "apimart"}, "mask": supported and protocol in {"openai", "apimart"}}


def _ensure_key_decryptable(api_key: str, label: str):
    """[R-13] 密文不是密钥。

    `decrypt_api_key` 在解密失败时（换机恢复、DPAPI 失效、.key 不匹配）会**原样返回密文**
    `enc:v2:…`；它非空，于是能通过「只判非空」的校验，被当作 Bearer 发给上游 ——
    既必然失败，又让用户看到的是上游报错而不是「密钥要重填」。
    设置侧 `public_settings` 早已按「可解密且非空」判定 `hasApiKey`，前后端因此还不一致。
    """
    if is_encrypted(api_key):
        raise HTTPException(status_code=400, detail=f"{label}的 API Key 无法在本机解密，请在设置中重新填写")


def normalize_model_list(raw):
    """Keep legacy IDs, but capacity metadata only from an exact string id."""
    items = raw.get("data") if isinstance(raw, dict) else None
    if not items and isinstance(raw, dict):
        items = raw.get("models") or raw.get("list") or []
    models, metadata = [], {}
    for item in items if isinstance(items, list) else []:
        model_id = item if isinstance(item, str) else (item.get("id") or item.get("name") or item.get("model")) if isinstance(item, dict) else None
        if model_id:
            models.append(str(model_id))
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
            continue
        top = item.get("top_provider")
        top = top if isinstance(top, dict) else {}
        windows = [value for value in (item.get("context_length"), item.get("context_window"), top.get("context_length"))
                   if type(value) is int and value > 0]
        outputs = [value for value in (item.get("max_output_tokens"), top.get("max_output_tokens"), top.get("max_completion_tokens"))
                   if type(value) is int and value > 0]
        if windows or outputs:
            previous = metadata.get(item["id"], {})
            windows += [previous["contextWindow"]] if previous.get("contextWindow") else []
            outputs += [previous["maxOutputTokens"]] if previous.get("maxOutputTokens") else []
            metadata[item["id"]] = {"contextWindow": min(windows) if windows else None,
                                    "maxOutputTokens": min(outputs) if outputs else None}
    return {"models": sorted(set(models)), "metadata": metadata}


def normalize_chat_usage(raw):
    usage = raw.get("usage") if isinstance(raw, dict) else None
    usage = usage if isinstance(usage, dict) else {}
    result = {}
    for target, fields in (("inputTokens", ("prompt_tokens", "input_tokens")),
                           ("outputTokens", ("completion_tokens", "output_tokens")),
                           ("totalTokens", ("total_tokens",))):
        result[target] = next((usage[field] for field in fields
                               if type(usage.get(field)) is int and usage[field] >= 0), None)
    return {"source": "upstream" if any(value is not None for value in result.values()) else "unknown", **result}


def extract_chat_content(raw):
    choices = raw.get("choices") if isinstance(raw, dict) else None
    message = choices[0].get("message") if isinstance(choices, list) and choices and isinstance(choices[0], dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        content = "".join(str(item.get("text") or "") for item in content if isinstance(item, dict))
    if not isinstance(content, str) or not content.strip():
        raise HTTPException(status_code=502, detail="文本生成接口没有返回有效内容")
    # 仅展示上游实际返回的思考内容；模型请求过程中无法提前获知内部推理。
    reasoning = message.get("reasoning_content") if isinstance(message, dict) else None
    thinking = reasoning[:20000] if isinstance(reasoning, str) and reasoning.strip() else None
    if "<thinking>" in content and "</thinking>" in content:
        # [U-02] 局部 `import re` 是冗余的（模块顶层已导入），且会遮蔽顶层名字，已移除
        match = re.search(r"<thinking>\s*(.*?)\s*</thinking>", content, re.DOTALL)
        if match:
            thinking = thinking or match.group(1).strip()[:20000]
            content = re.sub(r"<thinking>.*?</thinking>\s*", "", content, flags=re.DOTALL).strip()
    return {"content": content.strip(), "thinking": thinking}


def convert_size_to_apimart(width: int, height: int):
    """将像素尺寸转换为 APIMart 比例+分辨率格式。

    [U4] 前置条件：`width` 与 `height` 都**必须 > 0** —— 下面直接做 `width / height`，
    传 0 会抛 ZeroDivisionError。当前唯一调用点（main.py 的 `request_openai_image`）
    传入的值由 `models/schemas.py` 的 `ge=16, le=8192` 兜住，所以正常路径不会触发；
    本函数搬进通用适配层后是"可独立调用"的形态，新增调用方请自行保证，或在这里补守卫。
    """
    ratio = width / height
    common_ratios = [
        (1, 1, "1:1"), (3, 2, "3:2"), (2, 3, "2:3"), (4, 3, "4:3"), (3, 4, "3:4"),
        (5, 4, "5:4"), (4, 5, "4:5"), (16, 9, "16:9"), (9, 16, "9:16"),
        (2, 1, "2:1"), (1, 2, "1:2"), (21, 9, "21:9"), (9, 21, "9:21"),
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


def normalize_image_url(url: str) -> str:
    """校验并规范化已内联的 ``data:`` 图片 URL；非法时返回空串。

    [R-08] 参考图路径此前只要 ``startswith("data:")`` 就原样转发给上游：``data:text/html``、
    base64 非法、单图超限都能过。这里把 /api/generate/text 与 /api/image-to-text 里已有的
    同一段规则抽成唯一实现，四处调用点共享（此前是三份拷贝，行为不一致）。
    """
    match = re.fullmatch(r"data:(image/[^;,]+);base64,(.+)", url, re.DOTALL | re.IGNORECASE)
    if not match:
        return ""
    try:
        if len(base64.b64decode(match.group(2), validate=True)) > MAX_ASSET_BYTES:
            return ""
    except (ValueError, binascii.Error):
        return ""
    return url


def classify_upstream_model(model_id: str) -> str:
    value = str(model_id or "").lower()
    video_keys = ["veo", "sora", "wan2", "wanx", "doubao-seedance", "doubao-1", "kling", "hailuo", "video", "t2v-", "i2v-", "s2v"]
    if any(key in value for key in video_keys):
        return "video"
    image_keys = ["banana", "image", "dalle", "dall-e", "imagen", "flux", "stable", "sdxl", "midjourney", "nano-banana", "ideogram", "fal-ai", "z-image", "qwen-image", "klein", "seedream", "doubao-seedream", "text-to-image", "image-to-image"]
    if any(key in value for key in image_keys):
        return "image"
    return "text"
