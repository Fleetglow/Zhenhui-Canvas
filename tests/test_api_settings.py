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

    def test_same_hostname_and_https_downgrade_predicates(self):
        """[R-4] 域名判定与「https→http 降级」判定各自独立：只比 hostname 会让降级被放行。"""
        self.assertTrue(backend._same_hostname("https://api.example.com", "http://api.example.com"))
        self.assertTrue(backend._same_hostname("https://api.example.com", "https://api.example.com/v1"))
        self.assertFalse(backend._same_hostname("https://api.example.com", "https://other.example.com"))
        self.assertFalse(backend._same_hostname("api.example.com", "https://api.example.com"))

        self.assertTrue(backend._is_https_downgrade("http://api.example.com", "https://api.example.com"))
        self.assertFalse(backend._is_https_downgrade("https://api.example.com", "https://api.example.com"))
        self.assertFalse(backend._is_https_downgrade("http://api.example.com", "http://api.example.com"))
        self.assertFalse(backend._is_https_downgrade("https://api.example.com", "http://api.example.com"))

    def test_scheme_downgrade_draft_is_rejected_instead_of_reusing_saved_key(self):
        """[R-4] 草稿把已保存的 https 平台改成 http 时，不得复用真实密钥（否则密钥明文外发）。

        文案必须点明「协议」，否则用户会去查根本没改过的域名。
        """
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            backend.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "柏拉图AI",
                    "baseURL": "https://api.example.com/v1",
                    "apiKey": "secret-6D4P",
                }],
            }, settings_file)
            original = backend.SETTINGS_FILE
            backend.SETTINGS_FILE = settings_file
            try:
                # 同主机同协议：既有「验证地址」流程仍复用已存密钥，能力不受影响
                _, api_key = backend.resolve_platform_validation_draft(
                    "demo", backend.PlatformValidationDraft(baseURL="https://api.example.com/v1", apiKey="")
                )
                self.assertEqual(api_key, "secret-6D4P")

                with self.assertRaises(backend.HTTPException) as context:
                    backend.resolve_platform_validation_draft(
                        "demo", backend.PlatformValidationDraft(baseURL="http://api.example.com/v1", apiKey="")
                    )
                self.assertEqual(context.exception.status_code, 400)
                self.assertIn("协议从 https 降为 http", context.exception.detail)
            finally:
                backend.SETTINGS_FILE = original

    def test_http_to_https_upgrade_still_reuses_saved_key(self):
        """[R-4] 反向不误伤：已保存 http、草稿改成 https（同域名、更安全）应继续复用密钥。"""
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            backend.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "本地服务",
                    "baseURL": "http://api.example.com/v1",
                    "apiKey": "secret-6D4P",
                }],
            }, settings_file)
            original = backend.SETTINGS_FILE
            backend.SETTINGS_FILE = settings_file
            try:
                base_url, api_key = backend.resolve_platform_validation_draft(
                    "demo", backend.PlatformValidationDraft(baseURL="https://api.example.com/v1", apiKey="")
                )
                self.assertEqual(base_url, "https://api.example.com/v1")
                self.assertEqual(api_key, "secret-6D4P")
            finally:
                backend.SETTINGS_FILE = original

    def test_draft_message_points_at_the_real_problem(self):
        """[R-4] 三种拒绝场景的文案必须各自指向真正的原因（用户只能照着提示改）。"""
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            backend.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "柏拉图AI",
                    "baseURL": "https://api.example.com/v1",
                    "apiKey": "secret-6D4P",
                }],
            }, settings_file)
            original = backend.SETTINGS_FILE
            backend.SETTINGS_FILE = settings_file
            try:
                cases = {
                    "http://other.example.com/v1": "目标地址与已保存平台不同",
                    "http://api.example.com/v1": "协议从 https 降为 http",
                    # 用户只输域名不带协议：前端不补全，真正的问题是地址无效
                    "api.example.com": "请输入有效的请求地址",
                }
                for draft_base, expected in cases.items():
                    with self.assertRaises(backend.HTTPException) as context:
                        backend.resolve_platform_validation_draft(
                            "demo", backend.PlatformValidationDraft(baseURL=draft_base, apiKey="")
                        )
                    self.assertEqual(context.exception.status_code, 400, draft_base)
                    self.assertIn(expected, context.exception.detail, draft_base)
            finally:
                backend.SETTINGS_FILE = original


if __name__ == "__main__":
    unittest.main()
