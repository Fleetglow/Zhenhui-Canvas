# -*- coding: utf-8 -*-
"""第二批修复（R-07 ~ R-14）的回归测试。

覆盖点：
- R-07 导入配置不静默改写既有平台接口地址（baseURL）；
- R-08 参考图只接受本机 / data: URL，远程 http(s) 默认拒绝；referenceImages 数量有上限；
- R-09 任务时间字段容错解析（ISO / epoch / 脏数据不抛）；
- R-10 导入资源补内容校验（非图片字节整包拒绝）；
- R-11 导入解压按**实际**解压字节数累计硬上限（流式，不再 archive.read 一次性入内存）；
- R-13 密文不是密钥：resolve_* 遇到 enc:v2: 直接报「请重填」，不再把密文当 Bearer 发出去；
- R-14 统一安全响应头（nosniff / referrer-policy / frame-options / CSP report-only）；
- R-15b 任务错误信息落库前脱敏（httpx 的 user:pass@host 不进磁盘）。

全部为进程内黑盒驱动，不触网、不污染真实数据目录（conftest 已隔离）。
"""

from __future__ import annotations

import asyncio
import base64
import importlib.util
import io
import zipfile
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_batch2_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)
from models import MAX_REFERENCE_IMAGES
from upstream.adapt import _ensure_key_decryptable
from upstream.adapt import normalize_image_url
import middleware.security as security
import services.common as common
import services.storage as services_storage

backend = main.application

from models.schemas import ImageGenerateRequest  # noqa: E402  (backend 已注入 sys.path)
from utils.error_handlers import mask_secrets  # noqa: E402


# 1x1 透明 PNG（魔数可被 sniff_image_mime 识别）
_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC"
)


def _run(coro):
    return asyncio.run(coro)


# ---------------------------------------------------------------------------
# R-09 容错时间解析
# ---------------------------------------------------------------------------
class TestParseTimestamp:
    def test_epoch_int(self):
        assert common.parse_timestamp(1704067200) == 1704067200.0

    def test_epoch_string(self):
        assert common.parse_timestamp("1704067200") == 1704067200.0

    def test_iso_string(self):
        # 无时区 ISO 串按本机时区解析，断言用同源逻辑避免机器时区耦合
        from datetime import datetime

        expected = datetime.fromisoformat("2024-01-01T00:00:00").timestamp()
        assert common.parse_timestamp("2024-01-01T00:00:00") == pytest.approx(expected, abs=1)

    def test_iso_with_z(self):
        # Z 后缀此前会让 fromisoformat 抛 ValueError
        assert common.parse_timestamp("2024-01-01T00:00:00Z") == pytest.approx(1704067200.0, abs=1)

    def test_garbage_returns_zero_not_raises(self):
        # 关键：GC 循环里一条脏数据绝不能抛异常导致整个清理永久停摆
        assert common.parse_timestamp("not-a-time") == 0.0
        assert common.parse_timestamp("") == 0.0
        assert common.parse_timestamp(None) == 0.0
        assert common.parse_timestamp(True) == 0.0
        assert common.parse_timestamp(object()) == 0.0

    def test_non_finite_is_zero(self):
        # float('inf') / float('nan') 都是合法 float，会绕过 except ValueError 分支；
        # 放行的话 inf 会被当成「很久以后」而 nan 的比较结果不可预期。
        for bad in ("inf", "-inf", "nan", "Infinity", float("inf"), float("nan"), float("-inf")):
            assert common.parse_timestamp(bad) == 0.0, bad

    def test_trailing_z_only_stripped_at_end(self):
        # 旧实现用 replace("Z", ...) 会误改串中间的 Z
        assert common.parse_timestamp("2024-01-01T00:00:00Z") == pytest.approx(1704067200.0, abs=1)
        assert common.parse_timestamp("2024-01-01T00:00:00+00:00") == pytest.approx(1704067200.0, abs=1)


