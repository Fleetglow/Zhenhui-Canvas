"""错误处理工具模块"""
import json
import logging
import re
import uuid

from fastapi import HTTPException

logger = logging.getLogger(__name__)


class UpstreamResponseError(HTTPException):
    """保留实际的上游状态码，供调用方判断是否切换候选。"""

    def __init__(self, upstream_status, detail):
        super().__init__(status_code=502, detail=detail)
        self.upstream_status = upstream_status


class AgentCandidatePreflightRejected(HTTPException):
    """Candidate capacity rejected locally before request evidence or paid POST."""


class ConfirmedImageFailure(HTTPException):
    """Explicit remote terminal failure; does not authorize another paid request."""
    failure_confirmed = True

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
    # [R-15] 补 authorization / authentication：裸 `\bauth\b` 匹配不到它们
    # （`auth` 后面紧跟字母，构不成词边界），于是 `Authorization: <非 Bearer 的裸值>`
    # 会整条漏网。长形态必须排在裸 auth 之前。
    # 复合蛇形键名（authentication_token / authorization_token）两侧都构不成词边界，
    # 且不是 `auth[-_]?token` 的子串，必须显式列出（实测 `authentication_token=secret12345`
    # 会原样落盘）。
    r'|authentication[-_]?token|authorization[-_]?token'
    r'|authentication[-_]?key|authorization[-_]?key'
    r'|authorization|authentication'
    r'|auth|credential|credentials|signature|token|key|secret|password|passwd|pwd'
)
# [R-15] 「已经脱敏过」的判定演进史（三段都是实测踩出来的，改之前请先读）：
#   ① 初版纯前缀断言 `(?!\*{3})` → 把 `password=***Actual123`（真实凭据恰好以 *** 开头）
#      整条放行。
#   ② 二版 `(?!\*{3}(?:[&\s,;\"']|$))`（只有 `***` 后跟值结束符才算已遮）→ 修好了 ①，
#      但引入了新的漏网：`password=*** RealSecret123` 里 `***` 后跟的是**空格**，同样满足
#      「后跟结束符」，于是断言判定为「已遮」，分隔符之后的真实凭据整条放行（实测确认）。
#   ③ 现版（[H-04]）改成**不否定、只放行**：值允许以「`***` + 空白」开头（那是上一次
#      脱敏留下的痕迹），但后面的真实内容仍要被吃掉。幂等性不再依赖断言，而由值模式的
#      下界 `{4,}` 保证 —— 整个值恰好是 `***`（3 字符）时谁都匹配不上，原样保留。
#      这样 `password=***` 保持不动，`password=*** RealSecret123` 会被遮成 `password=***`。
#
# ⚠️ 已知残留（[SEC-P0-1]/[SEC-P0-2]/[SEC-P0-3] 独立复核确认，均 Low，**修前也漏**，非本次引入）：
#   - 漏网 ①：`***` 后跟**非空白**分隔符再跟真值，如 `password=***&RealSecret123`、
#     `password=***,RealSecret123`。根因：`_MASKED_PREFIX` 的 `\s+` 只认空白。
#     不修的理由：放宽成 `[\s&,;\"']+` 会让 `password=***&foo=bar` 这类**正常 query 串**
#     里的 `foo` 也被吃掉，过度脱敏反而加剧；且触发需要「值恰为 `***`」+「后续是无键名裸串」。
#   - 漏网 ②：scheme 规则（Bearer / Basic / sk-）没有 `_MASKED_PREFIX` 这一步，
#     所以 `Bearer *** realtoken123`、`sk-*** abcdefghijklmnop` 仍原样。
#     不修的理由：需要**真实凭据本身含空格**，而 API Key / Bearer Token 不含空格。
#   - 过度脱敏（本版**新引入**的副作用，已知且接受）：`key=*** <≥4 字符>` 会被整段吃掉，
#     如 `api_key=*** 未提供内容` → `api_key=***`。注意 `未提供`（3 字符）**只是碰巧**
#     因 `{4,}` 下界而幸存，不能拿它当「不会过度脱敏」的证据。影响仅限日志可读性，
#     安全侧取「宁可多遮」。
_MASKED_PREFIX = r"(?:\*{3}\s+)?"
_SECRET_RE = (
    (re.compile(r'(?i)Bearer\s+\S+'), 'Bearer ***'),
    # [H-04] 字符类必须含 `*`：`Basic ***YWxpY2U6czNjcjN0UA==` 是「真实凭据恰好以 *** 开头」，
    # 旧字符类 `[A-Za-z0-9+/=]` 连前缀都匹配不上 → 整条放行（实测确认）。
    # `{12,}` 下界仍在，所以已遮的 `Basic ***`（3 字符）不会被二次处理。
    (re.compile(r'(?i)\bBasic\s+[A-Za-z0-9+/=*]{12,}'), 'Basic ***'),
    # [H-04] 同上：`sk-***abcdefghijklmnop` 此前完全不匹配。
    (re.compile(r'\bsk-[A-Za-z0-9_*-]{8,}'), 'sk-***'),
    # ② URL userinfo 段（第一个 / 之前的 user[:pass]@）——只遮凭据，保留 host 便于排错
    (re.compile(r'(?i)\b(https?://)[^/\s@]+@'), r'\1***@'),
    # ③ JSON 形态：{"key": "value"} —— 放在键值形态之前，保留 JSON 引号，输出更可读
    # 负向断言避免二次脱敏：scheme 规则（Bearer/Basic/sk-）已把凭据换成 ***，
    # 键值规则若再吃掉剩下的 `Basic` 字面词，会得到 `Authorization=*** ***`
    # 这种既难读、又容易让人误以为还有第二段未处理凭据的形态。
    (re.compile(r'(?i)("(?:' + _SECRET_KEYS + r')"\s*:\s*")(?!(?:Bearer|Basic)\s+\*{3})' + _MASKED_PREFIX + r'[^"]{4,}'), r'\1***'),
    # ③ 键值形态：key=value / key: value / 'x-api-key': 'value'（值到 & 空格 逗号 分号 引号 为止）
    (re.compile(r'(?i)\b(' + _SECRET_KEYS + r')\b[\'"]?\s*[:=]\s*[\'"]?(?!(?:Bearer|Basic)\s+\*{3})' + _MASKED_PREFIX + r'[^&\s,;"\']{4,}'), r'\1=***'),
)


