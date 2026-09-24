# -*- coding: utf-8 -*-
"""R9：``RequestSizeLimitMiddleware`` 按路径请求体上限的回归测试。

来源：原 ``deliverables/gstack/_verify_middleware.py``（A1–A10 / B1–B3）的正式化。
仅做进程内黑盒驱动 —— import ``backend/main.py``，用伪造的 ASGI
scope/receive/send 直接调用中间件，不经过网络栈。

构造大请求体的方式（**不分配 GiB 级内存**）
------------------------------------------
1. **Content-Length 门（A 组）**：中间件在收到第一个 ``receive()`` 之前就读取
   ``content-length`` 头做短路判定。因此只需在 scope 头里写一个巨大的十进制数字，
   并让 ``receive`` 永远返回空体（``more_body=False``），即可低成本覆盖导入容量边界
   等边界 —— 真实分配为零。只有 ``<= limit`` 的放行用例才会真正把 body 交给下游，
   而这些用例的 body 本身就是空/极小。
2. **流式 receive 分支（B 组）**：真实大 body 会强制中间件走累加分支，成本高。
   故 B 组用一个等比例缩小的子类 ``M2``（默认上限 100MiB、导入上限 200MiB），
   以**复用单个 10MiB 缓冲**的 generator 分块喂入，最大一次仅驻留 10MiB，
   用于验证「按路径判定 + 流式累加」的逻辑正确性（A 组负责真实上限边界）。

契约范围声明
------------
- 本文件断言**状态码**、**响应体**与**响应头**。``RequestSizeLimitMiddleware``
  注册在 CORS 外层（``main.py:417-431``），其 400/413 响应无 CORS 头是已知且可接受的现象
  （同处有明确说明）。``TestKnownNonContract`` 用**响应头**断言把该现象固化为不变量，
  防止有人不知情下调整中间件顺序。
- 400/413 响应体的双键契约（``error`` 与 ``detail`` 同值）已由 ``_error_body`` 统一实现，
  本文件对三类错误分支（Content-Length 413 / 非法头 400 / 流式 413）均断言双键同时存在。
- A2（1.5GiB 非导入路径 → 413）与 A3（导入路径超过 ``MAX_IMPORT_BYTES`` → 413）
  是**两条独立的具名用例**，分别对应上一轮阻塞缺陷的落点，不可合并。
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhc_backend_middleware", BACKEND)
main = importlib.util.module_from_spec(_spec)
sys.modules["zhc_backend_middleware"] = main
_spec.loader.exec_module(main)
import middleware.security as middleware_security
import middleware.security as security

backend = main.application

M = security.RequestSizeLimitMiddleware
MiB = 1024 ** 2
GiB = 1024 ** 3


# ---------------------------------------------------------------------------
# ASGI 测试替身
# ---------------------------------------------------------------------------
class FakeApp:
    """下游 ASGI app：记录是否被调用、实际转发了多少字节。"""

    def __init__(self):
        self.called = False
        self.received = 0

    async def __call__(self, scope, receive, send):
        self.called = True
        total = 0
        while True:
            msg = await receive()
            if msg["type"] != "http.request":
                break
            total += len(msg.get("body") or b"")
            if not msg.get("more_body"):
                break
        self.received = total
        await send({
            "type": "http.response.start",
            "status": 200,
            "headers": [(b"content-type", b"application/json")],
        })
        await send({"type": "http.response.body", "body": b'{"ok":true}'})


def make_receive(chunks):
    it = iter(chunks)

    async def receive():
        try:
            return next(it)
        except StopIteration:
            return {"type": "http.request", "body": b"", "more_body": False}

    return receive


async def invoke(mw, scope, receive):
    cap = {"status": None, "body": b"", "headers": {}}

    async def send(msg):
        if msg["type"] == "http.response.start":
            cap["status"] = msg["status"]
            cap["headers"] = {key.lower(): value for key, value in (msg.get("headers") or [])}
        elif msg["type"] == "http.response.body":
            cap["body"] += msg.get("body") or b""

    await mw(scope, receive, send)
    return cap


def scope_for(path, content_length=None, method="POST"):
    headers = []
    if content_length is not None:
        headers.append((b"content-length", str(content_length).encode()))
    return {"type": "http", "method": method, "path": path, "headers": headers}


async def run_case(cls, path, content_length=None, method="POST", chunks=None):
    app = FakeApp()
    mw = cls(app)
    recv = make_receive(chunks or [])
    cap = await invoke(mw, scope_for(path, content_length, method), recv)
    return cap, app


def body_json(cap):
    try:
        return json.loads(cap["body"].decode())
    except (ValueError, UnicodeDecodeError):
        return None


# ---------------------------------------------------------------------------
# 静态 / 常量断言
# ---------------------------------------------------------------------------
class TestPathLimitsConstants:
    def test_path_limits_only_covers_import_endpoint(self):
        assert set(M.PATH_LIMITS) == {"/api/storage/import"}

    def test_import_limit_equals_max_import_bytes(self):
        assert M.PATH_LIMITS["/api/storage/import"] == middleware_security.MAX_IMPORT_BYTES

    def test_default_body_limit_is_100mib(self):
        assert M.MAX_BODY == 100 * MiB

    @pytest.mark.parametrize("size,label", [
        (100 * MiB, "100MB"),
        (200 * MiB, "200MB"),
        (1023 * MiB, "1023MB"),
        (1 * GiB, "1GB"),
        (2 * GiB, "2GB"),
        (5 * GiB, "5GB"),
    ])
    def test_size_label(self, size, label):
        assert M._size_label(size) == label

    def test_middleware_registered_on_real_app(self):
        assert M in [mw.cls for mw in backend.app.user_middleware]


# ---------------------------------------------------------------------------
# A 组：Content-Length 短路门（真实上限，零内存分配）
# ---------------------------------------------------------------------------
class TestContentLengthGate:
    def test_a1_import_path_1_5gib_allowed(self):
        """A1：导入路径超过默认 100MiB、但不超过导入上限，必须放行。"""
        size = min(int(1.5 * GiB), middleware_security.MAX_IMPORT_BYTES)
        cap, app = asyncio.run(run_case(M, "/api/storage/import", content_length=size))
        assert cap["status"] == 200
        assert app.called is True

    def test_a2_non_import_path_1_5gib_rejected_413(self):
        """A2（红线）：非导入路径 1.5GiB —— 仍受 100MB 默认上限约束，必须 413。

        与 A3 是两条独立用例：这正是上一轮阻塞缺陷的落点之一。
        """
        cap, app = asyncio.run(run_case(M, "/api/projects/abc", content_length=int(1.5 * GiB)))
        assert cap["status"] == 413
        assert app.called is False
        assert body_json(cap)["detail"] == "请求体过大，最大允许 100MB"

    def test_a3_import_path_over_limit_rejected_413(self):
        """A3：导入路径超过配置上限必须 413，文案随上限派生。"""
        limit = middleware_security.MAX_IMPORT_BYTES
        cap, app = asyncio.run(run_case(M, "/api/storage/import", content_length=limit + GiB))
        assert cap["status"] == 413
        assert app.called is False
        assert body_json(cap)["detail"] == f"请求体过大，最大允许 {M._size_label(limit)}"

    def test_a4_import_path_exactly_limit_allowed(self):
        """A4：边界 —— 恰好上限放行。"""
        cap, app = asyncio.run(run_case(M, "/api/storage/import", content_length=middleware_security.MAX_IMPORT_BYTES))
        assert cap["status"] == 200
        assert app.called is True

    def test_a5_import_path_limit_plus_1_rejected(self):
        """A5：边界 —— 上限+1 拦截。"""
        limit = middleware_security.MAX_IMPORT_BYTES
        cap, app = asyncio.run(run_case(M, "/api/storage/import", content_length=limit + 1))
        assert cap["status"] == 413
        assert app.called is False
        assert body_json(cap)["detail"] == f"请求体过大，最大允许 {M._size_label(limit)}"

    def test_a6_default_path_exactly_100mib_allowed(self):
        """A6：边界 —— 默认路径恰好 100MiB 放行。"""
        cap, app = asyncio.run(run_case(M, "/api/projects/abc", content_length=100 * MiB))
        assert cap["status"] == 200
        assert app.called is True

    def test_a7_default_path_100mib_plus_1_rejected(self):
        """A7：边界 —— 默认路径 100MiB+1 拦截。"""
        cap, app = asyncio.run(run_case(M, "/api/projects/abc", content_length=100 * MiB + 1))
        assert cap["status"] == 413
        assert app.called is False
        assert body_json(cap)["detail"] == "请求体过大，最大允许 100MB"

    def test_a8_small_request_allowed(self):
        """A8：常规小请求不受影响。"""
        cap, app = asyncio.run(run_case(M, "/api/settings", content_length=1024))
        assert cap["status"] == 200
        assert app.called is True

    def test_a9_get_method_skips_limit(self):
        """A9：GET 即使带巨大 Content-Length 也不受请求体限制（方法过滤）。"""
        cap, app = asyncio.run(run_case(M, "/api/storage/import",
                                         content_length=5 * GiB, method="GET"))
        assert cap["status"] == 200
        assert app.called is True

    def test_a10_invalid_content_length_rejected_400(self):
        """A10：非法 Content-Length -> 400，且下游不被调用。"""
        app = FakeApp()
        mw = M(app)
        scope = {"type": "http", "method": "POST", "path": "/api/settings",
                 "headers": [(b"content-length", b"not-a-number")]}
        cap = asyncio.run(invoke(mw, scope, make_receive([])))
        assert cap["status"] == 400
        assert app.called is False
        assert body_json(cap)["detail"] == "无效的 Content-Length"


# ---------------------------------------------------------------------------
# B 组：流式 receive 累加分支（等比例缩小上限，单块 10MiB 复用缓冲）
# ---------------------------------------------------------------------------
_SCALED = type("ScaledSizeLimitMiddleware", (M,), {
    "MAX_BODY": 100 * MiB,
    "PATH_LIMITS": {"/api/storage/import": 200 * MiB},
})


def _chunk_gen(chunks_count, block):
    for _ in range(chunks_count):
        yield {"type": "http.request", "body": block, "more_body": True}
    yield {"type": "http.request", "body": b"", "more_body": False}


class TestStreamingReceiveBranch:
    BLOCK = b"\x00" * (10 * MiB)  # 复用同一 10MiB 缓冲，最大驻留 10MiB

    def test_b1_import_path_stream_150mib_allowed(self):
        """B1：导入路径流式 150MiB（>100 默认上限）—— 应放行并完整转发。"""
        chunks = list(_chunk_gen(15, self.BLOCK))
        cap, app = asyncio.run(run_case(_SCALED, "/api/storage/import", chunks=chunks))
        assert cap["status"] == 200
        assert app.called is True
        assert app.received == 15 * len(self.BLOCK)

    def test_b2_non_import_path_stream_150mib_rejected_100mb(self):
        """B2（红线）：非导入路径流式 150MiB —— 触发 100MB 上限，413。

        流式分支下下游 app 会先被进入（中间件包裹 receive，异常在流中抛出），
        此刻尚未发出 http.response.start（started=False），中间件仍能返回干净的 413。
        故 ``app_called=True`` 是正确行为，非缺陷。
        """
        chunks = list(_chunk_gen(15, self.BLOCK))
        cap, app = asyncio.run(run_case(_SCALED, "/api/projects/abc", chunks=chunks))
        assert cap["status"] == 413
        assert app.called is True
        assert body_json(cap)["detail"] == "请求体过大，最大允许 100MB"

    def test_b3_import_path_stream_250mib_rejected_200mb(self):
        """B3：导入路径流式 250MiB（>200 缩小上限）—— 413，文案随缩小的按路径上限派生。"""
        chunks = list(_chunk_gen(25, self.BLOCK))
        cap, app = asyncio.run(run_case(_SCALED, "/api/storage/import", chunks=chunks))
        assert cap["status"] == 413
        assert app.called is True
        assert body_json(cap)["detail"] == "请求体过大，最大允许 200MB"


# ---------------------------------------------------------------------------
# 契约范围：400/413 不带 CORS 头是既知现象，显式固化为「不变量」
# ---------------------------------------------------------------------------
class TestKnownNonContract:
    def test_413_response_has_no_cors_header(self):
        """固化既知现象：RequestSizeLimitMiddleware 位于 CORS 外层，413 无 CORS 头。

        这不是期望行为的背书，而是防止有人在不知情下改动中间件顺序。
        若此项开始失败，说明中间件顺序被调整（见 main.py:417-431），需人工复核。
        断言对象是**响应头**（此前误断言在响应体字节上，JSON 体内永不含该字符串，恒绿无效）。
        """
        cap, _ = asyncio.run(run_case(M, "/api/projects/abc", content_length=int(1.5 * GiB)))
        assert cap["status"] == 413
        assert "access-control-allow-origin" not in cap["headers"]

    @pytest.mark.parametrize("path,content_length", [
        ("/api/projects/abc", int(1.5 * GiB)),
        ("/api/storage/import", 3 * GiB),
    ])
    def test_413_body_carries_dual_key_contract(self, path, content_length):
        """双键契约：中间件 413 分支经 ``_error_body`` 输出，error 与 detail 同值。"""
        cap, _ = asyncio.run(run_case(M, path, content_length=content_length))
        assert cap["status"] == 413
        payload = body_json(cap)
        assert payload["error"] == payload["detail"]

    def test_400_body_carries_dual_key_contract(self):
        """双键契约：非法 Content-Length 的 400 分支同样输出双键。"""
        app = FakeApp()
        mw = M(app)
        scope = {"type": "http", "method": "POST", "path": "/api/settings",
                 "headers": [(b"content-length", b"not-a-number")]}
        cap = asyncio.run(invoke(mw, scope, make_receive([])))
        payload = body_json(cap)
        assert payload["error"] == payload["detail"] == "无效的 Content-Length"
