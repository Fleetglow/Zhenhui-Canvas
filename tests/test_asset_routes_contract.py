# -*- coding: utf-8 -*-
"""`/api/assets` 三条路由的端到端契约测试（R-33 / R-32 的前置保护网）。

**为什么必须先写这个文件**：`backend/api/asset.py` 是 ``app.state`` **最重的消费者**
—— 三条路由一共 12 处 ``req.app.state.*`` 取值（`ASSET_TYPES` / `read_upload_limited` /
`sniff_image_mime` / `IMAGE_MIME_EXTENSIONS` / `asset_path` / `atomic_write_bytes` /
`asset_file_response` / `_read_index` / `_require_indexed_project`）。但在本文件之前，
它是**一条用例都没有**的：R-33 把服务定位器换成带类型注解的 ``Deps`` dataclass 时，
漏注册一个字段、或把 ``ASSET_TYPES`` 拼成 ``asset_types``，表现就是「上传图片 500」，
而当时全部 283 条测试会**全绿**——因为没有一条真的穿过这条路由。

**这些断言为什么必须是真实 HTTP**：依赖是在**路由函数体内**通过 ``req.app.state``
现取的（`api/asset.py:18-23`）。直接调 ``backend.save_asset(...)`` 的函数级断言
抓不到「依赖没注入」这件事 —— 那正是 R-33 最主要的失败模式。所以这里一律走
``TestClient`` + lifespan，让依赖真的被取一次。

已知边界（写用例时实测确认，见文件末尾 TestProjectScopedAssets 的说明）：
``project_assets(project_id)``（main.py:1173）**恒返回共享的 ``ASSET_DIR``**，
``projectId`` 只用于校验、不改变落盘路径。因此项目级 URL 与全局 URL 指向同一个文件 ——
这是存量项目数据依赖的契约，本文件显式把它钉住。
"""

from __future__ import annotations

import base64
import importlib.util
import warnings
from pathlib import Path

import pytest

# 与 test_image_generation_contract.py / test_job_routes_contract.py 保持一致
warnings.filterwarnings(
    "ignore",
    message="Using `httpx` with `starlette.testclient` is deprecated.*",
    category=Warning,
)

from fastapi.testclient import TestClient  # noqa: E402

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_asset_routes_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)
from utils import sniff_image_mime
import constants

backend = main.application


PNG_BYTES = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
# 声明成 image/png 但内容不是图片：用来验证「魔数优先、声明兜底」（utils/media.py:30）
HTML_BYTES = b"<!doctype html><script>alert(1)</script>"


def _upload(client, *, name="photo.png", kind="input", content=PNG_BYTES,
            content_type="image/png", project_id=None):
    """POST /api/assets —— 真实 multipart 上传。"""
    data = {"name": name, "kind": kind}
    if project_id is not None:
        data["projectId"] = project_id
    return client.post("/api/assets", files={"file": (name, content, content_type)}, data=data)


@pytest.fixture
def client(tmp_path):
    """真实 app + **用例级**数据目录隔离。

    必须以 ``with`` 进入 TestClient：``app.state`` 的依赖在 lifespan 里注册，
    不走 lifespan 则 ``req.app.state.ASSET_TYPES`` 根本不存在，断言会假红。
    base_url 用回环地址，否则被 TrustedHostMiddleware 400。
    """
    original_data_dir = backend.config.data_dir
    backend.storage.set_data_dir(tmp_path, persist=False)
    try:
        with TestClient(backend.app, base_url="http://127.0.0.1") as test_client:
            yield test_client
    finally:
        backend.storage.set_data_dir(original_data_dir, persist=False)


def _active_project_id() -> str:
    """取当前数据目录里的 activeProjectId（索引不存在时 _read_index 会自建）。"""
    return backend.index._read_index()["activeProjectId"]


def _stored_assets(kind: str = "input") -> list[Path]:
    return sorted(path for path in (backend.config.asset_dir / kind).rglob("*") if path.is_file())


