# -*- coding: utf-8 -*-
"""Agent 对话上游链路（`POST /api/agent/chat`）的端到端契约测试。

**为什么必须先写这个文件**：`POST /api/agent/chat`（`backend/api/agent.py:14`）是唯一
调用 `request_agent_with_fallback`（main.py:2394）的入口，而它下游挂着三个**此前
一条用例都没有**的函数：

- `request_openai_agent`（main.py:1539）—— 构造上游请求、发凭据、取 choices
- `parse_agent_payload`（main.py:1513）—— agent 返回的 JSON 容错解析
- `extract_chat_content`（main.py:1359）—— choices 结构校验

R-30 要把「上游 API 适配层」整体迁进 `backend/upstream/`。图片/文本那一半已有
`test_image_generation_contract.py` 的 ~28 条真端到端用例罩着，Agent 这一半**完全没有** ——
此时搬迁等于无保护网。

**手法**：沿用 `test_image_generation_contract.py` 的路子 —— `ThreadingHTTPServer`
起一个真上游（回环地址，与真实运行一致），配真实 `TestClient`。唯一"假"的是上游本身，
路由 → 依赖装配 → httpx → HTTP → 解析这条链**全部是真的**。因此：

- 依赖没注入（R-33 的主要失败模式）会在这里红，函数级断言抓不到；
- 上游错误文案、脱敏、状态码都是真实产物，不是硬编码的期望值。

刻意**不**替换 `run_*_job` / `app.state.*` 来"造"错误场景 —— 那是把端点级断言降级成
函数级，会悄悄削弱 R-36 留下的那张网。本文件的错误场景全部由**上游真实响应**驱动。
"""

from __future__ import annotations

import importlib.util
import json
import threading
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

warnings.filterwarnings(
    "ignore",
    message="Using `httpx` with `starlette.testclient` is deprecated.*",
    category=Warning,
)

from fastapi.testclient import TestClient  # noqa: E402

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_agent_upstream_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)


backend = main.application


PLATFORM_ID = "demo"
API_KEY = "test-secret"
PROJECT_ID = "a" * 32  # 32 位十六进制，与 test_job_routes_contract 的 AGENT_PAYLOAD 一致

# 各用例通过 behaviors 指定「某个模型该怎么回」。放在类属性上而不是闭包里，
# 是为了让 handler 只依赖类名（BaseHTTPRequestHandler 由服务器实例化，拿不到构造参数）。
BEHAVIOR_OK = "ok"
BEHAVIOR_HTTP_400 = "http-400"
BEHAVIOR_HTTP_400_SECRET = "http-400-secret"
BEHAVIOR_BAD_JSON_BODY = "bad-json-body"
BEHAVIOR_NO_CHOICES = "no-choices"
BEHAVIOR_PLAIN_TEXT = "plain-text"
BEHAVIOR_MIXED_QUESTION = "mixed-question"


class FakeAgentUpstream(BaseHTTPRequestHandler):
    requests: list = []
    behaviors: dict = {}

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length)
        self.__class__.requests.append({
            "path": self.path,
            "headers": dict(self.headers),
            "body": raw,
        })
        if self.path != "/v1/chat/completions":
            self.send_error(404)
            return

        model = json.loads(raw).get("model")
        behavior = self.__class__.behaviors.get(model, BEHAVIOR_OK)

        def reply(status: int, payload: bytes, content_type: str = "application/json"):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.end_headers()
            self.wfile.write(payload)

        if behavior == BEHAVIOR_HTTP_400:
            reply(400, json.dumps({"error": {"message": "model is not available"}}).encode())
            return
        if behavior == BEHAVIOR_HTTP_400_SECRET:
            # 上游错误正文里带密钥形态字符串 —— 用来验证 detail 侧也做了脱敏
            reply(400, json.dumps({"error": {"message": "invalid api key sk-secretkey12345"}}).encode())
            return
        if behavior == BEHAVIOR_BAD_JSON_BODY:
            reply(200, "gateway 返回的不是 JSON".encode("utf-8"), "text/plain")
            return
        if behavior == BEHAVIOR_NO_CHOICES:
            reply(200, b"{}")
            return
        if behavior == BEHAVIOR_PLAIN_TEXT:
            reply(200, json.dumps({"choices": [{"message": {"content": "好的，我来帮你"}}]}).encode())
            return
        if behavior == BEHAVIOR_MIXED_QUESTION:
            operations = [{"tool": "delete_nodes", "args": {"nodeIds": [1]}}, {"tool": "ask_user", "args": {"question": "要删除哪个节点？", "options": ["节点一", "节点二"]}}]
            reply(200, json.dumps({"choices": [{"message": {"content": json.dumps({"reply": "请先选择", "operations": operations}, ensure_ascii=False)}}]}, ensure_ascii=False).encode())
            return
        reply(200, json.dumps({
            "choices": [{"message": {"content": json.dumps({"reply": "你好", "operations": []}, ensure_ascii=False)}}],
        }).encode())

    def log_message(self, _format, *_args):
        pass


