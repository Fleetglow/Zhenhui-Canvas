"""错误处理工具模块"""
import json
import re

from fastapi import HTTPException

# 仅遮 Bearer / token= / "token": / sk-；不碰 task_id、baseURL
_SECRET_RE = (
    (re.compile(r'(?i)Bearer\s+\S+'), 'Bearer ***'),
    (re.compile(r'\bsk-[A-Za-z0-9_-]{8,}'), 'sk-***'),
    (re.compile(r'(?i)(\btoken\s*[:=]\s*)\S{8,}'), r'\1***'),
    (re.compile(r'(?i)("token"\s*:\s*")[^"]{8,}'), r'\1***'),
)


def mask_secrets(text):
    if not isinstance(text, str) or not text:
        return text
    for pattern, repl in _SECRET_RE:
        text = pattern.sub(repl, text)
    return text


def upstream_error_message(payload, fallback="上游服务未返回具体错误", _depth=0):
    """提取上游服务错误信息
    
    Args:
        payload: 错误数据
        fallback: 默认错误信息
        _depth: 递归深度（内部参数）
    """
    if _depth > 5:  # 防恶意嵌套
        return fallback
    if isinstance(payload, str):
        msg = payload.strip() or fallback
    elif isinstance(payload, list):
        messages = [upstream_error_message(item, "", _depth + 1) for item in payload]
        msg = "；".join(message for message in messages if message) or fallback
    elif isinstance(payload, dict):
        msg = fallback
        for key in ("detail", "error", "message", "msg"):
            if key in payload:
                message = upstream_error_message(payload[key], "", _depth + 1)
                if message:
                    msg = message
                    break
        else:
            msg = json.dumps(payload, ensure_ascii=False)
    else:
        msg = fallback
    return mask_secrets(msg) if _depth == 0 else msg


def raise_for_upstream(response, label):
    """检查上游响应，失败时抛出异常"""
    if response.is_success:
        return
    try:
        payload = response.json()
    except ValueError:
        payload = response.text.strip()
    reason = upstream_error_message(payload)
    raise HTTPException(status_code=502, detail=f"{label}（HTTP {response.status_code}）：{reason}")
