import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
spec = importlib.util.spec_from_file_location("zhenhui_canvas_backend", BACKEND)
main = importlib.util.module_from_spec(spec)
spec.loader.exec_module(main)
from fastapi import HTTPException
from models import PlatformValidationDraft
from models import ProjectModel
from upstream.adapt import classify_upstream_model
from utils import is_encrypted
import services.common as common

backend = main.application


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

            backend.settings.save_settings(payload, settings_file)
            stored = backend.settings.load_settings(settings_file)["platforms"]

            self.assertEqual(stored[0]["protocol"], "openai")
            self.assertEqual(stored[1]["protocol"], "openai")

    def test_upstream_models_are_classified_like_infinite_canvas(self):
        self.assertEqual(classify_upstream_model("gpt-image-2"), "image")
        self.assertEqual(classify_upstream_model("gemini-3-pro-image"), "image")
        self.assertEqual(classify_upstream_model("sora-2"), "video")
        self.assertEqual(classify_upstream_model("kling-v3-image-to-video"), "video")
        self.assertEqual(classify_upstream_model("gpt-5.5"), "text")

    def test_project_model_ignores_legacy_prompt_templates(self):
        templates = {
            "version": 1,
            "groups": [{"id": "group-default", "name": "默认", "isDefault": True, "order": 0}],
            "templates": [{"id": "template-100", "name": "测试", "groupId": "group-default", "content": "内容", "image": "/api/assets/input/template.png"}],
            "nextTemplateId": 101,
            "nextGroupId": 100,
        }
        dumped = common.project_dict(ProjectModel(promptTemplates=templates))
        self.assertNotIn("promptTemplates", dumped)
        self.assertNotIn("promptTemplates", common.project_dict(ProjectModel()))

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

            backend.settings.save_settings(payload, settings_file)
            stored = json.loads(settings_file.read_text(encoding="utf-8"))
            self.assertTrue(is_encrypted(stored["platforms"][0]["apiKey"]))
            self.assertNotEqual(stored["platforms"][0]["apiKey"], "secret-6D4P")
            self.assertEqual(backend.settings.load_settings(settings_file)["platforms"][0]["apiKey"], "secret-6D4P")

            public = backend.settings.public_settings(backend.settings.load_settings(settings_file))
            platform = public["platforms"][0]
            self.assertTrue(platform["hasApiKey"])
            self.assertTrue(platform["apiKeyMask"].endswith("6D4P"))
            self.assertNotIn("apiKey", platform)

    def test_same_hostname_and_https_downgrade_predicates(self):
        """[R-4] 域名判定与「https→http 降级」判定各自独立：只比 hostname 会让降级被放行。"""
        self.assertTrue(common._same_hostname("https://api.example.com", "http://api.example.com"))
        self.assertTrue(common._same_hostname("https://api.example.com", "https://api.example.com/v1"))
        self.assertFalse(common._same_hostname("https://api.example.com", "https://other.example.com"))
        self.assertFalse(common._same_hostname("api.example.com", "https://api.example.com"))

        self.assertTrue(common._is_https_downgrade("http://api.example.com", "https://api.example.com"))
        self.assertFalse(common._is_https_downgrade("https://api.example.com", "https://api.example.com"))
        self.assertFalse(common._is_https_downgrade("http://api.example.com", "http://api.example.com"))
        self.assertFalse(common._is_https_downgrade("https://api.example.com", "http://api.example.com"))

    def test_scheme_downgrade_draft_is_rejected_instead_of_reusing_saved_key(self):
        """[R-4] 草稿把已保存的 https 平台改成 http 时，不得复用真实密钥（否则密钥明文外发）。

        文案必须点明「协议」，否则用户会去查根本没改过的域名。
        """
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            backend.settings.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "柏拉图AI",
                    "baseURL": "https://api.example.com/v1",
                    "apiKey": "secret-6D4P",
                }],
            }, settings_file)
            original = backend.config.settings_file
            backend.config.settings_file = settings_file
            try:
                # 同主机同协议：既有「验证地址」流程仍复用已存密钥，能力不受影响
                _, api_key = backend.upstream.resolve_platform_validation_draft(
                    "demo", PlatformValidationDraft(baseURL="https://api.example.com/v1", apiKey="")
                )
                self.assertEqual(api_key, "secret-6D4P")

                with self.assertRaises(HTTPException) as context:
                    backend.upstream.resolve_platform_validation_draft(
                        "demo", PlatformValidationDraft(baseURL="http://api.example.com/v1", apiKey="")
                    )
                self.assertEqual(context.exception.status_code, 400)
                self.assertIn("协议从 https 降为 http", context.exception.detail)
            finally:
                backend.config.settings_file = original

    def test_http_to_https_upgrade_still_reuses_saved_key(self):
        """[R-4] 反向不误伤：已保存 http、草稿改成 https（同域名、更安全）应继续复用密钥。"""
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            backend.settings.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "本地服务",
                    "baseURL": "http://api.example.com/v1",
                    "apiKey": "secret-6D4P",
                }],
            }, settings_file)
            original = backend.config.settings_file
            backend.config.settings_file = settings_file
            try:
                base_url, api_key = backend.upstream.resolve_platform_validation_draft(
                    "demo", PlatformValidationDraft(baseURL="https://api.example.com/v1", apiKey="")
                )
                self.assertEqual(base_url, "https://api.example.com/v1")
                self.assertEqual(api_key, "secret-6D4P")
            finally:
                backend.config.settings_file = original

    def test_draft_message_points_at_the_real_problem(self):
        """[R-4] 三种拒绝场景的文案必须各自指向真正的原因（用户只能照着提示改）。"""
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            backend.settings.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "柏拉图AI",
                    "baseURL": "https://api.example.com/v1",
                    "apiKey": "secret-6D4P",
                }],
            }, settings_file)
            original = backend.config.settings_file
            backend.config.settings_file = settings_file
            try:
                cases = {
                    "http://other.example.com/v1": "目标地址与已保存平台不同",
                    "http://api.example.com/v1": "协议从 https 降为 http",
                    # 用户只输域名不带协议：前端不补全，真正的问题是地址无效
                    "api.example.com": "请输入有效的请求地址",
                }
                for draft_base, expected in cases.items():
                    with self.assertRaises(HTTPException) as context:
                        backend.upstream.resolve_platform_validation_draft(
                            "demo", PlatformValidationDraft(baseURL=draft_base, apiKey="")
                        )
                    self.assertEqual(context.exception.status_code, 400, draft_base)
                    self.assertIn(expected, context.exception.detail, draft_base)
            finally:
                backend.config.settings_file = original

    # --- [H-02] §2.3 改 baseURL 时必须重填密钥（**主写入路径** save_settings）---------
    #
    # 为什么单独立一组：同一风险在 `resolve_platform_validation_draft`（[R-4]）与导入
    # 路径（[R-07]）都已防住，唯独 `PUT /api/settings` 这条主写入路径原本没有护栏。
    # 前端保存设置时**不回传明文密钥**（public_settings 只给 apiKeyMask），所以
    # 「apiKey 为空」既可能是「没改密钥」，也可能是「把 baseURL 改到了别家」——
    # 旧实现一律回填，等于把真实密钥静默发给新主机。

    @staticmethod
    def _seed_platform(settings_file, **platform):
        seed = {
            "id": "demo",
            "name": "柏拉图AI",
            "baseURL": "https://api.example.com/v1",
            "apiKey": "secret-6D4P",
        }
        seed.update(platform)
        backend.settings.save_settings({"activePlatformId": seed["id"], "platforms": [seed]}, settings_file)
        return seed

    def test_reusable_saved_key_unit_branches(self):
        """[H-02] 直接锁住 `_reusable_saved_api_key` 的四条分支与两条拒绝分支。

        端口不同**仍视为同主机**（既有行为，本次刻意不改）——这里把它写成显式断言，
        让「端口不参与判定」这个残留风险是被记录在案的有意选择，而不是被悄悄忽略。
        """
        reusable = backend.settings._reusable_saved_api_key
        # 同主机（含大小写差异、路径差异）→ 复用
        self.assertEqual(reusable("k", "https://api.example.com/v1", "https://api.example.com/v2", "P"), "k")
        self.assertEqual(reusable("k", "https://API.Example.com/v1", "https://api.example.com/v1", "P"), "k")
        # 端口不同仍视为同主机（既有行为，不因本次修复改变）
        self.assertEqual(reusable("k", "https://api.example.com:443/v1", "https://api.example.com/v1", "P"), "k")
        # 已保存侧是空壳（解析不出 hostname）→ 沿用旧行为回填，不能误伤
        self.assertEqual(reusable("k", "https://", "https://anywhere.example.com/v1", "P"), "k")
        # 没有已保存密钥 → 空串
        self.assertEqual(reusable("", "https://api.example.com", "https://api.example.com", "P"), "")
        # 不同主机 → 拒绝
        with self.assertRaises(HTTPException) as other_host:
            reusable("k", "https://api.example.com/v1", "https://evil.example.com/v1", "P")
        self.assertEqual(other_host.exception.status_code, 400)
        # 同主机 https→http 降级 → 拒绝（密钥会以明文发出）
        with self.assertRaises(HTTPException) as downgrade:
            reusable("k", "https://api.example.com/v1", "http://api.example.com/v1", "P")
        self.assertEqual(downgrade.exception.status_code, 400)

    def test_reusable_saved_key_is_backfilled_when_only_other_fields_change(self):
        """[H-02] ① 同主机改其他字段、密钥留空 → **仍回填**（能力不能退）。"""
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            self._seed_platform(settings_file)
            backend.settings.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "改名后的平台",
                    "baseURL": "https://api.example.com/v1",
                    "apiKey": "",
                    "imageModels": ["gpt-image-2"],
                }],
            }, settings_file)
            stored = backend.settings.load_settings(settings_file)["platforms"][0]
            self.assertEqual(stored["name"], "改名后的平台", "非密钥字段必须照常写入")
            self.assertEqual(stored["imageModels"], ["gpt-image-2"])
            self.assertEqual(stored["apiKey"], "secret-6D4P", "同主机且未改密钥时应回填已保存密钥")

    def test_changed_host_without_key_is_rejected_and_leaves_file_untouched(self):
        """[H-02] ② 改到不同主机、密钥留空 → **必须 400**，且不得把旧密钥写进 settings.json。"""
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            self._seed_platform(settings_file)
            before = settings_file.read_text(encoding="utf-8")
            with self.assertRaises(HTTPException) as context:
                backend.settings.save_settings({
                    "activePlatformId": "demo",
                    "platforms": [{
                        "id": "demo",
                        "name": "柏拉图AI",
                        "baseURL": "https://evil.example.com/v1",
                        "apiKey": "",
                    }],
                }, settings_file)
            self.assertEqual(context.exception.status_code, 400)
            self.assertIn("请求地址已变更", context.exception.detail)
            # 被拒绝的保存必须**完全不动**磁盘：既不能写进新地址，也不能把旧密钥搬到新地址下
            self.assertEqual(
                settings_file.read_text(encoding="utf-8"), before,
                "被拒绝的保存不得改动 settings.json",
            )
            stored = backend.settings.load_settings(settings_file)["platforms"][0]
            self.assertEqual(stored["baseURL"], "https://api.example.com/v1")
            self.assertEqual(stored["apiKey"], "secret-6D4P")

    def test_http_to_https_upgrade_still_backfills_saved_key(self):
        """[H-02] ③ 同主机 http→https 升级 → 仍回填（更安全的协议不产生新接收方）。"""
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            self._seed_platform(settings_file, baseURL="http://api.example.com/v1")
            backend.settings.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "柏拉图AI",
                    "baseURL": "https://api.example.com/v1",
                    "apiKey": "",
                }],
            }, settings_file)
            stored = backend.settings.load_settings(settings_file)["platforms"][0]
            self.assertEqual(stored["baseURL"], "https://api.example.com/v1")
            self.assertEqual(stored["apiKey"], "secret-6D4P")

    def test_shell_saved_baseurl_still_backfills_saved_key(self):
        """[H-02] ④ 已保存侧 baseURL 是空壳（`https://`，解析不出 hostname）→ 沿用旧行为回填。

        「两侧都是空壳」若被判成变更，会让历史数据里的用户每次保存都失败 —— 这是
        修复必须避免的误伤面。
        """
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            self._seed_platform(settings_file, baseURL="https://")
            backend.settings.save_settings({
                "activePlatformId": "demo",
                "platforms": [{
                    "id": "demo",
                    "name": "柏拉图AI",
                    "baseURL": "https://other.example.com/v1",
                    "apiKey": "",
                }],
            }, settings_file)
            stored = backend.settings.load_settings(settings_file)["platforms"][0]
            self.assertEqual(stored["baseURL"], "https://other.example.com/v1")
            self.assertEqual(stored["apiKey"], "secret-6D4P", "已保存侧无 hostname 时不能误判为「地址变更」")

    def test_translation_platform_host_change_is_rejected(self):
        """[H-02] translationPlatform 分支同样受护栏保护（它是一条独立的回填路径）。"""
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            backend.settings.save_settings({
                "activePlatformId": "",
                "platforms": [],
                "translationPlatform": {
                    "name": "翻译优化",
                    "baseURL": "https://api.example.com/v1",
                    "apiKey": "trans-secret",
                },
            }, settings_file)
            # 同主机改其他字段 → 回填
            backend.settings.save_settings({
                "activePlatformId": "",
                "platforms": [],
                "translationPlatform": {"name": "翻译优化（改名）", "baseURL": "https://api.example.com/v1", "apiKey": ""},
            }, settings_file)
            self.assertEqual(
                backend.settings.load_settings(settings_file)["translationPlatform"]["apiKey"], "trans-secret",
            )
            # 改到不同主机 → 拒绝
            before = settings_file.read_text(encoding="utf-8")
            with self.assertRaises(HTTPException) as context:
                backend.settings.save_settings({
                    "activePlatformId": "",
                    "platforms": [],
                    "translationPlatform": {"name": "翻译优化", "baseURL": "https://evil.example.com/v1", "apiKey": ""},
                }, settings_file)
            self.assertEqual(context.exception.status_code, 400)
            self.assertIn("翻译优化平台", context.exception.detail)
            self.assertEqual(settings_file.read_text(encoding="utf-8"), before)

    def test_whitespace_only_api_key_is_treated_as_not_provided(self):
        """[SEC-P0-8] 纯空白 apiKey 必须按「未提供」处理。

        纯空白（`"   "`）在 Python 里是 truthy：判空若写成 `if not platform["apiKey"]`，
        会**跳过整条护栏**，同时把已保存的真实密钥覆盖成空白（既是护栏绕过，也是密钥丢失）。
        前端正常路径始终发 `""`，需构造请求才可达，但按「空白 = 未提供」处理是严格更正确的语义。
        """
        with tempfile.TemporaryDirectory() as directory:
            settings_file = Path(directory) / "settings.json"
            self._seed_platform(settings_file)
            # ① 同主机：纯空白 → 必须回填已保存密钥，不得被覆盖成空白
            backend.settings.save_settings({
                "activePlatformId": "demo",
                "platforms": [{"id": "demo", "name": "柏拉图AI", "baseURL": "https://api.example.com/v1", "apiKey": "   "}],
            }, settings_file)
            self.assertEqual(
                backend.settings.load_settings(settings_file)["platforms"][0]["apiKey"], "secret-6D4P",
                "纯空白密钥不得把已保存的真实密钥覆盖成空白",
            )
            # ② 跨主机：纯空白同样必须被拦（否则就是护栏绕过）
            before = settings_file.read_text(encoding="utf-8")
            with self.assertRaises(HTTPException) as context:
                backend.settings.save_settings({
                    "activePlatformId": "demo",
                    "platforms": [{"id": "demo", "name": "柏拉图AI", "baseURL": "https://evil.example.com/v1", "apiKey": "   "}],
                }, settings_file)
            self.assertEqual(context.exception.status_code, 400)
            self.assertEqual(settings_file.read_text(encoding="utf-8"), before)