@pytest.fixture
def upstream():
    FakeAgentUpstream.requests = []
    FakeAgentUpstream.behaviors = {}
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeAgentUpstream)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


@pytest.fixture
def client(upstream, tmp_path):
    """真实 app + 真上游 + **用例级**数据目录隔离。

    `with` 进入 TestClient 才会跑 lifespan —— `app.state.http_client` 等依赖
    是在那里注册的，不走 lifespan 则整条链路根本起不来（那正是 R-33 要防的）。
    """
    original_data_dir = backend.config.data_dir
    backend.storage.set_data_dir(tmp_path, persist=False)
    try:
        with TestClient(backend.app, base_url="http://127.0.0.1") as test_client:
            yield test_client
    finally:
        backend.storage.set_data_dir(original_data_dir, persist=False)


def _save_platform(upstream, text_models):
    """把平台写进当前数据目录的 settings.json（凭据走真实加密/解密路径）。"""
    backend.settings.save_settings({
        "activePlatformId": PLATFORM_ID,
        "platforms": [{
            "id": PLATFORM_ID,
            "name": "测试平台",
            "baseURL": f"http://127.0.0.1:{upstream.server_port}",
            "apiKey": API_KEY,
            "protocol": "openai",
            "imageModels": [],
            "textModels": list(text_models),
        }],
    })


def _payload(model, *, auto_model=True, fallbacks=()):
    return {
        "projectId": PROJECT_ID,
        "platformId": PLATFORM_ID,
        "model": model,
        "autoModel": auto_model,
        "fallbackTextModels": [{"platformId": PLATFORM_ID, "model": name} for name in fallbacks],
        "message": "帮我画一只猫",
    }


def _models_tried():
    return [json.loads(item["body"])["model"] for item in FakeAgentUpstream.requests]


class TestAgentChatHappyPath:
    def test_chat_returns_reply_operations_and_model_echo(self, client, upstream):
        """正常链路：解析出 reply / operations，并回显**实际生效**的模型。

        `model: {platformId, model}` 是前端展示"这条回复由哪个模型产出"的唯一依据，
        `request_agent_with_fallback`（main.py:2411）在 return 时组装，搬移时极易丢。
        """
        _save_platform(upstream, ["agent-ok"])
        response = client.post("/api/agent/chat", json=_payload("agent-ok"))

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["reply"] == "你好"
        assert body["operations"] == []
        assert body["model"] == {"platformId": PLATFORM_ID, "model": "agent-ok"}

    def test_question_discards_operations_before_answer(self, client, upstream):
        _save_platform(upstream, ["agent-question"])
        FakeAgentUpstream.behaviors = {"agent-question": BEHAVIOR_MIXED_QUESTION}
        response = client.post("/api/agent/chat", json=_payload("agent-question"))
        assert response.status_code == 200, response.text
        assert [item["tool"] for item in response.json()["operations"]] == ["ask_user"]

    def test_saved_credentials_are_actually_sent_upstream(self, client, upstream):
        """凭据必须真的从设置里取出并发往上游 —— 这条同时锁住 http_client 依赖装配。

        R-33 把 `app.state.http_client` 换成 Deps 字段时，若漏注入或注入错对象，
        这里会红（而不是"上传/生成仍然正常、只有对话坏了"那种静默降级）。
        """
        _save_platform(upstream, ["agent-ok"])
        response = client.post("/api/agent/chat", json=_payload("agent-ok"))

        assert response.status_code == 200, response.text
        assert FakeAgentUpstream.requests, "上游没收到任何请求"
        sent = FakeAgentUpstream.requests[0]
        assert sent["path"] == "/v1/chat/completions"
        assert sent["headers"].get("Authorization") == f"Bearer {API_KEY}"


