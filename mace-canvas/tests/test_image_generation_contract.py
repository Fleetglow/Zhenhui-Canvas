import asyncio
import importlib.util
import tempfile
import unittest
import warnings
from pathlib import Path
from pydantic import ValidationError

warnings.filterwarnings("ignore", message="Using `httpx` with `starlette.testclient` is deprecated.*", category=Warning)
from fastapi.testclient import TestClient


BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
spec = importlib.util.spec_from_file_location("mace_canvas_generation_backend", BACKEND)
backend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend)


class ImageGenerationContractTest(unittest.TestCase):
    def test_valid_platform_returns_uniform_image_results(self):
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            backend.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "演示平台",
                    "baseURL": "https://example.com/v1",
                    "apiKey": "secret-token",
                    "imageModels": ["image-model"],
                    "textModels": [],
                }],
            }, settings_file)
            original = backend.SETTINGS_FILE
            backend.SETTINGS_FILE = settings_file
            try:
                request = backend.ImageGenerateRequest(
                    platformId="demo",
                    model="image-model",
                    prompt="一只猫",
                    count=2,
                    width=1024,
                    height=768,
                    quality="自动",
                    referenceImages=["/api/assets/input/reference.png"],
                )
                result = asyncio.run(backend.generate_image(request))
            finally:
                backend.SETTINGS_FILE = original

        self.assertTrue(result["success"])
        self.assertEqual(len(result["images"]), 2)
        self.assertEqual(
            [{"index": image["index"], "width": image["width"], "height": image["height"]} for image in result["images"]],
            [{"index": 0, "width": 1024, "height": 768}, {"index": 1, "width": 1024, "height": 768}],
        )
        self.assertNotIn("apiKey", str(result))
        self.assertNotIn("baseURL", str(result))

    def test_platform_without_credentials_is_rejected(self):
        request = backend.ImageGenerateRequest(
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

        with self.assertRaises(backend.HTTPException) as context:
            backend.resolve_image_platform(request, settings)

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
            backend.ImageGenerateRequest(**payload)

    def test_http_validation_error_does_not_echo_forbidden_credentials(self):
        client = TestClient(backend.app)
        response = client.post("/api/generate/image", json={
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
        self.assertEqual(response.json(), {"detail": "请求参数无效"})
        self.assertNotIn("must-not-appear-in-error", response.text)

    def test_missing_platform_is_rejected(self):
        request = backend.ImageGenerateRequest(
            platformId="missing",
            model="image-model",
            prompt="",
            count=1,
            width=1024,
            height=1024,
            quality="自动",
            referenceImages=[],
        )

        with self.assertRaises(backend.HTTPException) as context:
            backend.resolve_image_platform(request, {"platforms": []})

        self.assertEqual(context.exception.status_code, 400)
        self.assertEqual(context.exception.detail, "图片生成平台不可用")

    def test_model_outside_platform_image_models_is_rejected(self):
        request = backend.ImageGenerateRequest(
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

        with self.assertRaises(backend.HTTPException) as context:
            backend.resolve_image_platform(request, settings)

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
                backend.ImageGenerateRequest(**base, count=count)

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
                backend.ImageGenerateRequest(**base, width=width, height=height)


if __name__ == "__main__":
    unittest.main()