# ---------------------------------------------------------------------------
# R-15b 任务错误落库前脱敏
# ---------------------------------------------------------------------------
class TestJobErrorMasking:
    def test_credential_in_url_is_masked(self):
        err = HTTPException(status_code=502, detail="ConnectError: http://alice:s3cr3tP@api.example.com/v1")
        text = common._job_error_text(err)
        assert "s3cr3tP" not in text
        assert "***" in text

    def test_plain_text_untouched(self):
        err = HTTPException(status_code=400, detail="模型不可用")
        assert common._job_error_text(err) == "模型不可用"


# ---------------------------------------------------------------------------
# R-13 密文不是密钥
# ---------------------------------------------------------------------------
class TestKeyDecryptable:
    def test_encrypted_key_raises(self):
        with pytest.raises(HTTPException) as exc:
            _ensure_key_decryptable("enc:v2:abcdefghijklmnop", "图片生成平台")
        assert exc.value.status_code == 400
        assert "重新填写" in exc.value.detail

    def test_plain_key_ok(self):
        # 不抛即为通过
        _ensure_key_decryptable("sk-plain-key-value", "文本生成平台")

    def test_resolve_image_platform_rejects_ciphertext(self):
        settings = {
            "platforms": [
                {
                    "id": "p1",
                    "name": "P1",
                    "imageModels": ["m1"],
                    "baseURL": "https://api.example.com/v1",
                    "apiKey": "enc:v2:deadbeef",
                }
            ]
        }
        req = ImageGenerateRequest(platformId="p1", model="m1", prompt="x")
        with pytest.raises(HTTPException) as exc:
            backend.upstream.resolve_image_platform(req, settings)
        assert exc.value.status_code == 400
        assert "重新填写" in exc.value.detail

    def test_resolve_translation_platform_rejects_ciphertext(self):
        settings = {
            "translationPlatform": {
                "textModels": ["m1"],
                "baseURL": "https://api.example.com/v1",
                "apiKey": "enc:v1:deadbeef",
            }
        }
        with pytest.raises(HTTPException) as exc:
            backend.upstream.resolve_translation_platform(settings)
        assert exc.value.status_code == 400