def mask_secrets(text):
    if not isinstance(text, str) or not text:
        return text
    for pattern, repl in _SECRET_RE:
        text = pattern.sub(repl, text)
    return text


def mask_payload(payload, limit=1000):
    """把任意结构的载荷序列化后脱敏，供「第三方载荷进日志」统一调用。

    [R-15] 用 json.dumps 而不是 str()：dict/list 的 str() 是单引号形态，只有「键值形态」
    规则能命中；json.dumps 的双引号形态能同时命中「JSON 形态」规则，对嵌套 dict 的深层值
    覆盖更完整（此前只遮了 str(value) 这一层）。

    注：**未**引入通用的「高熵串」兜底规则 —— 本项目大量使用 32 位十六进制项目 id
    与哈希值，通用规则会把它们一并遮掉，日志将失去排错价值。已知漏网面（无键名前缀、
    也不符合 sk-/Bearer/Basic 形态的裸密钥）记录在案，改用「入口收敛」处理：
    第三方响应一律经本函数进日志，而不是散落各处自行 str()。
    """
    if payload is None:
        return ""
    try:
        text = json.dumps(payload, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        text = str(payload)
    return mask_secrets(text)[:limit]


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
    配置排错体验。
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
        error_id, label, response.status_code, mask_payload(payload),
    )
    raise UpstreamResponseError(response.status_code, f"{label}（HTTP {response.status_code}，错误编号 {error_id}）：{reason}")