class TestAgentModelFallback:
    def test_auto_model_falls_through_to_next_candidate(self, client, upstream):
        """首个候选在上游 4xx → 自动切下一个并最终成功（main.py:2400-2411）。"""
        _save_platform(upstream, ["agent-400", "agent-ok"])
        FakeAgentUpstream.behaviors = {"agent-400": BEHAVIOR_HTTP_400}

        response = client.post(
            "/api/agent/chat",
            json=_payload("agent-400", fallbacks=["agent-ok"]),
        )

        assert response.status_code == 200, response.text
        assert response.json()["model"] == {"platformId": PLATFORM_ID, "model": "agent-ok"}
        assert _models_tried() == ["agent-400", "agent-ok"], "应逐个候选重试，而非只试第一个"

    def test_all_candidates_failed_reports_the_last_error(self, client, upstream):
        """全部候选失败时抛的是**最后一个**候选的错误（`last_error` 语义）。

        这里刻意让两个候选给出**不同**的错误：首个是上游 502，末个是 `resolve_text_platform`
        的 400「文本生成模型不可用」。若实现改成"抛第一个错误"，状态码会变成 502 而这条会红。
        """
        _save_platform(upstream, ["agent-400"])
        FakeAgentUpstream.behaviors = {"agent-400": BEHAVIOR_HTTP_400}

        response = client.post(
            "/api/agent/chat",
            json=_payload("agent-400", fallbacks=["missing-model"]),
        )

        assert response.status_code == 400, response.text
        assert response.json()["detail"] == "文本生成模型不可用"

    def test_auto_model_disabled_skips_fallbacks(self, client, upstream):
        """`autoModel=False` 时 fallbackTextModels 必须**完全不参与**（main.py:2396）。

        否则用户明确指定的模型会被静默替换成别的模型，属于"配置被无视"型回归。
        """
        _save_platform(upstream, ["agent-400", "agent-ok"])
        FakeAgentUpstream.behaviors = {"agent-400": BEHAVIOR_HTTP_400}

        response = client.post(
            "/api/agent/chat",
            json=_payload("agent-400", auto_model=False, fallbacks=["agent-ok"]),
        )

        assert response.status_code == 502, response.text
        assert _models_tried() == ["agent-400"], "autoModel=False 时不应尝试任何候选模型"


class TestAgentPayloadTolerance:
    """上游返回各种畸形内容时的容错路径 —— 一律 4xx/5xx 语义码，**不得 500**。

    500 意味着"服务端崩了"，而实际是"上游给了没法解析的东西"；前端对 500 的处理
    （重试/报未知错误）与 502（提示上游问题）不同，混成一档会让排错线索丢失。
    """

    def test_non_json_body_is_502(self, client, upstream):
        _save_platform(upstream, ["agent-ok"])
        FakeAgentUpstream.behaviors = {"agent-ok": BEHAVIOR_BAD_JSON_BODY}

        response = client.post("/api/agent/chat", json=_payload("agent-ok"))
        assert response.status_code == 502, response.text
        assert response.json()["detail"] == "Agent 服务响应无效"

    def test_missing_choices_is_502(self, client, upstream):
        _save_platform(upstream, ["agent-ok"])
        FakeAgentUpstream.behaviors = {"agent-ok": BEHAVIOR_NO_CHOICES}

        response = client.post("/api/agent/chat", json=_payload("agent-ok"))
        assert response.status_code == 502, response.text
        assert response.json()["detail"] == "文本生成接口没有返回有效内容"

    def test_plain_text_reply_is_502(self, client, upstream):
        """Agent 用自然语言回复（没给 JSON）→ 502「Agent 未返回有效 JSON」。

        `parse_agent_payload` 先试 `json.loads`，失败后再用 `raw_decode` 从第一个 `{`
        开始抢救；整段都没有 `{` 才算无效。这条把"抢救失败"的边界钉住。
        """
        _save_platform(upstream, ["agent-ok"])
        FakeAgentUpstream.behaviors = {"agent-ok": BEHAVIOR_PLAIN_TEXT}

        response = client.post("/api/agent/chat", json=_payload("agent-ok"))
        assert response.status_code == 502, response.text
        assert response.json()["detail"] == "Agent 未返回有效 JSON"


class TestAgentErrorHygiene:
    def test_upstream_error_detail_masks_credentials_and_carries_error_id(self, client, upstream):
        """[P0-9] 上游错误进 detail 时必须已脱敏，且带 errorId 便于与日志对账。

        这条同时验证两件事：`raise_for_upstream` 的错误编号契约，以及
        `upstream_error_message` 在 depth 0 处确实跑过 `mask_secrets` ——
        Agent 链路上此前完全没有覆盖这一面。
        """
        _save_platform(upstream, ["agent-400"])
        FakeAgentUpstream.behaviors = {"agent-400": BEHAVIOR_HTTP_400_SECRET}

        response = client.post("/api/agent/chat", json=_payload("agent-400"))
        assert response.status_code == 502, response.text

        detail = response.json()["detail"]
        assert "sk-secretkey12345" not in detail, "上游错误里的密钥形态字符串不得进入 detail"
        assert "sk-***" in detail
        assert "错误编号" in detail, "detail 必须带 errorId，否则用户报错无法与日志对应"


if __name__ == "__main__":
    pytest.main([__file__])