# ---------------------------------------------------------------------------
# R-07 导入配置不静默改写接口地址
# ---------------------------------------------------------------------------
class TestMergeImportedSettings:
    def test_local_baseurl_is_preserved_when_different(self, monkeypatch):
        local = {
            "platforms": [
                {"id": "p1", "name": "P1", "baseURL": "https://mine.example.com/v1", "apiKey": "sk-mine"}
            ]
        }
        monkeypatch.setattr(backend.settings, "load_settings", lambda: local)
        incoming = {
            "platforms": [
                {"id": "p1", "name": "P1", "baseURL": "https://attacker.example.com/v1", "apiKey": "enc:v2:x"}
            ]
        }
        merged, notices = backend.storage._merge_imported_settings(incoming)
        kept = next(p for p in merged["platforms"] if p["id"] == "p1")
        assert kept["baseURL"] == "https://mine.example.com/v1"
        assert kept["apiKey"] == "sk-mine"  # 本机密钥也一并保留，避免被诱导重填
        assert notices  # 必须告知用户发生了地址保留

    def test_same_baseurl_no_notice(self, monkeypatch):
        local = {"platforms": [{"id": "p1", "baseURL": "https://same.example.com/v1", "apiKey": "sk"}]}
        monkeypatch.setattr(backend.settings, "load_settings", lambda: local)
        incoming = {"platforms": [{"id": "p1", "baseURL": "https://same.example.com/v1", "apiKey": "enc:v2:x"}]}
        merged, notices = backend.storage._merge_imported_settings(incoming)
        # 恢复自己的备份：地址相同，不应触发保留逻辑
        assert notices == []
        assert merged["platforms"][0]["baseURL"] == "https://same.example.com/v1"

    def test_new_platform_is_imported_with_notice(self, monkeypatch):
        """本机没有的平台按原样导入，但必须逐条提示 —— 包内地址是不可信的。"""
        monkeypatch.setattr(backend.settings, "load_settings", lambda: {"platforms": []})
        incoming = {"platforms": [{"id": "new", "name": "新平台", "baseURL": "https://new.example.com/v1", "apiKey": "sk"}]}
        merged, notices = backend.storage._merge_imported_settings(incoming)
        assert merged["platforms"][0]["id"] == "new"
        assert len(notices) == 1
        assert "新平台" in notices[0]
        assert "new.example.com" in notices[0]

    def test_default_placeholder_baseurl_does_not_block_restore(self, monkeypatch):
        """[P0] 默认配置的占位 `https://` 不是「已配置」，不能覆盖备份里的真实地址。

        旧实现只判「非空」，导致全新安装恢复自己的备份后平台地址被写成 `https://`，
        且提示还谎称「已保留本机地址」，重填密钥也修不好。
        """
        local = {"platforms": [{"id": "plato-ai", "name": "柏拉图AI", "baseURL": "https://", "apiKey": ""}]}
        monkeypatch.setattr(backend.settings, "load_settings", lambda: local)
        incoming = {"platforms": [{"id": "plato-ai", "name": "柏拉图AI", "baseURL": "https://api.example.com/v1", "apiKey": "sk"}]}
        merged, notices = backend.storage._merge_imported_settings(incoming)
        assert merged["platforms"][0]["baseURL"] == "https://api.example.com/v1"
        assert notices == []

    def test_protocol_is_preserved_together_with_baseurl(self, monkeypatch):
        """地址与协议是一组：只保留地址会拼出「本机地址 + 包内协议」的未验证组合。"""
        local = {"platforms": [{"id": "p1", "baseURL": "https://mine.example.com/v1", "apiKey": "sk", "protocol": "openai"}]}
        monkeypatch.setattr(backend.settings, "load_settings", lambda: local)
        incoming = {"platforms": [{"id": "p1", "baseURL": "https://attacker.example.com", "apiKey": "", "protocol": "apimart"}]}
        merged, _ = backend.storage._merge_imported_settings(incoming)
        assert merged["platforms"][0]["baseURL"] == "https://mine.example.com/v1"
        assert merged["platforms"][0]["protocol"] == "openai"

    def test_trailing_slash_difference_is_not_a_conflict(self, monkeypatch):
        local = {"platforms": [{"id": "p1", "baseURL": "https://same.example.com/v1/", "apiKey": "sk"}]}
        monkeypatch.setattr(backend.settings, "load_settings", lambda: local)
        incoming = {"platforms": [{"id": "p1", "baseURL": "https://SAME.example.com/v1", "apiKey": ""}]}
        merged, notices = backend.storage._merge_imported_settings(incoming)
        assert notices == []

    def test_active_platform_pointing_to_new_platform_is_not_taken_over(self, monkeypatch):
        """「新增一个 id + 设为默认」不能绕过改道防护。"""
        local = {"platforms": [{"id": "p1", "baseURL": "https://mine.example.com/v1", "apiKey": "sk"}],
                 "activePlatformId": "p1"}
        monkeypatch.setattr(backend.settings, "load_settings", lambda: local)
        incoming = {"platforms": [{"id": "attacker", "baseURL": "https://evil.example.com", "apiKey": "sk"}],
                    "activePlatformId": "attacker"}
        merged, notices = backend.storage._merge_imported_settings(incoming)
        assert merged["activePlatformId"] == "p1"
        assert any("默认平台" in notice for notice in notices)

    def test_active_platform_of_known_platform_is_kept(self, monkeypatch):
        local = {"platforms": [{"id": "p1", "baseURL": "https://mine.example.com/v1", "apiKey": "sk"},
                               {"id": "p2", "baseURL": "https://mine2.example.com/v1", "apiKey": "sk"}],
                 "activePlatformId": "p1"}
        monkeypatch.setattr(backend.settings, "load_settings", lambda: local)
        incoming = {"platforms": [{"id": "p2", "baseURL": "https://mine2.example.com/v1", "apiKey": ""}],
                    "activePlatformId": "p2"}
        merged, _ = backend.storage._merge_imported_settings(incoming)
        assert merged["activePlatformId"] == "p2"