class TestSaveAsset:
    """POST /api/assets —— 上传路径的分支与顺序。"""

    def test_upload_returns_url_and_filename(self, client):
        response = _upload(client)
        assert response.status_code == 200, response.text

        body = response.json()
        filename = body["filename"]
        # 扩展名由魔数反查（IMAGE_MIME_EXTENSIONS[image/png] == "png"），不是照抄客户端后缀
        assert filename.endswith(".png")
        assert body["url"] == f"/api/assets/input/{filename}"

        # 真正落盘，且字节级一致（锁 atomic_write_bytes 确实被调用）
        stored = backend.config.asset_dir / "input" / filename
        assert stored.is_file(), "上传成功但磁盘上没有文件"
        assert stored.read_bytes() == PNG_BYTES

    def test_invalid_kind_rejected_before_persisting(self, client):
        """kind 校验必须在读文件体**之前**（api/asset.py:26 早于 :28）。

        顺序反了的后果是「非法 kind 也先把文件写进磁盘」，属于静默落脏数据。
        """
        response = _upload(client, kind="not-a-kind")
        assert response.status_code == 400
        assert response.json()["detail"] == "无效的图片资源类型"
        assert _stored_assets() == [], "非法 kind 不应产生任何落盘文件"

    @pytest.mark.parametrize("content_type", ["text/html", "application/octet-stream"])
    def test_non_image_bytes_rejected(self, client, content_type):
        """魔数认不出、声明类型也不是图片 → 400（utils/media.py:30-52）。

        "完全没声明"这一档无法在 HTTP 层构造：httpx 会按文件后缀自动补 Content-Type，
        拿不到 declared 为空的请求。改由下面的纯函数断言直接覆盖。
        """
        response = _upload(client, name="evil.png", content=HTML_BYTES, content_type=content_type)
        assert response.status_code == 400, response.text
        assert response.json()["detail"] == "不支持的图片格式"
        assert _stored_assets() == [], "被拒绝的上传不应产生任何落盘文件"

    def test_sniff_returns_none_without_declared_type(self):
        """无声明、魔数又不认 → None（HTTP 层构造不出这一档，见上条注释）。"""
        assert sniff_image_mime(HTML_BYTES) is None
        assert sniff_image_mime(b"") is None
        # 魔数命中时声明被忽略（"魔数优先"的另一半语义）
        assert sniff_image_mime(PNG_BYTES, "text/html") == "image/png"

    # 刻意**不**为下面这个分支写断言（沿用 TestCancelTerminalStateProtection 的取舍：
    # 未拍板的语义不锁死在测试里）：
    #
    #   _upload(client, content=HTML_BYTES, content_type="image/png")  → 200，存成 .png
    #
    # 即「魔数认不出时，客户端声明的 image/* 会被当作兜底接受」（utils/media.py:48-52）。
    # 这是一条真实的类型冒用面（可把任意字节存成 .png），当前靠安全头的
    # X-Content-Type-Options: nosniff 兜住渲染风险，但**扩展名/Content-Type 本身是假的**。
    # 将来无论收紧还是保留，上面 test_non_image_bytes_rejected 都必须成立，
    # 所以本文件不把它钉成契约 —— 已在盘点报告里单列为待决项。

    def test_empty_file_rejected(self, client):
        response = _upload(client, name="empty.png", content=b"")
        assert response.status_code == 400
        assert response.json()["detail"] == f"图片为空或超过 {constants.MAX_ASSET_MB}MB"
        assert _stored_assets() == [], "空文件不得落盘"

    def test_client_name_is_sanitized(self, client):
        """文件名取自客户端可控的 name 字段，必须清掉路径分隔符与上级目录片段。"""
        response = _upload(client, name="../../evil name.png")
        assert response.status_code == 200, response.text

        filename = response.json()["filename"]
        assert ".." not in filename
        assert "/" not in filename and "\\" not in filename
        assert filename.startswith("evil-name-"), f"stem 未按规则归一化: {filename}"

    @pytest.mark.parametrize("project_id", ["a" * 32, "not-a-project-id"])
    def test_unknown_project_rejected_404(self, client, project_id):
        """两种非法 projectId 都必须 404：

        - 32 位十六进制但不在索引里 → `_project_in_index` 分支（main.py:282）
        - 连格式都不对 → `_project_path` 的正则分支（main.py:271）

        两者对外文案一致（"项目不存在"），前端只按状态码处理。
        """
        response = _upload(client, project_id=project_id)
        assert response.status_code == 404
        assert response.json()["detail"] == "项目不存在"
        assert _stored_assets() == []


class TestAssetPathGuard:
    """`asset_path` 的路径护栏。

    HTTP 层拿不到这个分支：`filename` 是单段路径参数，带 `/` 的请求在路由匹配阶段
    就 404 了（uvicorn/TestClient 会把 `%2F` 解成 `/`），永远到不了 `asset_path`。
    这里直接对纯函数断言补齐，与仓库既有的 `normalize_image_url` 单测同一手法。
    """

    def test_traversal_filename_rejected(self):
        from fastapi import HTTPException

        with pytest.raises(HTTPException) as excinfo:
            backend.assets.asset_path("input", "../../settings.json")
        assert excinfo.value.status_code == 400
        assert excinfo.value.detail == "无效的图片资源路径"

    def test_unknown_kind_rejected(self):
        from fastapi import HTTPException

        with pytest.raises(HTTPException) as excinfo:
            backend.assets.asset_path("anything", "a.png")
        assert excinfo.value.status_code == 400


