# -*- coding: utf-8 -*-
"""导入接口的**拒绝路径**测试（R-34 的前置保护网）。

已有 `test_import_rollback_and_sse.py` 覆盖的是「导入中途失败如何回滚」；
本文件覆盖的是「什么样的数据包应当在一开始就被拒」—— 这是 R-34 要把
`import_storage`（约 112 行单函数）拆成 stream_to_temp / validate_archive /
import_config / import_projects / swap_and_report 之前必须钉住的行为：
拆分最容易改坏的就是「哪些校验在什么顺序上发生」。

断言的是**外部可观察结果**（状态码 + 磁盘未被改动），不依赖内部函数怎么切分，
这样拆分后这些用例仍然成立 —— 否则它们就不是保护网，而是重构的绊脚石。
"""

from __future__ import annotations

import importlib.util
import io
import json
import zipfile
from pathlib import Path

import pytest

import warnings

warnings.filterwarnings(
    "ignore",
    message="Using `httpx` with `starlette.testclient` is deprecated.*",
    category=Warning,
)

from fastapi.testclient import TestClient  # noqa: E402

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_import_rejections_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)


backend = main.application

ROOT = "zhenhui-canvas-backup/"
PROJECT_ID = "a" * 32


def _package(*, version=2, include_manifest=True, extra_members=None, settings=None, project_payload=None) -> bytes:
    """打包一个最小合法数据包。

    - ``settings`` 非 None 时写入 ``settings.json``（用于覆盖「配置已写盘」这条路径）；
    - ``project_payload`` 用于替换 ``projects/<id>/project.json`` 的内容（默认合法）。
    """
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        if include_manifest:
            archive.writestr(f"{ROOT}manifest.json", json.dumps({"version": version}))
        archive.writestr(f"{ROOT}projects.json", json.dumps({
            "projects": [{"id": PROJECT_ID, "name": "导入项目"}],
            "activeProjectId": PROJECT_ID,
        }))
        archive.writestr(f"{ROOT}templates/prompt-templates.json", json.dumps({}))
        if settings is not None:
            archive.writestr(f"{ROOT}settings.json", json.dumps(settings))
        archive.writestr(f"{ROOT}projects/{PROJECT_ID}/project.json", json.dumps(
            project_payload if project_payload is not None else {
                "version": 1,
                "revision": 0,
                "nodes": [],
                "connections": [],
            }
        ))
        for name, content in (extra_members or {}).items():
            archive.writestr(name, content)
    return buffer.getvalue()


def _post(package: bytes, query: str = "includeConfig=false&includeProject=true"):
    with TestClient(backend.app, base_url="http://127.0.0.1") as client:
        return client.post(
            f"/api/storage/import?{query}",
            content=package,
            headers={"Content-Type": "application/zip"},
        )


class TestImportRejections:
    def test_both_scopes_disabled_is_rejected(self):
        # 什么都没选 —— 应在动任何数据之前就拒
        response = _post(_package(), "includeConfig=false&includeProject=false")
        assert response.status_code == 400

    def test_non_zip_payload_is_rejected_not_crashing(self):
        """上传的不是 zip：应当 400，而不是让 `zipfile.BadZipFile` 冒成 500。

        这条同时是安全断言 —— 内部异常直接冒泡会把栈信息带进响应/日志。
        """
        response = _post(b"this is definitely not a zip file" * 10)
        assert response.status_code == 400

    def test_missing_manifest_is_rejected(self):
        response = _post(_package(include_manifest=False))
        assert response.status_code == 400
        assert "数据包" in response.json().get("detail", "")

    def test_unsupported_manifest_version_is_rejected(self):
        response = _post(_package(version=1))
        assert response.status_code == 400

    def test_non_numeric_manifest_version_is_rejected_not_crashing(self):
        """version 不是数字时必须是 400，而不是让 int() 抛 500。"""
        assert _post(_package(version="abc")).status_code == 400

    def test_null_manifest_version_is_rejected_not_crashing(self):
        # 键存在但值为 null：manifest.get("version", 0) 拿到的是 None，int(None) 抛 TypeError
        assert _post(_package(version=None)).status_code == 400

    def test_array_manifest_version_is_rejected_not_crashing(self):
        # int([]) 抛的是 TypeError 而非 ValueError，同样不能冒成 500
        assert _post(_package(version=[])).status_code == 400

    def test_object_manifest_version_is_rejected_not_crashing(self):
        assert _post(_package(version={})).status_code == 400

    def test_zip_bomb_is_rejected_by_ratio(self):
        """高压缩比（声明大小 / 压缩后大小 超 MAX_IMPORT_RATIO）应在读成员之前被拒。"""
        # 2MB 的重复字节，deflate 后只有几 KB，压缩比远超上限
        payload = b"a" * (2 * 1024 * 1024)
        response = _post(_package(extra_members={f"{ROOT}bomb.bin": payload}))
        assert response.status_code == 400

    def test_rejected_import_leaves_no_staging_residue(self):
        """被拒后不应留下残留目录 —— 否则多次失败会慢慢堆满数据目录。"""
        before = {path.name for path in backend.config.data_dir.iterdir()} if backend.config.data_dir.exists() else set()
        assert _post(_package(include_manifest=False)).status_code == 400
        after = {path.name for path in backend.config.data_dir.iterdir()}
        staging = {name for name in after - before if name.startswith(".import-")}
        assert not staging, f"被拒的导入留下了临时文件：{staging}"