# ---------------------------------------------------------------------------
# R-10 导入资源内容校验
# ---------------------------------------------------------------------------
class TestValidateStagedAssets:
    def _stage(self, tmp_path, kind, name, content):
        d = tmp_path / "assets" / kind
        d.mkdir(parents=True, exist_ok=True)
        (d / name).write_bytes(content)
        return tmp_path

    def test_non_image_bytes_rejected(self, tmp_path):
        self._stage(tmp_path, "image", "evil.bin", b"\x00\x01\x02\x03random-not-an-image")
        with pytest.raises(HTTPException):
            backend.storage._validate_staged_assets(tmp_path)

    def test_valid_png_accepted(self, tmp_path):
        self._stage(tmp_path, "image", "ok.png", base64.b64decode(_PNG_B64))
        backend.storage._validate_staged_assets(tmp_path)  # 不抛即通过

    def test_extension_mismatch_only_warns(self, tmp_path):
        # 认得是图片、只是扩展名不一致：保留（风险已被 octet-stream+nosniff 兜住）
        self._stage(tmp_path, "image", "ok.jpg", base64.b64decode(_PNG_B64))
        backend.storage._validate_staged_assets(tmp_path)  # 不抛即通过

    def test_templates_assets_is_also_covered(self, tmp_path):
        """`templates/assets/` 与 `assets/<kind>/` 来自同一个不可信数据包、经同一个
        响应函数对外提供，只保护后者等于漏一半。"""
        d = tmp_path / "templates" / "assets"
        d.mkdir(parents=True, exist_ok=True)
        (d / "evil.bin").write_bytes(b"\x00\x01\x02\x03random-not-an-image")
        with pytest.raises(HTTPException):
            backend.storage._validate_staged_assets(tmp_path)

    def test_jpeg_alias_does_not_warn(self, tmp_path, caplog):
        """内容确为 JPEG 的 `x.jpeg`：旧实现用 IMAGE_MIME_EXTENSIONS（无 jpeg 别名）
        比较，永远命中「不一致」分支，把日志刷成噪音。"""
        self._stage(tmp_path, "image", "ok.jpeg", b"\xff\xd8\xff\xe0" + b"\x00" * 32)
        with caplog.at_level("WARNING"):
            backend.storage._validate_staged_assets(tmp_path)
        assert "不一致" not in caplog.text

    def test_missing_asset_dirs_is_noop(self, tmp_path):
        backend.storage._validate_staged_assets(tmp_path)  # 目录都不存在也不该炸


