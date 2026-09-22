import base64
import importlib.util
import json
import tempfile
import threading
import unittest
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from pydantic import ValidationError

warnings.filterwarnings("ignore", message="Using `httpx` with `starlette.testclient` is deprecated.*", category=Warning)
from fastapi.testclient import TestClient


BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
spec = importlib.util.spec_from_file_location("zhenhui_canvas_generation_backend", BACKEND)
main = importlib.util.module_from_spec(spec)
spec.loader.exec_module(main)
from fastapi import HTTPException
from models import ImageGenerateRequest
from models import ImageToTextRequest
import services.upstream as services_upstream

backend = main.application


def api_post(path, **kwargs):
    # [P0-2] 后端已挂 TrustedHostMiddleware：TestClient 默认 Host 为 testserver 会被 400，
    # 这里显式用回环主机名，与真实运行环境一致。
    with TestClient(backend.app, base_url="http://127.0.0.1") as client:
        return client.post(path, **kwargs)


PNG_BYTES = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


class FakeImageUpstream(BaseHTTPRequestHandler):
    requests = []
    task_probe_protocol = "openai"
    chat_response_type = "json"

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length)
        self.__class__.requests.append({"method": "POST", "path": self.path, "headers": dict(self.headers), "body": body})
        if self.path == "/v1/images/generations":
            request = json.loads(body)
            if request["model"] == "apimart-image":
                response = {"data": [{"task_id": "task-1"}]}
            elif request["model"] in {"openai-b64", "gpt-image-2-direct"}:
                response = {"data": [{"b64_json": base64.b64encode(PNG_BYTES).decode()}]}
            else:
                response = {"data": [{"url": f"http://127.0.0.1:{self.server.server_port}/image.png"}]}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(response).encode())
            return
        if self.path == "/v1/images/edits":
            response = {"data": [{"b64_json": base64.b64encode(PNG_BYTES).decode()}]}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(response).encode())
            return
        if self.path == "/v1/chat/completions":
            request = json.loads(body)
            if self.__class__.chat_response_type == "html":
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<html>gateway error</html>")
                return
            if request.get("model") == "text-only-model" and any(item.get("type") == "image_url" for item in request["messages"][0]["content"]):
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"error": {"message": "model does not support image input"}}).encode())
                return
            response = {"choices": [{"message": {"role": "assistant", "content": "Generated text"}}]}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(response).encode())
            return
        self.send_error(404)

    def do_GET(self):
        self.__class__.requests.append({"method": "GET", "path": self.path, "headers": dict(self.headers), "body": b""})
        if self.path == "/v1/tasks/healthcheck_probe_do_not_submit":
            if self.__class__.task_probe_protocol == "apimart":
                response = {"error": {"message": "Invalid task ID"}}
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(response).encode())
            else:
                self.send_error(404)
            return
        if self.path == "/v1/models":
            response = {"data": [{"id": "openai-image"}]}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(response).encode())
            return
        if self.path == "/v1/tasks/task-1":
            response = {"data": {"status": "COMPLETED", "result": {"images": [{"url": f"http://127.0.0.1:{self.server.server_port}/image.png"}]}}}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(response).encode())
            return
        if self.path == "/image.png":
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.end_headers()
            self.wfile.write(PNG_BYTES)
            return
        self.send_error(404)

    def log_message(self, _format, *_args):
        pass


class ImageGenerationContractTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        self.original_settings_file = backend.config.settings_file
        self.original_asset_dir = backend.config.asset_dir
        self.original_initial_poll_delay = services_upstream.INITIAL_POLL_DELAY
        self.original_poll_interval = services_upstream.POLL_INTERVAL
        backend.config.settings_file = root / "settings.json"
        backend.config.asset_dir = root / "assets"
        services_upstream.INITIAL_POLL_DELAY = 0
        services_upstream.POLL_INTERVAL = 0
        FakeImageUpstream.requests = []
        FakeImageUpstream.task_probe_protocol = "openai"
        FakeImageUpstream.chat_response_type = "json"
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeImageUpstream)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        backend.config.settings_file = self.original_settings_file
        backend.config.asset_dir = self.original_asset_dir
        services_upstream.INITIAL_POLL_DELAY = self.original_initial_poll_delay
        services_upstream.POLL_INTERVAL = self.original_poll_interval
        self.directory.cleanup()

    def save_platform(self, protocol, models):
        backend.settings.save_settings({
            "activePlatformId": "demo",
            "platforms": [{
                "id": "demo",
                "name": "测试平台",
                "baseURL": f"http://127.0.0.1:{self.server.server_port}",
                "apiKey": "test-secret",
                "protocol": protocol,
                "imageModels": models,
                "textModels": [],
            }],
        }, backend.config.settings_file)

    def test_upstream_image_error_preserves_specific_reason(self):
        self.save_platform("openai", ["openai-image"])
        original_do_post = FakeImageUpstream.do_POST

        def failing_post(handler):
            if handler.path == "/v1/images/generations":
                length = int(handler.headers.get("Content-Length") or 0)
                handler.rfile.read(length)
                handler.send_response(500)
                handler.send_header("Content-Type", "application/json")
                handler.end_headers()
                handler.wfile.write(json.dumps({"error": {"message": "余额不足，请充值后重试"}}).encode())
                return
            original_do_post(handler)

        FakeImageUpstream.do_POST = failing_post
        try:
            response = api_post("/api/generate/image", json={
                "platformId": "demo",
                "model": "openai-image",
                "prompt": "a green square",
                "count": 1,
                "width": 1024,
                "height": 768,
                "quality": "自动",
                "referenceImages": [],
            })
        finally:
            FakeImageUpstream.do_POST = original_do_post

        self.assertEqual(response.status_code, 502, response.text)
        self.assertIn("余额不足，请充值后重试", response.json()["detail"])

    def test_openai_image_generation_downloads_output(self):
        self.save_platform("openai", ["openai-image"])
        response = api_post("/api/generate/image", json={
            "platformId": "demo",
            "model": "openai-image",
            "prompt": "a green square",
            "count": 1,
            "width": 1024,
            "height": 768,
            "quality": "自动",
            "referenceImages": [],
        })

        self.assertEqual(response.status_code, 200, response.text)
        image = response.json()["images"][0]
        self.assertTrue(image["url"].startswith("/api/assets/output/"))
        output = backend.config.asset_dir / "output" / image["url"].split("/")[-1]
        self.assertEqual(output.read_bytes(), PNG_BYTES)
        request = next(item for item in FakeImageUpstream.requests if item["method"] == "POST")
        body = json.loads(request["body"])
        self.assertEqual(body["size"], "1024x768")
        self.assertNotIn("resolution", body)
        self.assertNotIn("official_fallback", body)

    def test_protocol_detection_prefers_apimart_task_endpoint(self):
        FakeImageUpstream.task_probe_protocol = "apimart"
        self.save_platform("openai", ["openai-image"])
        response = api_post("/api/settings/platforms/demo/detect-protocol")

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["protocol"], "apimart")

    def test_protocol_detection_falls_back_to_openai_models_endpoint(self):
        self.save_platform("apimart", ["openai-image"])
        response = api_post("/api/settings/platforms/demo/detect-protocol")

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["protocol"], "openai")

    def test_address_validation_checks_models_without_changing_protocol(self):
        self.save_platform("apimart", ["openai-image"])
        response = api_post("/api/settings/platforms/demo/test-connection")

        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["ok"])
        self.assertEqual(response.json()["modelCount"], 1)
        self.assertEqual(backend.settings.load_settings(backend.config.settings_file)["platforms"][0]["protocol"], "apimart")

    def test_address_validation_uses_unsaved_draft_without_persisting_it(self):
        self.save_platform("openai", ["openai-image"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["platforms"][0]["baseURL"] = "https://saved.invalid"
        settings["platforms"][0]["apiKey"] = "saved-secret"
        backend.settings.save_settings(settings, backend.config.settings_file)

        response = api_post("/api/settings/platforms/demo/test-connection", json={
            "baseURL": f"http://127.0.0.1:{self.server.server_port}",
            "apiKey": "draft-secret",
        })

        self.assertEqual(response.status_code, 200, response.text)
        stored = backend.settings.load_settings(backend.config.settings_file)["platforms"][0]
        self.assertEqual(stored["baseURL"], "https://saved.invalid")
        self.assertEqual(stored["apiKey"], "saved-secret")

    def test_unsaved_platform_draft_can_validate_address_without_being_persisted(self):
        self.save_platform("openai", ["openai-image"])

        response = api_post("/api/settings/platforms/unsaved/test-connection", json={
            "baseURL": f"http://127.0.0.1:{self.server.server_port}",
            "apiKey": "draft-secret",
        })

        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["ok"])
        self.assertFalse(any(platform["id"] == "unsaved" for platform in backend.settings.load_settings(backend.config.settings_file)["platforms"]))

    def test_unsaved_platform_draft_can_detect_protocol_without_being_persisted(self):
        self.save_platform("openai", ["openai-image"])
        FakeImageUpstream.task_probe_protocol = "apimart"

        response = api_post("/api/settings/platforms/unsaved/detect-protocol", json={
            "baseURL": f"http://127.0.0.1:{self.server.server_port}",
            "apiKey": "draft-secret",
        })

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["protocol"], "apimart")
        self.assertFalse(any(platform["id"] == "unsaved" for platform in backend.settings.load_settings(backend.config.settings_file)["platforms"]))

    def test_unsaved_platform_draft_can_fetch_models_without_being_persisted(self):
        self.save_platform("openai", ["openai-image"])

        response = api_post("/api/settings/platforms/unsaved/fetch-models", json={
            "baseURL": f"http://127.0.0.1:{self.server.server_port}",
            "apiKey": "draft-secret",
        })

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["allModels"], ["openai-image"])
        self.assertFalse(any(platform["id"] == "unsaved" for platform in backend.settings.load_settings(backend.config.settings_file)["platforms"]))

    def test_saved_platform_draft_fetch_models_reuses_stored_api_key(self):
        self.save_platform("openai", ["openai-image"])

        response = api_post("/api/settings/platforms/demo/fetch-models", json={
            "baseURL": f"http://127.0.0.1:{self.server.server_port}",
            "apiKey": "",
        })

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["allModels"], ["openai-image"])

    def test_fetch_models_unexpected_error_does_not_leak_url_credentials(self):
        """[R-1] fetch-models 兜底 500 的 detail 不得带出异常里的 URL 凭据。

        同时锁定两处脱敏：来源层（`mask_secrets(str(e))`）与响应层
        （`middleware/error_handler.http_exception_handler` 的 `mask_secrets(exc.detail)`），
        任一处被移除本用例都会失败。
        """
        self.save_platform("openai", ["openai-image"])

        class BoomClient:
            async def get(self, *args, **kwargs):
                raise RuntimeError("connect error, url='https://alice:s3cr3tP@api.example.com/v1/models'")

        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            original_client = client.app.state.http_client
            client.app.state.http_client = BoomClient()
            try:
                response = client.post("/api/settings/platforms/demo/fetch-models", json={
                    "baseURL": f"http://127.0.0.1:{self.server.server_port}",
                    "apiKey": "draft-secret",
                })
            finally:
                client.app.state.http_client = original_client

        self.assertEqual(response.status_code, 500, response.text)
        self.assertNotIn("s3cr3tP", response.text)
        self.assertNotIn("alice", response.text)

    def test_translation_uses_the_separate_platform_first_text_model(self):
        self.save_platform("openai", ["openai-image"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["translationPlatform"] = {
            "name": "翻译优化",
            "baseURL": f"http://127.0.0.1:{self.server.server_port}",
            "apiKey": "translation-secret",
            "protocol": "openai",
            "textModels": ["translation-model", "fallback-model"],
        }
        backend.settings.save_settings(settings, backend.config.settings_file)

        response = api_post("/api/translate-optimize", json={
            "action": "translate",
            "text": "你好，世界",
        })

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["text"], "Generated text")
        request = next(item for item in FakeImageUpstream.requests if item["path"] == "/v1/chat/completions")
        body = json.loads(request["body"])
        self.assertEqual(body["model"], "translation-model")
        self.assertEqual(body["messages"][-1], {"role": "user", "content": "你好，世界"})

    def test_openai_text_generation_uses_saved_credentials_and_text_model(self):
        self.save_platform("openai", ["image-model"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["platforms"][0]["textModels"] = ["text-model"]
        backend.settings.save_settings(settings, backend.config.settings_file)

        response = api_post("/api/generate/text", json={
            "platformId": "demo",
            "model": "text-model",
            "prompt": "Write a short sentence",
        })

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["text"], "Generated text")
        request = next(item for item in FakeImageUpstream.requests if item["path"] == "/v1/chat/completions")
        body = json.loads(request["body"])
        self.assertEqual(body["model"], "text-model")
        self.assertEqual(body["messages"], [{"role": "user", "content": "Write a short sentence"}])
        self.assertNotIn("apiKey", body)

    def test_text_generation_combines_prompt_and_image_as_non_streaming_json_request(self):
        self.save_platform("openai", ["image-model"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["platforms"][0]["textModels"] = ["vision-model"]
        backend.settings.save_settings(settings, backend.config.settings_file)
        image_data = f"data:image/png;base64,{base64.b64encode(PNG_BYTES).decode()}"

        response = api_post("/api/generate/text", json={
            "platformId": "demo",
            "model": "vision-model",
            "prompt": "结合文字分析图片",
            "imageUrls": [image_data],
        })

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"success": True, "text": "Generated text"})
        request = next(item for item in FakeImageUpstream.requests if item["path"] == "/v1/chat/completions")
        body = json.loads(request["body"])
        self.assertFalse(body["stream"])
        self.assertEqual(request["headers"]["Accept"], "application/json")
        self.assertEqual(request["headers"]["Content-Type"], "application/json")
        self.assertEqual(body["messages"][0]["content"], [
            {"type": "text", "text": "结合文字分析图片"},
            {"type": "image_url", "image_url": {"url": image_data}},
        ])

    def test_image_to_text_uses_default_prompt(self):
        self.save_platform("openai", ["image-model"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["platforms"][0]["textModels"] = ["vision-model"]
        backend.settings.save_settings(settings, backend.config.settings_file)
        image_data = f"data:image/png;base64,{base64.b64encode(PNG_BYTES).decode()}"

        response = api_post("/api/image-to-text", json={
            "platformId": "demo",
            "model": "vision-model",
            "imageUrls": [image_data],
        })

        self.assertEqual(response.status_code, 200, response.text)
        request = next(item for item in FakeImageUpstream.requests if item["path"] == "/v1/chat/completions")
        body = json.loads(request["body"])
        expected_prompt = ImageToTextRequest(
            platformId="demo",
            model="vision-model",
            imageUrls=[image_data],
        ).prompt
        self.assertEqual(body["messages"][0]["content"][0]["text"], expected_prompt)
        self.assertFalse(body["stream"])

    def test_image_to_text_combines_multiple_images_with_text_model(self):
        self.save_platform("openai", ["image-model"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["platforms"][0]["textModels"] = ["vision-model"]
        backend.settings.save_settings(settings, backend.config.settings_file)
        image_data = f"data:image/png;base64,{base64.b64encode(PNG_BYTES).decode()}"

        response = api_post("/api/image-to-text", json={
            "platformId": "demo",
            "model": "vision-model",
            "imageUrls": [image_data, image_data],
            "prompt": "综合描述这两张图片",
        })

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"success": True, "text": "Generated text"})
        request = next(item for item in FakeImageUpstream.requests if item["path"] == "/v1/chat/completions")
        body = json.loads(request["body"])
        self.assertEqual(body["model"], "vision-model")
        self.assertFalse(body["stream"])
        self.assertEqual(request["headers"]["Accept"], "application/json")
        content = body["messages"][0]["content"]
        self.assertTrue(content[0]["text"].startswith("综合描述这两张图片"))
        self.assertIn("每张图片单独输出一段", content[0]["text"])
        self.assertIn("如果用户提示词明确要求其他输出格式，优先遵循用户提示词", content[0]["text"])
        self.assertEqual(len(content), 3)
        self.assertTrue(all(item["type"] == "image_url" for item in content[1:]))
        self.assertNotIn("apiKey", body)
        self.assertNotIn("baseURL", body)


    def test_vision_non_json_response_reports_content_type(self):
        self.save_platform("openai", ["image-model"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["platforms"][0]["textModels"] = ["vision-model"]
        backend.settings.save_settings(settings, backend.config.settings_file)
        FakeImageUpstream.chat_response_type = "html"
        image_data = f"data:image/png;base64,{base64.b64encode(PNG_BYTES).decode()}"

        response = api_post("/api/generate/text", json={
            "platformId": "demo",
            "model": "vision-model",
            "prompt": "结合文字分析图片",
            "imageUrls": [image_data],
        })

        self.assertEqual(response.status_code, 502, response.text)
        payload = response.json()
        self.assertEqual(payload["detail"], "图像理解上游未返回有效 JSON（Content-Type: text/html）")
        self.assertEqual(payload["error"], payload["detail"])
        self.assertNotIn("gateway error", response.text)

    def test_image_to_text_reports_text_only_model(self):
        self.save_platform("openai", ["image-model"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["platforms"][0]["textModels"] = ["text-only-model"]
        backend.settings.save_settings(settings, backend.config.settings_file)
        image_data = f"data:image/png;base64,{base64.b64encode(PNG_BYTES).decode()}"

        response = api_post("/api/image-to-text", json={
            "platformId": "demo",
            "model": "text-only-model",
            "imageUrls": [image_data],
        })

        self.assertEqual(response.status_code, 400, response.text)
        payload = response.json()
        self.assertEqual(payload["detail"], "当前文本模型不支持图片输入，请选择视觉模型")
        self.assertEqual(payload["error"], payload["detail"])


    def test_image_to_text_reports_invalid_image_index(self):
        self.save_platform("openai", ["image-model"])
        settings = backend.settings.load_settings(backend.config.settings_file)
        settings["platforms"][0]["textModels"] = ["vision-model"]
        backend.settings.save_settings(settings, backend.config.settings_file)
        image_data = f"data:image/png;base64,{base64.b64encode(PNG_BYTES).decode()}"

        response = api_post("/api/image-to-text", json={
            "platformId": "demo",
            "model": "vision-model",
            "imageUrls": [image_data, "not-an-image"],
        })

        self.assertEqual(response.status_code, 400, response.text)
        payload = response.json()
        self.assertEqual(payload["detail"], "第 2 张图片地址无效、不支持远程地址或图片超过 50MB")
        self.assertEqual(payload["error"], payload["detail"])
        self.assertFalse(any(item["path"] == "/v1/chat/completions" for item in FakeImageUpstream.requests))


    def test_apimart_async_result_still_uses_task_polling(self):
        self.save_platform("apimart", ["apimart-image"])
        response = api_post("/api/generate/image", json={
            "platformId": "demo",
            "model": "apimart-image",
            "prompt": "a yellow square",
            "count": 1,
            "width": 1024,
            "height": 768,
            "quality": "自动",
            "referenceImages": [],
        })

        self.assertEqual(response.status_code, 200, response.text)
        request = next(item for item in FakeImageUpstream.requests if item["method"] == "POST")
        body = json.loads(request["body"])
        self.assertEqual(body["size"], "4:3")
        self.assertEqual(body["resolution"], "1k")
        self.assertFalse(body["official_fallback"])
        self.assertTrue(any(item["path"] == "/v1/tasks/task-1" for item in FakeImageUpstream.requests))

    def test_apimart_auto_size_is_forwarded(self):
        self.save_platform("apimart", ["apimart-image"])
        response = api_post("/api/generate/image", json={
            "platformId": "demo",
            "model": "apimart-image",
            "prompt": "a yellow square",
            "count": 1,
            "width": 1024,
            "height": 1024,
            "quality": "自动",
            "size": "auto",
            "referenceImages": [],
        })

        self.assertEqual(response.status_code, 200, response.text)
        request = next(item for item in FakeImageUpstream.requests if item["method"] == "POST")
        self.assertEqual(json.loads(request["body"])["size"], "auto")

    def test_openai_base64_result_is_saved_without_remote_download(self):
        self.save_platform("openai", ["openai-b64"])
        response = api_post("/api/generate/image", json={
            "platformId": "demo",
            "model": "openai-b64",
            "prompt": "a blue square",
            "count": 1,
            "width": 512,
            "height": 512,
            "quality": "高",
            "referenceImages": [],
        })

        self.assertEqual(response.status_code, 200, response.text)
        image = response.json()["images"][0]
        output = backend.config.asset_dir / "output" / image["url"].split("/")[-1]
        self.assertEqual(output.read_bytes(), PNG_BYTES)
        self.assertFalse(any(item["path"] == "/image.png" for item in FakeImageUpstream.requests))
        body = json.loads(next(item for item in FakeImageUpstream.requests if item["method"] == "POST")["body"])
        self.assertEqual(body["quality"], "high")

    def test_gpt_image_2_direct_does_not_force_response_format(self):
        self.save_platform("openai", ["gpt-image-2-direct"])
        response = api_post("/api/generate/image", json={
            "platformId": "demo",
            "model": "gpt-image-2-direct",
            "prompt": "a white square",
            "count": 1,
            "width": 1024,
            "height": 1024,
            "quality": "自动",
            "referenceImages": [],
        })

        self.assertEqual(response.status_code, 200, response.text)
        body = json.loads(next(item for item in FakeImageUpstream.requests if item["method"] == "POST")["body"])
        self.assertNotIn("response_format", body)

    def test_openai_reference_image_uses_multipart_edits_endpoint(self):
        self.save_platform("openai", ["openai-edit"])
        input_dir = backend.config.asset_dir / "input"
        input_dir.mkdir(parents=True, exist_ok=True)
        (input_dir / "reference.png").write_bytes(PNG_BYTES)
        response = api_post("/api/generate/image", json={
            "platformId": "demo",
            "model": "openai-edit",
            "prompt": "make it red",
            "count": 1,
            "width": 512,
            "height": 512,
            "quality": "自动",
            "referenceImages": ["/api/assets/input/reference.png"],
        })

        self.assertEqual(response.status_code, 200, response.text)
        request = next(item for item in FakeImageUpstream.requests if item["method"] == "POST")
        self.assertEqual(request["path"], "/v1/images/edits")
        self.assertIn("multipart/form-data", request["headers"]["Content-Type"])
        self.assertIn(b'name="image"', request["body"])
        self.assertIn(b"Content-Type: image/jpeg", request["body"])
        self.assertIn(b"\xff\xd8\xff", request["body"])

    def test_platform_without_credentials_is_rejected(self):
        request = ImageGenerateRequest(
            platformId="demo",
            model="image-model",
            prompt="",
            count=1,
            width=1024,
            height=1024,
            quality="自动",
            referenceImages=[],
        )
        settings = {
            "platforms": [{
                "id": "demo",
                "baseURL": "https://",
                "apiKey": "",
                "imageModels": ["image-model"],
            }],
        }

        with self.assertRaises(HTTPException) as context:
            backend.upstream.resolve_image_platform(request, settings)

        self.assertEqual(context.exception.status_code, 400)
        self.assertEqual(context.exception.detail, "图片生成平台请求配置不完整")

    def test_frontend_cannot_send_provider_credentials(self):
        payload = {
            "platformId": "demo",
            "model": "image-model",
            "prompt": "",
            "count": 1,
            "width": 1024,
            "height": 1024,
            "quality": "自动",
            "referenceImages": [],
            "apiKey": "must-not-leave-settings",
            "baseURL": "https://must-not-leave-settings.example",
            "apiConfig": {"token": "legacy-secret"},
        }

        with self.assertRaises(ValidationError):
            ImageGenerateRequest(**payload)

    def test_http_validation_error_does_not_echo_forbidden_credentials(self):
        response = api_post("/api/generate/image", json={
            "platformId": "demo",
            "model": "image-model",
            "prompt": "",
            "count": 1,
            "width": 1024,
            "height": 1024,
            "quality": "自动",
            "referenceImages": [],
            "apiKey": "must-not-appear-in-error",
        })

        self.assertEqual(response.status_code, 422)
        payload = response.json()
        self.assertEqual(payload["detail"], "请求参数无效")
        self.assertEqual(payload["error"], payload["detail"])
        self.assertIsInstance(payload.get("details"), list)
        self.assertTrue(payload["details"])
        for item in payload["details"]:
            self.assertIn("loc", item)
            self.assertIn("type", item)
            self.assertIn("msg", item)
            self.assertNotIn("input", item)
        self.assertNotIn("must-not-appear-in-error", response.text)

    def test_missing_platform_is_rejected(self):
        request = ImageGenerateRequest(
            platformId="missing",
            model="image-model",
            prompt="",
            count=1,
            width=1024,
            height=1024,
            quality="自动",
            referenceImages=[],
        )

        with self.assertRaises(HTTPException) as context:
            backend.upstream.resolve_image_platform(request, {"platforms": []})

        self.assertEqual(context.exception.status_code, 400)
        self.assertEqual(context.exception.detail, "图片生成平台不可用")

    def test_model_outside_platform_image_models_is_rejected(self):
        request = ImageGenerateRequest(
            platformId="demo",
            model="removed-model",
            prompt="",
            count=1,
            width=1024,
            height=1024,
            quality="自动",
            referenceImages=[],
        )
        settings = {
            "platforms": [{
                "id": "demo",
                "baseURL": "https://example.com/v1",
                "apiKey": "secret-token",
                "imageModels": ["image-model"],
            }],
        }

        with self.assertRaises(HTTPException) as context:
            backend.upstream.resolve_image_platform(request, settings)

        self.assertEqual(context.exception.status_code, 400)
        self.assertEqual(context.exception.detail, "图片生成模型不可用")

    def test_count_outside_supported_range_is_rejected(self):
        base = {
            "platformId": "demo",
            "model": "image-model",
            "prompt": "",
            "width": 1024,
            "height": 1024,
            "quality": "自动",
            "referenceImages": [],
        }
        for count in (0, 5):
            with self.subTest(count=count), self.assertRaises(ValidationError):
                ImageGenerateRequest(**base, count=count)

    def test_image_size_override_only_accepts_auto(self):
        with self.assertRaises(ValidationError):
            ImageGenerateRequest(platformId="demo", model="image-model", size="3:4")

    def test_dimensions_outside_supported_range_are_rejected(self):
        base = {
            "platformId": "demo",
            "model": "image-model",
            "prompt": "",
            "count": 1,
            "quality": "自动",
            "referenceImages": [],
        }
        for width, height in ((15, 1024), (8193, 1024), (1024, 15), (1024, 8193)):
            with self.subTest(width=width, height=height), self.assertRaises(ValidationError):
                ImageGenerateRequest(**base, width=width, height=height)


if __name__ == "__main__":
    unittest.main()
