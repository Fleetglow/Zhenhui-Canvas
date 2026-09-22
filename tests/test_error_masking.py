# -*- coding: utf-8 -*-
"""[P0-9] `mask_secrets` 覆盖性回归测试。

收尾要求明确三类泄露面都必须被遮住，本文件把结论固化为断言，防止后续规则被误删：
  ① 上游返回的密钥形态字符串（sk-… / Bearer … / Basic … / token=… / {"token": …}）
  ② 用户自定义 baseURL 里内嵌的凭据（https://user:pass@host、https://user@host）
  ③ query string / 表单 / header 里的常见密钥键（token、access_token、api_key、apikey、
     key、x-api-key、secret、password 等）

同时断言**正常业务文案与不含凭据的 URL 不受影响**，避免脱敏过度把可排错信息一起吃掉
（`test_upstream_image_error_preserves_specific_reason` 依赖后者）。
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

_spec = importlib.util.spec_from_file_location("zhc_mask_backend", _BACKEND / "main.py")
main = importlib.util.module_from_spec(_spec)
sys.modules["zhc_mask_backend"] = main
_spec.loader.exec_module(main)
from utils import mask_secrets
from utils import upstream_error_message
import logging_config

backend = main.application

upstream_error_message = upstream_error_message

SECRETS = "abcdefghijklmnop"


# ---------------------------------------------------------------------------
# ① 密钥形态字符串
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("text", [
    f"上游返回 sk-{SECRETS} 无效",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6",
    f"invalid token={SECRETS}",
    '{"token":"%s"}' % SECRETS,
])
def test_category_1_key_shaped_strings_are_masked(text):
    assert SECRETS not in mask_secrets(text)


def test_basic_authorization_header_is_masked():
    masked = mask_secrets("Authorization: Basic YWxpY2U6czNjcjN0UA==")
    assert "YWxpY2U6czNjcjN0UA==" not in masked
    assert "Basic ***" in masked


# ---------------------------------------------------------------------------
# ② URL 内嵌凭据
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("text", [
    "无法连接 https://alice:s3cr3tP@api.example.com/v1/models",
    "无法连接 https://alice@api.example.com/v1",
])
def test_category_2_url_credentials_are_masked(text):
    masked = mask_secrets(text)
    assert "alice" not in masked
    assert "s3cr3tP" not in masked
    # host 必须保留，否则日志无法定位是哪个上游出的问题
    assert "api.example.com" in masked


# ---------------------------------------------------------------------------
# ③ query / 表单 / header 里的密钥键
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("text", [
    f"GET /v1/models?token={SECRETS}",
    f"GET /v1/models?access_token={SECRETS}",
    f"GET /v1/models?api_key={SECRETS}",
    f"GET /v1/models?apikey={SECRETS}",
    f"GET /v1/models?key={SECRETS}",
    f"headers={{'x-api-key': '{SECRETS}'}}",
    f"db password={SECRETS}",
])
def test_category_3_secret_keys_are_masked(text):
    assert SECRETS not in mask_secrets(text)


# [R-3] 厂商自定义键名：此前键名集合只覆盖通用名，credential / signature / auth 这类
# 会整段漏出（上游错误体里并不罕见）。
@pytest.mark.parametrize("text", [
    '{"credential":"%s"}' % SECRETS,
    '{"credentials":"%s"}' % SECRETS,
    '{"signature":"%s"}' % SECRETS,
    '{"auth":"%s"}' % SECRETS,
    f"GET /v1/models?credential={SECRETS}",
    f"headers={{'x-signature': '{SECRETS}'}}",
    f"auth_key={SECRETS}",
])
def test_vendor_specific_key_names_are_masked(text):
    assert SECRETS not in mask_secrets(text)


def test_unknown_key_payload_is_truncated():
    """[R-3] 上游错误体无已知键时整体回灌，必须截断（否则超长正文可能把内嵌凭据一起带回）。"""
    message = upstream_error_message({"vendor_meta": "x" * 1000})
    assert len(message) <= 300


# ---------------------------------------------------------------------------
# [R-2] 第三方库日志（httpx / httpcore）的脱敏过滤器
# ---------------------------------------------------------------------------
def test_third_party_log_filter_is_attached():
    import logging

    for name in ("httpx", "httpcore"):
        filters = logging.getLogger(name).filters
        assert any(isinstance(item, logging_config._MaskingFilter) for item in filters), name


def test_masking_filter_is_attached_to_every_root_handler():
    """[R-2 加固] 必须同时挂在 handler 上。

    logger 级 filter 对「子 logger 传播上来的记录」不生效（只在父 handler 上执行），
    只挂 logger 会漏掉 `httpx._client` 这类子 logger，也漏掉 `error_handler` 那条
    未过 mask_secrets 的「未处理异常」日志。
    """
    assert backend.log_handlers, "至少应有一个日志 handler"
    for handler in backend.log_handlers:
        assert any(isinstance(item, logging_config._MaskingFilter) for item in handler.filters), handler


def test_filter_masks_records_emitted_from_another_logger():
    """未处理异常日志由 `middleware.error_handler` 的 logger 产生，靠 handler 级过滤器兜住。"""
    import io
    import logging

    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(logging.Formatter("%(message)s"))
    handler.addFilter(logging_config._MaskingFilter())
    child = logging.getLogger("zhc_masking_test_child")
    child.propagate = False
    child.addHandler(handler)
    try:
        child.error("未处理异常: /api/x, error=connect url='https://alice:s3cr3tP@api.example.com'")
    finally:
        child.removeHandler(handler)

    rendered = stream.getvalue()
    assert "s3cr3tP" not in rendered
    assert "alice" not in rendered
    assert "api.example.com" in rendered


def test_third_party_log_filter_masks_credentials_in_url_object():
    """httpx 把 URL **对象**（不是 str）当 %s 参数传进来，只判 isinstance(str) 会漏。"""
    import logging

    import httpx

    record = logging.LogRecord(
        "httpx", logging.INFO, __file__, 1,
        'HTTP Request: %s %s "%s"',
        ("GET", httpx.URL("http://alice:s3cr3tP@api.example.com/v1/models"), "HTTP/1.0 200 OK"),
        None,
    )
    assert logging_config._MaskingFilter().filter(record) is True

    rendered = record.getMessage()
    assert "s3cr3tP" not in rendered
    assert "alice" not in rendered
    assert "api.example.com" in rendered, "host 必须保留，否则日志无法定位是哪个上游"


def test_third_party_log_filter_keeps_plain_text_untouched():
    import logging

    record = logging.LogRecord("httpcore", logging.INFO, __file__, 1, "connect_tcp.started host='api.example.com'", None, None)
    assert logging_config._MaskingFilter().filter(record) is True
    assert record.getMessage() == "connect_tcp.started host='api.example.com'"


# ---------------------------------------------------------------------------
# 反向：不能过度脱敏
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("text", [
    "余额不足，请充值后重试",
    "OpenAI 图片生成失败（HTTP 500）：余额不足，请充值后重试",
    "https://api.plato.example/v1/models 返回 404",
    "无法连接到上游服务，请检查请求地址",
])
def test_normal_text_passes_through_untouched(text):
    assert mask_secrets(text) == text


def test_non_string_and_empty_input_is_returned_as_is():
    assert mask_secrets(None) is None
    assert mask_secrets("") == ""
    assert mask_secrets(123) == 123


# ---------------------------------------------------------------------------
# [§6.6] Formatter 层脱敏：覆盖 exc_info 的 traceback（Filter 拿不到的那条路径）
# ---------------------------------------------------------------------------
def test_masking_formatter_masks_traceback_in_exc_info():
    """§6.6 核心断言：`exc_info=True` 时 traceback 里的凭据必须被脱敏。

    `_MaskingFilter` 只改 `record.msg` / `record.args`，而 traceback 走
    `record.exc_text`（由 Formatter.formatException 在 format() 内部填充），
    过滤阶段该字段还是 None。因此必须在 Formatter 层再脱敏一次。
    """
    import io
    import logging

    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logging_config._MaskingFormatter("%(levelname)s - %(message)s"))
    log = logging.getLogger("zhc_test_mask_formatter")
    log.handlers = [handler]
    log.setLevel(logging.INFO)
    log.propagate = False

    try:
        # 形态取自真实触发路径：h11 的请求头合法性校验
        raise ValueError("Illegal header value b'Bearer sk-live-SECRET123456\\n'")
    except ValueError:
        log.exception("上游请求失败")

    rendered = buffer.getvalue()
    assert "SECRET123456" not in rendered, "traceback 中的密钥必须被脱敏"
    assert "sk-live-SECRET123456" not in rendered
    assert "上游请求失败" in rendered, "异常摘要不能被吃掉，否则无法排障"


def test_masking_formatter_masks_message_itself():
    """Formatter 层同样覆盖 msg（与 Filter 双保险）。"""
    import logging

    record = logging.LogRecord(
        "zhc_test", logging.INFO, __file__, 1,
        "upstream rejected key %s", ("sk-live-ABCDEFGH12345678",), None,
    )
    rendered = logging_config._MaskingFormatter("%(message)s").format(record)
    assert "ABCDEFGH12345678" not in rendered
    assert "sk-live" not in rendered or "***" in rendered


def test_masking_formatter_masks_exception_context_chain():
    """`__context__` / `__cause__` 链也会被打印，同样必须脱敏。

    这正是「不把异常文本放进 detail 不足以兜底」的原因：上游异常会作为
    `__context__` 出现在回溯里。
    """
    import io
    import logging

    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setFormatter(logging_config._MaskingFormatter("%(levelname)s - %(message)s"))
    log = logging.getLogger("zhc_test_mask_context")
    log.handlers = [handler]
    log.setLevel(logging.INFO)
    log.propagate = False

    try:
        try:
            raise ValueError("Bearer sk-live-CONTEXTSECRET9999")
        except ValueError as inner:
            raise RuntimeError("包装后的上游错误") from inner
    except RuntimeError:
        log.exception("请求失败")

    rendered = buffer.getvalue()
    assert "CONTEXTSECRET9999" not in rendered, "异常链（__context__/__cause__）中的密钥必须被脱敏"
    assert "包装后的上游错误" in rendered


def test_all_log_handlers_use_masking_formatter():
    """结构性断言：main.py 自己创建的每个 handler 都必须挂 `_MaskingFormatter`。

    只靠 basicConfig(format=...) 不够 —— handler 已存在时该参数不生效，
    默认 Formatter 不会脱敏 traceback。

    注意：断言范围限定为 `backend.log_handlers`（main.py 自建的 StreamHandler +
    RotatingFileHandler），而不是 root logger 的全部 handler —— 测试环境下 pytest
    的 logging 插件会往 root 注入自己的 handler，且此时 `basicConfig` 因 root 已有
    handler 而成为 no-op，故「是否挂到 root」不可在此断言（生产环境由 basicConfig 完成）。
    """
    target_handlers = list(backend.log_handlers)
    assert target_handlers, "main.py 应当至少创建一个 handler"
    for handler in target_handlers:
        assert isinstance(handler.formatter, logging_config._MaskingFormatter), (
            f"handler {handler!r} 未使用 _MaskingFormatter，traceback 可能泄漏凭据"
        )


# ---------------------------------------------------------------------------
# [审查修正 High] uvicorn 自身 handler 的脱敏
# ---------------------------------------------------------------------------
# 背景：`uvicorn.run(...)` 默认会 `dictConfig(uvicorn.config.LOGGING_CONFIG)`，给 uvicorn
# 自己的 logger 装**独立 handler**（`uvicorn`/`uvicorn.access` 均 propagate=False），
# 这些 handler 不经过 root 的 log_handlers —— 所以只给 log_handlers setFormatter
# 覆盖不到它们，未处理异常的 traceback 仍会明文打进控制台。
def test_uvicorn_log_config_uses_masking_formatters():
    """结构性断言：uvicorn 的 default / access formatter 必须是脱敏子类。"""
    import uvicorn

    log_config = logging_config.UVICORN_LOG_CONFIG

    default_factory = log_config["formatters"]["default"]["()"]
    access_factory = log_config["formatters"]["access"]["()"]

    assert default_factory is logging_config._MaskingUvicornDefaultFormatter
    assert access_factory is logging_config._MaskingUvicornAccessFormatter
    # 必须是 uvicorn 原生 formatter 的子类，否则会丢掉 uvicorn 的着色/格式语义
    assert issubclass(default_factory, uvicorn.logging.DefaultFormatter)
    assert issubclass(access_factory, uvicorn.logging.AccessFormatter)
    # dictConfig 的 "()" 键要求可调用；这里刻意传类对象而非点分路径
    # （main.py 直接运行时 __name__ == "__main__"，点分路径不可靠）
    assert callable(default_factory) and callable(access_factory)


def test_uvicorn_log_config_does_not_mutate_uvicorn_default():
    """改动必须是 deepcopy —— 不能污染 uvicorn 的模块级常量。"""
    import uvicorn

    assert uvicorn.config.LOGGING_CONFIG["formatters"]["default"]["()"] != (
        logging_config._MaskingUvicornDefaultFormatter
    ), "uvicorn 的默认 config 被就地修改了"
    # 原始配置仍应是点分路径字符串形态
    assert isinstance(uvicorn.config.LOGGING_CONFIG["formatters"]["default"]["()"], str)


def test_uvicorn_error_traceback_is_masked():
    """行为断言：经 `uvicorn.error` 打印含密钥的 traceback，输出必须已脱敏。

    `uvicorn.error` 无自己的 handler、propagate=True，最终落到 `uvicorn` 的 handler ——
    这条路径正是 starlette ServerErrorMiddleware 重新抛出未处理异常后的落点。
    """
    import io
    import logging
    import logging.config

    secret = "sk-live-UVICORNTEST9876543210"
    buffer = io.StringIO()

    logging.config.dictConfig(logging_config.UVICORN_LOG_CONFIG)
    uvicorn_logger = logging.getLogger("uvicorn")
    for handler in uvicorn_logger.handlers:
        handler.stream = buffer

    try:
        raise ValueError(f"Illegal header value b'Bearer {secret}\\n'")
    except ValueError:
        logging.getLogger("uvicorn.error").exception("Exception in ASGI application")

    rendered = buffer.getvalue()
    assert secret not in rendered, "uvicorn 控制台输出仍泄漏明文密钥"
    assert "Bearer ***" in rendered or "***" in rendered
    assert "Exception in ASGI application" in rendered, "异常摘要不能被吃掉"


def test_uvicorn_access_log_is_not_over_masked():
    """反向：access 日志的正常结构不能被脱敏规则破坏（避免过度脱敏）。"""
    import logging
    import logging.config

    logging.config.dictConfig(logging_config.UVICORN_LOG_CONFIG)
    handler = logging.getLogger("uvicorn.access").handlers[0]
    formatter = handler.formatter

    record = logging.LogRecord(
        "uvicorn.access", logging.INFO, __file__, 1,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:65142", "GET", "/api/projects", "1.1", 200),
        None,
    )
    rendered = formatter.format(record)
    assert "GET" in rendered and "/api/projects" in rendered and "200" in rendered
    assert "127.0.0.1:65142" in rendered


def test_uvicorn_run_receives_the_masking_log_config():
    """结构性断言：`uvicorn.run(...)` 必须显式传入 `log_config=UVICORN_LOG_CONFIG`。

    上面三条测试守护的是 `UVICORN_LOG_CONFIG` 本身的内容；若调用点漏传该参数，
    uvicorn 会退回默认 config，脱敏同样失效 —— 这条测试堵住那个缺口。
    用 ast 解析而非正则，避免被格式/换行变化误伤。
    """
    import ast
    from pathlib import Path

    source = Path(main.__file__).read_text(encoding="utf-8")
    tree = ast.parse(source)

    run_calls = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "run"
        and isinstance(node.func.value, ast.Name)
        and node.func.value.id == "uvicorn"
    ]
    assert run_calls, "未找到 uvicorn.run(...) 调用"

    for call in run_calls:
        keywords = {kw.arg: kw for kw in call.keywords}
        assert "log_config" in keywords, (
            f"uvicorn.run 在第 {call.lineno} 行未传 log_config —— "
            "uvicorn 会退回默认 config，控制台 traceback 将不再脱敏"
        )
        value = keywords["log_config"].value
        assert isinstance(value, ast.Name) and value.id == "UVICORN_LOG_CONFIG", (
            f"uvicorn.run 第 {call.lineno} 行的 log_config 不是 UVICORN_LOG_CONFIG"
        )