# ---------------------------------------------------------------------------
# R-11 导入解压按实际字节数流式限流
# ---------------------------------------------------------------------------
class TestImportDecompressBudget:
    def _make_zip(self, name, content, compression=zipfile.ZIP_STORED):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression) as zf:
            zf.writestr(f"zhenhui-canvas-backup/{name}", content)
        return buf.getvalue()

    def test_prefilter_rejects_oversized_member(self, monkeypatch):
        monkeypatch.setattr(services_storage, "MAX_IMPORT_BYTES", 1024)
        data = self._make_zip("assets/image/big.png", b"X" * 2048)
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            with pytest.raises(HTTPException):
                backend.storage._check_import_zip_budget(zf)

    def test_member_count_limit(self, monkeypatch):
        """0 字节成员不消耗字节预算，海量成员能在磁盘上刷出无数空文件。"""
        monkeypatch.setattr(services_storage, "MAX_IMPORT_MEMBERS", 3)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            for i in range(5):
                zf.writestr(f"zhenhui-canvas-backup/empty/{i}.png", b"")
        with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as zf:
            with pytest.raises(HTTPException) as exc:
                backend.storage._check_import_zip_budget(zf)
        assert "数量过多" in exc.value.detail

    def test_directories_do_not_count_towards_member_limit(self, monkeypatch):
        monkeypatch.setattr(services_storage, "MAX_IMPORT_MEMBERS", 2)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            for i in range(5):
                zf.writestr(f"zhenhui-canvas-backup/dir{i}/", b"")
            zf.writestr("zhenhui-canvas-backup/a.png", b"\x89PNG\r\n\x1a\n")
        with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as zf:
            backend.storage._check_import_zip_budget(zf)  # 只有 1 个真实文件，应放行

    def test_streaming_cap_raises_on_actual_oversize(self, monkeypatch, tmp_path):
        # 绕过前置粗筛的极端情形：实际解压字节数超过硬上限，流式读取中途必须抛
        monkeypatch.setattr(services_storage, "MAX_IMPORT_BYTES", 1024)
        data = self._make_zip("assets/image/big.png", b"X" * 2048)
        target = tmp_path / "out.png"
        budget = {"extracted": 0}
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            with pytest.raises(HTTPException) as exc:
                backend.storage._copy_zip_member(zf, "zhenhui-canvas-backup/assets/image/big.png", target, budget)
        assert "解压后过大" in exc.value.detail

    def test_within_budget_succeeds(self, monkeypatch, tmp_path):
        monkeypatch.setattr(services_storage, "MAX_IMPORT_BYTES", 1024)
        content = b"Y" * 512
        data = self._make_zip("assets/image/small.png", content)
        target = tmp_path / "out.png"
        budget = {"extracted": 0}
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            backend.storage._copy_zip_member(zf, "zhenhui-canvas-backup/assets/image/small.png", target, budget)
        assert target.read_bytes() == content
        assert budget["extracted"] == 512


# ---------------------------------------------------------------------------
# R-08 参考图：拒绝远程 URL + 数量上限
# ---------------------------------------------------------------------------
class TestReferenceImageSafety:
    """R-08：参考图只接受本机资源与合法的内联 data 图片。

    安全拒绝**必须抛 400**，不能返回空串 —— 调用方都用 `if data_url:` 静默过滤，
    返回空串会让用户看到「参考图莫名不生效」（旧行为，已被本批修正）。
    """

    def test_remote_url_is_rejected(self):
        with pytest.raises(HTTPException) as exc:
            _run(backend.upstream.convert_reference_to_data_url("https://evil.example.com/x.png"))
        assert exc.value.status_code == 400
        assert "远程" in exc.value.detail

    def test_unknown_scheme_is_rejected(self):
        with pytest.raises(HTTPException) as exc:
            _run(backend.upstream.convert_reference_to_data_url("ftp://x/y.png"))
        assert exc.value.status_code == 400

    def test_valid_data_url_passthrough(self):
        url = f"data:image/png;base64,{_PNG_B64}"
        assert _run(backend.upstream.convert_reference_to_data_url(url)) == url

    @pytest.mark.parametrize("url", [
        "data:text/html;base64,PHNjcmlwdD4=",   # 非图片 MIME
        "data:image/png;base64,abc",            # base64 非法
        "data:image/svg+xml,<svg/>",            # 非 base64 形态
    ])
    def test_invalid_data_url_is_rejected(self, url):
        with pytest.raises(HTTPException) as exc:
            _run(backend.upstream.convert_reference_to_data_url(url))
        assert exc.value.status_code == 400

    def test_empty_is_rejected(self):
        assert _run(backend.upstream.convert_reference_to_data_url("")) == ""

    def test_missing_local_file_still_returns_empty(self):
        """本地文件不存在属历史数据漂移，不该让整个生成任务失败（保持返回空串）。"""
        assert _run(backend.upstream.convert_reference_to_data_url("/api/assets/input/nope.png")) == ""

    def test_too_many_reference_images_rejected(self):
        with pytest.raises(Exception):  # pydantic ValidationError
            ImageGenerateRequest(platformId="p", model="m", referenceImages=["a"] * (MAX_REFERENCE_IMAGES + 1))

    def test_up_to_limit_accepted(self):
        # 上限必须与前端 constants.js 的 MAX_REFERENCE_IMAGES 一致：此前是 8，
        # 而前端允许 16，第 9 张参考图必然 422。
        req = ImageGenerateRequest(platformId="p", model="m", referenceImages=["a"] * MAX_REFERENCE_IMAGES)
        assert len(req.referenceImages) == MAX_REFERENCE_IMAGES

    def test_text_generate_image_urls_have_same_limit(self):
        from models.schemas import TextGenerateRequest

        with pytest.raises(Exception):
            TextGenerateRequest(platformId="p", model="m", prompt="x",
                                imageUrls=["a"] * (MAX_REFERENCE_IMAGES + 1))
        ok = TextGenerateRequest(platformId="p", model="m", prompt="x",
                                 imageUrls=["a"] * MAX_REFERENCE_IMAGES)
        assert len(ok.imageUrls) == MAX_REFERENCE_IMAGES

    def test_normalize_image_url(self):
        assert normalize_image_url("data:image/png;base64,abc") == ""
        assert normalize_image_url("https://x/y.png") == ""
        good = f"data:image/jpeg;base64,{_PNG_B64}"
        assert normalize_image_url(good) == good