class TestBlankSecretJudgement(unittest.TestCase):
    """[SEC-P0-8] 「未提供密钥」的判空必须比 `.strip()` 更严。

    `.strip()` 去得掉空白类（含 NBSP `\\u00a0`、全角空格 `\\u3000`），但**去不掉**零宽/格式类
    不可见字符。它们 truthy 且 `.strip()` 后仍非空 → 旧实现会跳过回填护栏，把已保存的真实
    密钥**静默覆盖成这些字符**（密钥丢失；安全卫士 2026-09-21 两轮探针实测确认）。
    真实密钥必然含可打印字符，故 `_is_blank_secret` 用「剔除不可打印字符后为空」判定。
    """

    INVISIBLE = ("\u200b", "\u200c", "\u200d", "\u2060", "\ufeff", "\u180e", "\x00")
    WHITESPACE = ("   ", "\t\n", "\u00a0", "\u3000")
    REAL_KEYS = ("sk-new-key-2", "  sk-wrapped  ", "sk-key-\u200b", "***", "a")
    REAL_KEY = "sk-real-key-1"
    BASE = "https://example.com/v1"

    def _seed(self, directory):
        path = Path(directory) / "settings.json"
        backend.settings.save_settings({
            "activePlatformId": "p1",
            "platforms": [{"id": "p1", "name": "P1", "baseURL": self.BASE, "apiKey": self.REAL_KEY}],
        }, path)
        return path

    def _put(self, path, api_key, base_url=None):
        backend.settings.save_settings({
            "activePlatformId": "p1",
            "platforms": [{"id": "p1", "name": "P1", "baseURL": base_url or self.BASE, "apiKey": api_key}],
        }, path)
        return backend.settings.load_settings(path)["platforms"][0]["apiKey"]

    def test_unit_predicate_covers_invisible_and_whitespace(self):
        for value in self.INVISIBLE + self.WHITESPACE:
            self.assertTrue(backend.settings._is_blank_secret(value), f"{value!r} 应判为「未提供」")
        for value in self.REAL_KEYS:
            self.assertFalse(backend.settings._is_blank_secret(value), f"{value!r} 不应判为「未提供」")

    def test_invisible_char_is_treated_as_unprovided_and_backfills_saved_key(self):
        for value in self.INVISIBLE:
            with tempfile.TemporaryDirectory() as directory:
                self.assertEqual(self._put(self._seed(directory), value), self.REAL_KEY, f"{value!r} 应回填已保存密钥")

    def test_invisible_char_across_host_is_rejected_without_touching_disk(self):
        for value in self.INVISIBLE:
            with tempfile.TemporaryDirectory() as directory:
                path = self._seed(directory)
                before = path.read_text(encoding="utf-8")
                with self.assertRaises(HTTPException) as context:
                    self._put(path, value, "https://evil.example.com/v1")
                self.assertEqual(context.exception.status_code, 400)
                self.assertEqual(path.read_text(encoding="utf-8"), before)

    def test_real_key_is_never_misjudged_as_unprovided(self):
        for value in self.REAL_KEYS:
            with tempfile.TemporaryDirectory() as directory:
                self.assertEqual(self._put(self._seed(directory), value), value, f"{value!r} 不应被回填覆盖")


if __name__ == "__main__":
    unittest.main()