class TestProjectScopedAssets:
    """项目级 URL 与全局 URL 必须指向同一个文件。

    实测事实：`project_assets(project_id)`（main.py:1173）**恒返回共享的 ASSET_DIR**，
    `projectId` 只做校验、不改变落盘路径（历史上项目资产已被 migrations.py:97-113
    归位到共享目录，`project_assets` 是遗留的间接层）。

    这不是"可以顺手修掉的 bug"：前端把 `/api/projects/<pid>/assets/...` 这类 URL
    **存进了 project.json**，一旦重构时"恢复"成按项目分目录，所有存量项目的图片
    会瞬间变成 404 —— 正是本项目反复踩的「老数据静默消失」。所以这里把它钉成契约：
    将来真要改，这条会红，那是**预期行为**，请带着数据迁移方案一起改。
    """

    def test_project_scoped_upload_returns_project_url(self, client):
        project_id = _active_project_id()
        response = _upload(client, project_id=project_id)
        assert response.status_code == 200, response.text

        body = response.json()
        assert body["url"] == f"/api/projects/{project_id}/assets/input/{body['filename']}"
        # 落盘位置仍是共享 assets 目录（不是 <project>/assets）
        assert (backend.config.asset_dir / "input" / body["filename"]).is_file()

    def test_project_url_and_global_url_resolve_to_same_file(self, client):
        project_id = _active_project_id()
        filename = _upload(client, project_id=project_id).json()["filename"]

        # `asset_path` 带不带 projectId 必须给出同一个路径 —— 这是上面那条契约的根源
        assert backend.assets.asset_path("input", filename, project_id) == backend.assets.asset_path("input", filename)

        by_project = client.get(f"/api/projects/{project_id}/assets/input/{filename}")
        by_global = client.get(f"/api/assets/input/{filename}")

        assert by_project.status_code == 200, by_project.text
        assert by_global.status_code == 200, by_global.text
        assert by_project.content == by_global.content == PNG_BYTES


class TestGetAsset:
    """GET /api/assets/{kind}/{filename}"""

    def test_get_returns_file_content(self, client):
        filename = _upload(client).json()["filename"]
        response = client.get(f"/api/assets/input/{filename}")

        assert response.status_code == 200
        assert response.content == PNG_BYTES
        assert response.headers["content-type"].startswith("image/png")

    def test_get_missing_returns_404(self, client):
        response = client.get("/api/assets/input/no-such-file.png")
        assert response.status_code == 404
        assert response.json()["detail"] == "图片资源不存在"

    def test_unknown_extension_forces_download(self, client):
        """[R-10] 非图片扩展名必须强制下载，不能让浏览器按内容嗅探渲染。

        utils/media.py:59-71：未知扩展名走 `FileResponse(filename=...)`，
        Starlette 据此生成 `Content-Disposition: attachment`。
        """
        target = backend.config.asset_dir / "input" / "notes.txt"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(HTML_BYTES)

        response = client.get("/api/assets/input/notes.txt")
        assert response.status_code == 200
        assert "attachment" in response.headers.get("content-disposition", ""), (
            "未知扩展名必须带 Content-Disposition: attachment"
        )


class TestDeleteAsset:
    """DELETE /api/assets/{kind}/{filename}"""

    def test_delete_removes_file_and_is_idempotent(self, client):
        filename = _upload(client).json()["filename"]

        first = client.delete(f"/api/assets/input/{filename}")
        assert first.status_code == 200
        assert first.json() == {"success": True}
        assert not (backend.config.asset_dir / "input" / filename).exists(), "DELETE 后文件应已删除"

        # 重复 DELETE 必须幂等：文件已不存在时**不报错**（api/asset.py:65 只在存在时 unlink）
        second = client.delete(f"/api/assets/input/{filename}")
        assert second.status_code == 200, "重复 DELETE 不应 404"
        assert second.json() == {"success": True}

    def test_delete_invalid_kind_rejected(self, client):
        response = client.delete("/api/assets/not-a-kind/a.png")
        assert response.status_code == 400
        assert response.json()["detail"] == "无效的图片资源路径"


if __name__ == "__main__":
    pytest.main([__file__])