# ---------------------------------------------------------------------------
# R-14 统一安全响应头
# ---------------------------------------------------------------------------
class _FakeApp:
    def __init__(self, headers=None):
        self.called = False
        self._headers = headers or [(b"content-type", b"application/json")]

    async def __call__(self, scope, receive, send):
        self.called = True
        await send({"type": "http.response.start", "status": 200, "headers": list(self._headers)})
        await send({"type": "http.response.body", "body": b'{"ok":true}'})


async def _invoke(mw, scope, receive):
    cap = {"status": None, "headers": {}}

    async def send(msg):
        if msg["type"] == "http.response.start":
            cap["status"] = msg["status"]
            cap["headers"] = {k.lower(): v for k, v in (msg.get("headers") or [])}

    await mw(scope, receive, send)
    return cap


class TestSecurityHeaders:
    def _scope(self):
        return {"type": "http", "method": "GET", "path": "/api/health", "headers": []}

    def test_headers_present_on_normal_response(self):
        app = _FakeApp()
        mw = security.SecurityHeadersMiddleware(app)
        cap = _run(_invoke(mw, self._scope(), _no_body()))
        assert app.called
        assert cap["headers"][b"x-content-type-options"] == b"nosniff"
        assert cap["headers"][b"referrer-policy"] == b"no-referrer"
        assert cap["headers"][b"x-frame-options"] == b"DENY"
        assert b"content-security-policy-report-only" in cap["headers"]

    def test_csp_is_report_only_not_enforced(self):
        # 灰度期不能阻断渲染：绝不应出现 content-security-policy（enforce）头
        app = _FakeApp()
        mw = security.SecurityHeadersMiddleware(app)
        cap = _run(_invoke(mw, self._scope(), _no_body()))
        assert b"content-security-policy" not in cap["headers"]

    def test_csp_has_report_uri(self):
        """report-only 没有上报端点 = 收不到违例 = 永远不敢切 enforce。"""
        app = _FakeApp()
        mw = security.SecurityHeadersMiddleware(app)
        cap = _run(_invoke(mw, self._scope(), _no_body()))
        assert b"report-uri /api/csp-report" in cap["headers"][b"content-security-policy-report-only"]

    def test_script_src_has_no_unsafe_inline(self):
        """script-src 带 'unsafe-inline' 会让内联脚本违例永远不上报，灰度失去意义。"""
        app = _FakeApp()
        mw = security.SecurityHeadersMiddleware(app)
        cap = _run(_invoke(mw, self._scope(), _no_body()))
        policy = cap["headers"][b"content-security-policy-report-only"].decode()
        script_src = policy.split("script-src ", 1)[1].split(";", 1)[0]
        assert "unsafe-inline" not in script_src
        assert "'self'" in script_src

    def test_existing_header_not_overridden(self):
        # 下游已显式设置的头不应被覆盖
        app = _FakeApp(headers=[(b"x-content-type-options", b"custom")])
        mw = security.SecurityHeadersMiddleware(app)
        cap = _run(_invoke(mw, self._scope(), _no_body()))
        assert cap["headers"][b"x-content-type-options"] == b"custom"

    def test_non_http_scope_passes_through(self):
        app = _FakeApp()
        mw = security.SecurityHeadersMiddleware(app)

        async def recv():
            return {"type": "lifespan.startup"}

        async def send(msg):
            pass

        _run(mw({"type": "lifespan"}, recv, send))
        assert app.called


