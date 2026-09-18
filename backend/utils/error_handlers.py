"""错误处理工具模块"""
import json
import logging
import re
import uuid

from fastapi import HTTPException

logger = logging.getLogger(__name__)

# [P0-9] 脱敏需覆盖三类泄露面（原有规则只覆盖①，②③为收尾补齐）：
#   ① 上游返回的密钥形态字符串：sk-…、Bearer …、Basic …、token=…、{"token": …}
#   ② 用户自定义 baseURL 里内嵌的凭据：https://user:pass@host、https://user@host
#   ③ query string / 表单 / header 里的常见密钥键：token、access_token、api_key、apikey、
#      x-api-key、secret、password 等（含带前缀写法）
# 只遮「值」不遮「键名」，便于日志排查；正常业务文案（如「余额不足，请充值」）不受影响。
# 已知过度脱敏：无路径的 URL 若 query 里含 @（如 https://h?a=1@b.com）会被误遮，安全侧可接受。
# [R-3] 键名集合抽成常量：JSON 形态与键值形态必须完全一致，避免以后只改一处造成漏网。
# 长形态（auth_token / auth_key）必须排在裸 auth 之前，正则按顺序尝试。
_SECRET_KEYS = (
    r'api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|auth[-_]?token|auth[-_]?key'
    r'|auth|credential|credentials|signature|token|key|secret|password|passwd|pwd'
)
_SECRET_RE = (
    (re.compile(r'(?i)Bearer\s+\S+'), 'Bearer ***'),
    (re.compile(r'(?i)\bBasic\s+[A-Za-z0-9+/=]{12,}'), 'Basic ***'),
    (re.compile(r'\bsk-[A-Za-z0-9_-]{8,}'), 'sk-***'),
    # ② URL userinfo 段（第一个 / 之前的 user[:pass]@）——只遮凭据，保留 host 便于排错
    (re.compile(r'(?i)\b(https?://)[^/\s@]+@'), r'\1***@'),
    # ③ JSON 形态：{"key": "value"} —— 放在键值形态之前，保留 JSON 引号，输出更可读
    (re.compile(r'(?i)("(?:' + _SECRET_KEYS + r')"\s*:\s*")[^"]{4,}'), r'\1***'),
    # ③ 键值形态：key=value / key: value / 'x-api-key': 'value'（值到 & 空格 逗号 分号 引号 为止）
    (re.compile(r'(?i)\b(' + _SECRET_KEYS + r')\b[\'"]?\s*[:=]\s*[\'"]?[^&\s,;"\']{4,}'), r'\1=***'),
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
            # [R-3] 无已知键时整体回灌：截断到 300 字符，避免厂商自定义的长错误体
            # （可能内嵌凭据/请求 URL）被整段塞进响应 detail。
            msg = json.dumps(payload, ensure_ascii=False)[:300]
    else:
        msg = fallback
    return mask_secrets(msg) if _depth == 0 else msg


def raise_for_upstream(response, label):
    """检查上游响应，失败时抛出异常。

    [P0-9] 上游响应正文**只写日志**，不再原样拼进响应 detail；响应里带一个 errorId，
    便于用户报错时与日志中的完整原文对应。仍保留 upstream_error_message 提取出的
    「已脱敏、可操作」的上游原因（如「余额不足，请充值后重试」），这是产品既有的
    配置排错体验（见 tests/test_image_generation_contract.py 的同名断言）。
    """
    if response.is_success:
        return
    error_id = uuid.uuid4().hex[:12]
    try:
        payload = response.json()
    except ValueError:
        payload = response.text.strip()
    reason = upstream_error_message(payload)
    logger.error(
        "[P0-9] 上游请求失败 errorId=%s label=%s status=%s payload=%s",
        error_id, label, response.status_code, mask_secrets(str(payload))[:1000],
    )
    raise HTTPException(status_code=502, detail=f"{label}（HTTP {response.status_code}，错误编号 {error_id}）：{reason}")
