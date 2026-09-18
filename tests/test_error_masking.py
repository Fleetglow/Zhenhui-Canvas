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
backend = importlib.util.module_from_spec(_spec)
sys.modules["zhc_mask_backend"] = backend
_spec.loader.exec_module(backend)

mask_secrets = backend.mask_secrets
upstream_error_message = backend.upstream_error_message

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
        assert any(isinstance(item, backend._MaskingFilter) for item in filters), name


def test_masking_filter_is_attached_to_every_root_handler():
    """[R-2 加固] 必须同时挂在 handler 上。

    logger 级 filter 对「子 logger 传播上来的记录」不生效（只在父 handler 上执行），
    只挂 logger 会漏掉 `httpx._client` 这类子 logger，也漏掉 `error_handler` 那条
    未过 mask_secrets 的「未处理异常」日志。
    """
    assert backend.log_handlers, "至少应有一个日志 handler"
    for handler in backend.log_handlers:
        assert any(isinstance(item, backend._MaskingFilter) for item in handler.filters), handler


def test_filter_masks_records_emitted_from_another_logger():
    """未处理异常日志由 `middleware.error_handler` 的 logger 产生，靠 handler 级过滤器兜住。"""
    import io
    import logging

    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(logging.Formatter("%(message)s"))
    handler.addFilter(backend._MaskingFilter())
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
    assert backend._MaskingFilter().filter(record) is True

    rendered = record.getMessage()
    assert "s3cr3tP" not in rendered
    assert "alice" not in rendered
    assert "api.example.com" in rendered, "host 必须保留，否则日志无法定位是哪个上游"


def test_third_party_log_filter_keeps_plain_text_untouched():
    import logging

    record = logging.LogRecord("httpcore", logging.INFO, __file__, 1, "connect_tcp.started host='api.example.com'", None, None)
    assert backend._MaskingFilter().filter(record) is True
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