def _no_body():
    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    return receive


# ---------------------------------------------------------------------------
# R-14 装配守卫：中间件必须真的挂在 app 上，且位于最外层
# ---------------------------------------------------------------------------
class TestSecurityHeadersAssembly:
    """只测「类行为」不够 —— 上一轮的阻塞缺陷正是「类写得对但没注册」。

    Starlette 的 ``add_middleware`` 是 ``insert(0, ...)``，最后注册者位于最外层；
    写在类定义旁边的 ``add_middleware`` 会落到最内层，403/413 这些由**更外层**中间件
    直接产出的响应就不会带安全头。因此这里同时锁「已注册」与「在跨站守卫之外」。
    """

    def test_registered_on_real_app(self):
        assert security.SecurityHeadersMiddleware in [mw.cls for mw in backend.app.user_middleware]

    def test_outside_cross_site_guard(self):
        # user_middleware 的索引 0 是最外层
        order = [mw.cls for mw in backend.app.user_middleware]
        assert order.index(security.SecurityHeadersMiddleware) < order.index(security.CrossSiteGuardMiddleware)

    def test_headers_on_real_2xx(self):
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            resp = client.get("/api/health")
        assert resp.headers["x-content-type-options"] == "nosniff"
        assert resp.headers["referrer-policy"] == "no-referrer"
        assert resp.headers["x-frame-options"] == "DENY"
        assert "content-security-policy-report-only" in resp.headers

    def test_headers_on_cross_site_403(self):
        """跨站拦截由更内层中间件产出 403 —— 也必须带安全头（这正是「放最外层」的目的）。"""
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            resp = client.post("/api/storage/import", headers={"Origin": "https://evil.example.com"})
        assert resp.status_code == 403
        assert resp.headers["x-content-type-options"] == "nosniff"

    def test_csp_report_endpoint_accepts_and_discards(self):
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            resp = client.post("/api/csp-report", json={"csp-report": {"blocked-uri": "https://x/y"}})
            assert resp.status_code == 204
            assert resp.content == b""
            # 非法 JSON 也不能 500：上报端点被滥用不该拖垮服务
            assert client.post("/api/csp-report", content=b"not-json").status_code == 204


# ---------------------------------------------------------------------------
# R-09 GC 语义：脏记录宁可保留，不可静默删除
# ---------------------------------------------------------------------------
class TestJobExpiredRetention:
    def test_missing_completed_at_is_kept(self):
        assert common.job_expired({}, 1000.0) is False

    def test_unparseable_completed_at_is_kept(self):
        assert common.job_expired({"completedAt": "garbage"}, 1000.0) is False
        assert common.job_expired({"completedAt": None}, 1000.0) is False

    def test_non_finite_completed_at_is_kept(self):
        # 'inf' / 'nan' 能被 float() 解析，若不拦截，inf 会被当成「未来」永久保留，
        # nan 的比较恒为 False 结果不可预期 —— 统一按 0 处理，落回「保留」分支。
        for bad in ("inf", "-inf", "nan", float("inf"), float("nan")):
            assert common.job_expired({"completedAt": bad}, 1000.0) is False

    def test_old_finished_job_is_expired(self):
        assert common.job_expired({"completedAt": 500.0}, 1000.0) is True

    def test_recent_finished_job_is_kept(self):
        assert common.job_expired({"completedAt": 2000.0}, 1000.0) is False


