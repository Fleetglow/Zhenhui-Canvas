import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
spec = importlib.util.spec_from_file_location("zhenhui_canvas_backend", BACKEND)
backend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend)


class ApiSettingsTest(unittest.TestCase):
    def test_protocol_is_persisted_and_legacy_platforms_default_to_openai(self):
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            payload = {
                "activePlatformId": "openai",
                "platforms": [
                    {"id": "openai", "name": "OpenAI", "baseURL": "https://example.com", "protocol": "openai"},
                    {"id": "legacy", "name": "旧平台", "baseURL": "https://legacy.example.com"},
                ],
            }

            backend.save_settings(payload, settings_file)
            stored = backend.load_settings(settings_file)["platforms"]

            self.assertEqual(stored[0]["protocol"], "openai")
            self.assertEqual(stored[1]["protocol"], "openai")

    def test_upstream_models_are_classified_like_infinite_canvas(self):
        self.assertEqual(backend.classify_upstream_model("gpt-image-2"), "image")
        self.assertEqual(backend.classify_upstream_model("gemini-3-pro-image"), "image")
        self.assertEqual(backend.classify_upstream_model("sora-2"), "video")
        self.assertEqual(backend.classify_upstream_model("kling-v3-image-to-video"), "video")
        self.assertEqual(backend.classify_upstream_model("gpt-5.5"), "text")

    def test_project_model_ignores_legacy_prompt_templates(self):
        templates = {
            "version": 1,
            "groups": [{"id": "group-default", "name": "默认", "isDefault": True, "order": 0}],
            "templates": [{"id": "template-100", "name": "测试", "groupId": "group-default", "content": "内容", "image": "/api/assets/input/template.png"}],
            "nextTemplateId": 101,
            "nextGroupId": 100,
        }
        dumped = backend.project_dict(backend.ProjectModel(promptTemplates=templates))
        self.assertNotIn("promptTemplates", dumped)
        self.assertNotIn("promptTemplates", backend.project_dict(backend.ProjectModel()))

    def test_api_key_is_persisted_but_only_mask_is_public(self):
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            payload = {
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "柏拉图AI",
                    "baseURL": "https://example.com/v1",
                    "apiKey": "secret-6D4P",
                    "imageModels": ["gpt-image-2"],
                    "textModels": ["gpt-5.5"],
                }],
            }

            backend.save_settings(payload, settings_file)
            stored = json.loads(settings_file.read_text(encoding="utf-8"))
            self.assertTrue(backend.is_encrypted(stored["platforms"][0]["apiKey"]))
            self.assertNotEqual(stored["platforms"][0]["apiKey"], "secret-6D4P")
            self.assertEqual(backend.load_settings(settings_file)["platforms"][0]["apiKey"], "secret-6D4P")

            public = backend.public_settings(backend.load_settings(settings_file))
            platform = public["platforms"][0]
            self.assertTrue(platform["hasApiKey"])
            self.assertTrue(platform["apiKeyMask"].endswith("6D4P"))
            self.assertNotIn("apiKey", platform)


if __name__ == "__main__":
    unittest.main()
