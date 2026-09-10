"""错误处理工具模块"""
import json

from fastapi import HTTPException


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
        return payload.strip() or fallback
    if isinstance(payload, list):
        messages = [upstream_error_message(item, "", _depth + 1) for item in payload]
        return "；".join(message for message in messages if message) or fallback
    if isinstance(payload, dict):
        for key in ("detail", "error", "message", "msg"):
            if key in payload:
                message = upstream_error_message(payload[key], "", _depth + 1)
                if message:
                    return message
        return json.dumps(payload, ensure_ascii=False)
    return fallback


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
