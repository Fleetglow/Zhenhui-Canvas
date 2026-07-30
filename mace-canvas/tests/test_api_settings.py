import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
spec = importlib.util.spec_from_file_location("mace_canvas_backend", BACKEND)
backend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend)


class ApiSettingsTest(unittest.TestCase):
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
            self.assertEqual(stored["platforms"][0]["apiKey"], "secret-6D4P")

            public = backend.public_settings(backend.load_settings(settings_file))
            platform = public["platforms"][0]
            self.assertTrue(platform["hasApiKey"])
            self.assertTrue(platform["apiKeyMask"].endswith("6D4P"))
            self.assertNotIn("apiKey", platform)


if __name__ == "__main__":
    unittest.main()