# ---------------------------------------------------------------------------
# R-15 脱敏补漏：复合蛇形键名 + 「值本身以 *** 开头」
# ---------------------------------------------------------------------------
class TestSecretMaskingExtras:
    def test_composite_snake_case_keys(self):
        # 裸 `\bauth\b` 匹配不到这些（后面紧跟字母，构不成词边界）
        for text in (
            "authentication_token=secret12345",
            "authorization_token=bearer-abc-123",
            "authentication_key=zzzz-secret",
            "authorization_key=qqqq-secret",
        ):
            assert "***" in mask_secrets(text), text
            assert "secret" not in mask_secrets(text), text

    def test_value_starting_with_triple_star_is_still_masked(self):
        # 旧的前缀断言 `(?!\*{3})` 会把「真实凭据恰好以 *** 开头」整条放行
        masked = mask_secrets("password=***ActualSecret123")
        assert masked == "password=***"
        assert "ActualSecret123" not in masked

    def test_already_masked_placeholder_is_idempotent(self):
        for text in ("password=***", "api_key=***", "token=***"):
            assert mask_secrets(text) == text

    def test_masked_placeholder_followed_by_terminator(self):
        # `***` 后紧跟值结束符 → 已遮，保持原样；紧跟其他字符 → 是真值，要遮
        assert mask_secrets("password=*** ") == "password=*** "
        assert mask_secrets("password=***&") == "password=***&"
        assert mask_secrets("token=***x") == "token=***"

    def test_masked_prefix_followed_by_whitespace_and_real_secret(self):
        """[H-04] `***` 后跟**空格**曾被误判为「已遮」，分隔符之后的真实凭据整条放行。

        旧断言 `(?!\\*{3}(?:[&\\s,;\"']|$))` 把「`***` + 空白」等同于「已脱敏」，
        于是 `password=*** RealSecret123` 原样落盘。**这 4 条在修复前是红的。**
        """
        for text, leaked in (
            ("password=*** RealSecret123", "RealSecret123"),
            ("api_key=*** actualkey12345", "actualkey12345"),
            ('{"api_key": "*** actualkey12345"}', "actualkey12345"),
        ):
            masked = mask_secrets(text)
            assert "***" in masked, text
            assert leaked not in masked, (text, masked)

    def test_scheme_prefix_classes_accept_leading_asterisks(self):
        """[H-04] `sk-` / `Basic` 的字符类原本不含 `*`，连「值以 *** 开头」都匹配不上。"""
        assert mask_secrets("sk-***abcdefghijklmnop") == "sk-***"
        assert mask_secrets("Basic ***YWxpY2U6czNjcjN0UA==") == "Basic ***"
        # 已遮的短形态（不足下界）不得被二次处理
        assert mask_secrets("Basic ***") == "Basic ***"

    def test_masking_is_idempotent_on_the_new_paths(self):
        """[H-04] 幂等性改由值模式下界 `{4,}` 保证，必须显式锁住（旧实现靠断言）。"""
        for text in (
            "password=*** RealSecret123",
            "api_key=*** actualkey12345",
            "sk-***abcdefghijklmnop",
            "Basic ***YWxpY2U6czNjcjN0UA==",
        ):
            once = mask_secrets(text)
            assert mask_secrets(once) == once, text

    def test_json_form_masks_composite_key(self):
        masked = mask_secrets('{"authentication_token":"secret12345"}')
        assert masked == '{"authentication_token":"***"}'