class TestImportRollbackAcrossStages:
    """跨阶段部分写入的回滚契约。

    现有用例全是「包本身不合法 → 400」，只覆盖 `_validate_import_archive` 一个阶段。
    真正脆弱的是「配置已写盘成功、随后项目校验失败」这条路径：写盘发生在
    `_import_config_from_archive` 内部，所以 `applied_config` 必须在调用**之前**置位；
    否则异常路径会跳过配置回滚 —— 用户看到「导入失败」，设置却被静默改成数据包里的内容。
    """

    INTRUDER_PLATFORM_ID = "intruder-platform"

    @pytest.fixture(autouse=True)
    def _restore_settings(self):
        """本类会改写**会话共享**临时目录里的 settings.json —— 用完必须还原。

        否则「导入前的配置」这一种子会残留给后面所有读 /api/settings 的用例，
        把「跨用例洁净」变成隐式前提。
        """
        settings_file = backend.config.settings_file
        original = settings_file.read_bytes() if settings_file.is_file() else None
        try:
            yield
        finally:
            if original is None:
                settings_file.unlink(missing_ok=True)
            else:
                settings_file.write_bytes(original)

    @staticmethod
    def _seed_local_settings():
        backend.settings._write_settings(backend.settings.normalize_settings({
            "platforms": [{
                "id": "local-platform",
                "name": "本机平台",
                "baseURL": "https://local.example",
                "apiKey": "",
                "protocol": "openai",
                "imageModels": [],
                "textModels": [],
            }],
        }))

    def test_project_validation_failure_rolls_back_config(self):
        self._seed_local_settings()
        package = _package(
            # 包内配置带一个本机没有的平台：一旦真的写盘成功且未回滚，/api/settings 就能看到它
            settings={
                "activePlatformId": self.INTRUDER_PLATFORM_ID,
                "platforms": [{
                    "id": self.INTRUDER_PLATFORM_ID,
                    "name": "数据包里的平台",
                    "baseURL": "https://evil.example",
                    "apiKey": "",
                    "protocol": "openai",
                    "imageModels": [],
                    "textModels": [],
                }],
            },
            # data 必须是 dict：[] 会被 ProjectModel 拒绝，足以让「项目校验」阶段失败
            project_payload={
                "version": 1,
                "revision": 0,
                "nodes": [{"id": 1, "data": []}],
                "connections": [],
            },
        )
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            before = client.get("/api/settings").json()
            response = client.post(
                "/api/storage/import?includeConfig=true&includeProject=true",
                content=package,
                headers={"Content-Type": "application/zip"},
            )
            assert response.status_code >= 400, "项目数据非法时导入必须失败"
            after = client.get("/api/settings").json()

        assert after == before, "配置已写盘但后续阶段失败，必须回滚到导入前的配置"
        assert not any(
            platform.get("id") == self.INTRUDER_PLATFORM_ID
            for platform in after.get("platforms", [])
        ), "数据包里的平台不应残留在配置中"


if __name__ == "__main__":
    pytest.main([__file__])
