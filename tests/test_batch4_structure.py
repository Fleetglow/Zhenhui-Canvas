# -*- coding: utf-8 -*-
"""第四批修复（结构债与可维护性，R-29 ~ R-40）的回归测试。

已落地项：
- R-29 无状态纯函数从 main.py 迁入 utils（零行为变更，调用点不动）；
- R-37 图片生成任务文件名 `agent-tasks.json` → `image-tasks.json`，且**旧数据必须还能读回**；
- R-37 Agent 任务 TTL 与图片生成 TTL 拆成两个常量。

文件名这类改动的风险在于「老数据静默消失」—— 测试通过不等于数据安全，
所以这里显式验证「只存在旧名文件」时仍能读到、写入后旧名被清理。
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_batch4_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)
from models import ImageGenerateRequest
from models import ProjectLoadModel
from models import ProjectModel
from models import TranslateOptimizeRequest
from utils import asset_file_response
from utils import atomic_write_bytes
from utils import atomic_write_text
from utils import quarantine_corrupt_file
from utils import sniff_image_mime
import constants

backend = main.application


def _run(coro):
    return asyncio.run(coro)


# 以下常量定义在 models/schemas.py（main.py 只是使用者）
from models.schemas import (  # noqa: E402
    MAX_PROJECT_NODES,
    MAX_PROMPT_LENGTH,
    MAX_VIEWPORT_COORDINATE,
    MAX_VIEWPORT_SCALE,
)


# ---------------------------------------------------------------------------
# R-29 搬迁后的纯函数仍可用
# ---------------------------------------------------------------------------
class TestExtractedHelpers:
    def test_atomic_write_helpers_come_from_utils(self):
        # 函数体已搬走，但 main 模块里同名可调用，保证调用点零改动
        assert atomic_write_text is not None
        assert atomic_write_bytes is not None
        assert quarantine_corrupt_file is not None
        assert sniff_image_mime is not None
        assert asset_file_response is not None

    def test_atomic_write_text_leaves_no_temp_file(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "sub" / "a.json"
            atomic_write_text(target, '{"ok": true}')
            assert json.loads(target.read_text(encoding="utf-8")) == {"ok": True}
            # 唯一 tmp 名，正常路径下不应残留
            assert not any(p.name.startswith(".a.json.") for p in target.parent.iterdir())

    def test_sniff_image_mime_still_detects_by_magic(self):
        assert sniff_image_mime(b"\x89PNG\r\n\x1a\nrest") == "image/png"
        assert sniff_image_mime(b"\xff\xd8\xffrest") == "image/jpeg"
        assert sniff_image_mime(b"not an image at all") is None


# ---------------------------------------------------------------------------
# R-37 文件名迁移 + 旧数据兼容
# ---------------------------------------------------------------------------#
# [R-31] 两套 job store 已合并为参数化的 `JobStore`：read / write 不再是模块级函数，
# 断言目标随之改为 `backend.generation_store.read/write`（意图与断言内容均不变）。

class TestGenerationStoreRename:
    def _setup(self, directory):
        old_projects = backend.config.projects_dir
        backend.config.projects_dir = Path(directory) / "projects"
        return old_projects

    def test_new_name_is_image_tasks(self):
        assert constants.GENERATION_STORE_NAME == "image-tasks.json"
        assert constants.LEGACY_GENERATION_STORE_NAME == "agent-tasks.json"

    def test_legacy_file_is_still_readable(self):
        """只有旧名文件时，数据必须还能读回来 —— 否则老数据会静默消失。"""
        with tempfile.TemporaryDirectory() as directory:
            old = self._setup(directory)
            try:
                project_id = "c" * 32
                project_dir = backend.config.projects_dir / project_id
                project_dir.mkdir(parents=True)
                legacy = project_dir / "agent-tasks.json"
                legacy.write_text(json.dumps({"j1": {"status": "generating"}}), encoding="utf-8")

                store = backend.jobs.generation_store.read(project_id)
                assert store == {"j1": {"status": "generating"}}
            finally:
                backend.config.projects_dir = old

    def test_write_lands_on_new_name_and_clears_legacy(self):
        """写入只落新名，并在成功后清掉旧名文件，完成迁移。"""
        with tempfile.TemporaryDirectory() as directory:
            old = self._setup(directory)
            try:
                project_id = "d" * 32
                project_dir = backend.config.projects_dir / project_id
                project_dir.mkdir(parents=True)
                legacy = project_dir / "agent-tasks.json"
                legacy.write_text(json.dumps({"j1": {"status": "generating"}}), encoding="utf-8")

                _run(backend.jobs.generation_store.write(project_id, {"j1": {"status": "success"}}))

                new_file = project_dir / "image-tasks.json"
                assert new_file.is_file(), "应写入新文件名"
                assert not legacy.exists(), "迁移完成后旧名文件应被清理"
                assert backend.jobs.generation_store.read(project_id) == {"j1": {"status": "success"}}
            finally:
                backend.config.projects_dir = old
                backend.runtime.generation_job_projects.clear()
                backend.runtime.generation_job_index.clear()

    def test_reindex_reads_both_names_without_duplicating(self):
        """新旧文件名共存时，同一项目只能被索引一次。"""
        with tempfile.TemporaryDirectory() as directory:
            old = self._setup(directory)
            try:
                legacy_project = "e" * 32
                modern_project = "f" * 32
                (backend.config.projects_dir / legacy_project).mkdir(parents=True)
                (backend.config.projects_dir / modern_project).mkdir(parents=True)
                (backend.config.projects_dir / legacy_project / "agent-tasks.json").write_text(
                    json.dumps({"old": {"status": "generating"}}), encoding="utf-8")
                (backend.config.projects_dir / modern_project / "image-tasks.json").write_text(
                    json.dumps({"new": {"status": "generating"}}), encoding="utf-8")

                backend.runtime.generation_job_projects.clear()
                backend.runtime.generation_job_index.clear()
                backend.jobs.reindex_job_stores()

                assert backend.runtime.generation_job_projects.get("old") == legacy_project
                assert backend.runtime.generation_job_projects.get("new") == modern_project
                assert backend.runtime.generation_job_index[legacy_project] == {"old"}
                assert backend.runtime.generation_job_index[modern_project] == {"new"}
            finally:
                backend.config.projects_dir = old
                backend.runtime.generation_job_projects.clear()
                backend.runtime.generation_job_index.clear()

    def test_ttl_constants_are_separate(self):
        # 拆分的全部意义是「后续可以各自调整」，所以只断言两个名字都独立存在且有效，
        # 不断言当前值相等 —— 那会把「暂时相同」固化成契约，将来合法地调开值反而报错。
        assert constants.GENERATION_JOB_TTL > 0
        assert constants.AGENT_CHAT_JOB_TTL > 0

    def test_both_names_present_merges_legacy_only_jobs(self):
        """新旧文件名并存时，旧名里新名没有的 job 不能被丢弃。

        只在新名缺失时回退旧名是不够的：写入成功后旧名会被清掉，
        若旧名独有的 job 没被并入，它们就永久消失了。
        """
        with tempfile.TemporaryDirectory() as directory:
            old = self._setup(directory)
            try:
                project_id = "a" * 32
                project_dir = backend.config.projects_dir / project_id
                project_dir.mkdir(parents=True)
                (project_dir / "image-tasks.json").write_text(
                    json.dumps({"shared": {"status": "success"}}), encoding="utf-8")
                (project_dir / "agent-tasks.json").write_text(
                    json.dumps({"shared": {"status": "generating"}, "legacy_only": {"status": "error"}}),
                    encoding="utf-8")

                store = backend.jobs.generation_store.read(project_id)
                # 同 id 以新名为准，旧名独有的 job 必须保留
                assert store["shared"] == {"status": "success"}
                assert store["legacy_only"] == {"status": "error"}

                _run(backend.jobs.generation_store.write(project_id, store))
                assert not (project_dir / "agent-tasks.json").exists()
                assert backend.jobs.generation_store.read(project_id) == store
            finally:
                backend.config.projects_dir = old
                backend.runtime.generation_job_projects.clear()
                backend.runtime.generation_job_index.clear()


# ---------------------------------------------------------------------------
# F-11 / D-13 / D-14：低风险的防御性约束
#
# 这类改动的**主要风险不是拦不住坏人，而是误伤合法数据**（导入/加载直接 422，
# 用户打不开自己的画布）。所以下面每个约束都同时验证「超限被拒」与「合法值放行」。
# ---------------------------------------------------------------------------
class TestDefensiveConstraints:
    def test_allowed_hosts_has_no_port_entries(self):
        # [F-11] Starlette 先剥离 Host 的端口再比对，带端口的条目永远匹配不上。
        # 只断言列表本身：源码注释里会提到被删掉的旧字符串，整篇搜索会误判。
        import re

        source = BACKEND.read_text(encoding="utf-8")
        match = re.search(r"allowed_hosts=\[([^\]]*)\]", source)
        assert match, "未找到 allowed_hosts 配置"
        entries = match.group(1)
        assert ":" not in entries, f"allowed_hosts 不应含端口（永远匹配不上）: {entries}"
        assert "127.0.0.1" in entries and "localhost" in entries

    def test_prompt_within_limit_is_accepted(self):
        request = ImageGenerateRequest(platformId="p", model="m", prompt="x" * 2000)
        assert len(request.prompt) == 2000

    def test_prompt_over_limit_is_rejected(self):
        from pydantic import ValidationError

        with pytest.raises(ValidationError):
            ImageGenerateRequest(platformId="p", model="m", prompt="x" * (MAX_PROMPT_LENGTH + 1))

    def test_empty_prompt_still_allowed_for_image_editing(self):
        # 图生图/编辑场景「只给参考图、不写提示词」是合法用法，不能强制非空
        request = ImageGenerateRequest(platformId="p", model="m")
        assert request.prompt == ""

    def test_viewport_rejects_non_finite_values(self):
        from pydantic import ValidationError

        for bad in (float("nan"), float("inf")):
            with pytest.raises(ValidationError):
                ProjectModel(viewport={"x": bad, "y": 0, "scale": 1})

    def test_viewport_rejects_absurd_coordinates(self):
        from pydantic import ValidationError

        with pytest.raises(ValidationError):
            ProjectModel(viewport={"x": 1e12, "y": 0, "scale": 1})

    def test_viewport_tolerates_legacy_missing_or_odd_values(self):
        # 老项目可能存了 null 或字符串坐标 —— 拒绝会让整个项目加载失败，代价更高
        assert ProjectModel(viewport={}).viewport == {}
        assert ProjectModel(viewport={"x": None, "y": None, "scale": None}).viewport["x"] is None
        assert ProjectModel(viewport={"x": "0", "y": "0", "scale": "1"}).viewport["x"] == "0"

    def test_project_size_limits(self):
        from pydantic import ValidationError

        # 合法规模放行
        small = ProjectModel(nodes=[{"id": 1, "type": "text"}] * 10)
        assert len(small.nodes) == 10
        # 超限拒绝（写入/导入入口）
        with pytest.raises(ValidationError):
            ProjectModel(nodes=[{"id": 1}] * (MAX_PROJECT_NODES + 1))

    def test_load_model_tolerates_oversized_legacy_project(self):
        """[D-14] 超限的存量项目必须还能读出来。

        ProjectModel 的 ValidationError 继承 ValueError，会落进 load_project_by_id 的
        `except (OSError, ValueError)` 兜底 —— 那条分支会隔离原文件并返回空项目。
        读盘模型不设上限，就是为了避免「打开一次画布，数据就消失」。
        """
        oversized = ProjectLoadModel(
            nodes=[{"id": 1, "type": "text"}] * (MAX_PROJECT_NODES + 1),
            viewport={"x": MAX_VIEWPORT_COORDINATE * 10, "y": 0, "scale": MAX_VIEWPORT_SCALE * 10},
        )
        assert len(oversized.nodes) == MAX_PROJECT_NODES + 1
        assert oversized.viewport["x"] == MAX_VIEWPORT_COORDINATE * 10
        # 结构校验仍然保留：data 是 [] 的节点依旧要被拒
        from pydantic import ValidationError

        with pytest.raises(ValidationError):
            ProjectLoadModel(nodes=[{"id": 1, "data": []}])

    def test_viewport_error_message_is_not_scientific_notation(self):
        from pydantic import ValidationError

        with pytest.raises(ValidationError) as info:
            ProjectModel(viewport={"x": MAX_VIEWPORT_COORDINATE + 1, "y": 0, "scale": 1})
        assert "1e+09" not in str(info.value)

    def test_huge_integer_coordinate_is_rejected_not_crashing(self):
        """超大整数字面量不能绕过校验：`math.isfinite` 转 float 会抛 OverflowError，
        它不是 ValueError 的子类，会直接冒泡成 500。"""
        from pydantic import ValidationError

        with pytest.raises(ValidationError):
            ProjectModel(viewport={"x": 10 ** 400, "y": 0, "scale": 1})

    def test_translate_optimize_text_has_length_limit(self):
        from pydantic import ValidationError

        assert TranslateOptimizeRequest(action="translate", text="短文本").text == "短文本"
        with pytest.raises(ValidationError):
            TranslateOptimizeRequest(action="translate", text="x" * (MAX_PROMPT_LENGTH + 1))


# ---------------------------------------------------------------------------
# F-08：SSE 订阅数上限
#
# 风险点在两侧：上限形同虚设（仍能撑爆）与上限过低误伤正常多标签页。
# 所以既验证「超限 429」，也验证「正常量级放行」。
# ---------------------------------------------------------------------------
class TestSseSubscriberLimits:
    @staticmethod
    def _queue(client_id=""):
        queue = asyncio.Queue(maxsize=1)
        queue.client_id = client_id
        return queue

    def test_global_limit_returns_429(self):
        from fastapi import HTTPException

        subscribers = {self._queue(f"c{index}") for index in range(constants.SSE_MAX_SUBSCRIBERS)}
        with pytest.raises(HTTPException) as excinfo:
            backend.sse._enforce_sse_limit(subscribers, "newcomer")
        assert excinfo.value.status_code == 429

    def test_per_client_limit_returns_429(self):
        from fastapi import HTTPException

        # 同一页面开满上限；全局还远未满，此时应命中「单 clientId」限制
        subscribers = {self._queue("same") for _ in range(constants.SSE_MAX_SUBSCRIBERS_PER_CLIENT)}
        with pytest.raises(HTTPException) as excinfo:
            backend.sse._enforce_sse_limit(subscribers, "same")
        assert excinfo.value.status_code == 429

    def test_other_clients_unaffected_by_per_client_limit(self):
        # 别人占满了自己的额度，不影响新页面接入
        subscribers = {self._queue("busy") for _ in range(constants.SSE_MAX_SUBSCRIBERS_PER_CLIENT)}
        backend.sse._enforce_sse_limit(subscribers, "fresh")  # 不应抛

    def test_below_limits_passes(self):
        backend.sse._enforce_sse_limit(set(), "abc")
        subscribers = {self._queue(f"c{i}") for i in range(3)}
        backend.sse._enforce_sse_limit(subscribers, "abc")

    def test_anonymous_client_only_bound_by_global_limit(self):
        # 未带 clientId 的订阅无法归属页面，只受全局上限约束
        backend.sse._enforce_sse_limit(set(), "")
        from fastapi import HTTPException

        subscribers = {self._queue("") for _ in range(constants.SSE_MAX_SUBSCRIBERS)}
        with pytest.raises(HTTPException):
            backend.sse._enforce_sse_limit(subscribers, "")


class _FakeSseSubscriber:
    """占位订阅者：`_enforce_sse_limit` 只读集合长度与 `.client_id`，无需真实队列。"""

    def __init__(self, client_id: str = "") -> None:
        self.client_id = client_id


def _disconnected_request(path: str):
    """构造一个「客户端已断开」的 Request。

    starlette 1.6.0 的 TestClient / httpx ASGITransport 会缓冲整个响应体才返回，
    对**永不结束**的 SSE 流会一直挂住（实测 `client.stream(...)` 卡在建立响应阶段）。
    所以「未超限应放行」这条正向断言改为直接调用真实路由处理器：用 `http.disconnect`
    让生成器只发首帧就退出，既能拿到非 429 的 StreamingResponse，又不会挂住。
    """
    from starlette.requests import Request

    async def receive():
        return {"type": "http.disconnect"}

    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
            "headers": [],
            "client": ("127.0.0.1", 12345),
            "server": ("127.0.0.1", 80),
        },
        receive,
    )


class TestSseLimitEndpoint:
    """端点级保护网：限流必须真的接在 stream 路由上。

    上面的 TestSseSubscriberLimits 全部直接调用 `backend._enforce_sse_limit`，绕过了 HTTP ——
    把路由里的那行调用删掉，它们依然全绿。这里从端点进入，覆盖「调用确实存在」。
    阈值一律从 backend 读常量，不写死数字（常量可能被调整）。
    """

    STREAM_PATH = "/api/settings/general/stream"

    @pytest.fixture(autouse=True)
    def _isolated_subscribers(self):
        # 端点会往模块级订阅集合里塞真实队列；用占位对象替换，结束后恢复原集合。
        saved = set(backend.runtime.general_settings_subscribers)
        backend.runtime.general_settings_subscribers.clear()
        try:
            yield
        finally:
            backend.runtime.general_settings_subscribers.clear()
            backend.runtime.general_settings_subscribers.update(saved)

    @staticmethod
    def _occupy(count: int, client_id: str = "") -> None:
        backend.runtime.general_settings_subscribers.update(
            _FakeSseSubscriber(client_id) for _ in range(count)
        )

    @staticmethod
    def _client() -> TestClient:
        return TestClient(backend.app, base_url="http://127.0.0.1")

    def test_global_limit_returns_429(self):
        self._occupy(constants.SSE_MAX_SUBSCRIBERS, "other")
        with self._client() as client:
            response = client.get(self.STREAM_PATH, params={"clientId": "newcomer"})
        assert response.status_code == 429

    def test_per_client_limit_returns_429(self):
        # 全局远未满，只有同一 clientId 开满 —— 必须命中单客户端限制
        self._occupy(constants.SSE_MAX_SUBSCRIBERS_PER_CLIENT, "same")
        with self._client() as client:
            response = client.get(self.STREAM_PATH, params={"clientId": "same"})
        assert response.status_code == 429

    def test_below_limit_streams_instead_of_429(self):
        # 正向断言：未超限时必须放行并真的产出首帧 —— 防止将来把限流写成「恒真」也能全绿
        from fastapi.responses import StreamingResponse

        # build_router 返回注入当前应用领域对象的闭包，不再有 main 路由导出。
        from routes.settings import build_router

        router = build_router(backend.config, backend.runtime, backend.settings, backend.sse)
        endpoints = [route.endpoint for route in router.routes if route.path == self.STREAM_PATH]
        assert len(endpoints) == 1
        response = _run(
            endpoints[0](_disconnected_request(self.STREAM_PATH), clientId="ok")
        )
        assert isinstance(response, StreamingResponse)

        frames = []

        async def _collect():
            async for chunk in response.body_iterator:
                frames.append(chunk)

        _run(_collect())
        assert frames, "未超限时应产出至少一帧 SSE 数据"
        assert str(frames[0]).startswith("data:")


class TestProjectStreamSseLimit:
    """另一条 stream 路由也必须接上限流 —— 两条路由不能只保护一条。

    `_enforce_sse_limit` 在 `general_settings_stream` 与 `project_stream` 里各调用一次，
    上面的用例只走了前者；把后者那行删掉，现有用例依然全绿。
    """

    STREAM_PATH = "/api/project/stream"

    @pytest.fixture(autouse=True)
    def _isolated_subscribers(self):
        saved = set(backend.runtime.project_subscribers)
        backend.runtime.project_subscribers.clear()
        try:
            yield
        finally:
            backend.runtime.project_subscribers.clear()
            backend.runtime.project_subscribers.update(saved)

    def test_global_limit_returns_429(self):
        backend.runtime.project_subscribers.update(
            _FakeSseSubscriber(f"other-{index}") for index in range(constants.SSE_MAX_SUBSCRIBERS)
        )
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            response = client.get(self.STREAM_PATH, params={"clientId": "newcomer"})
        assert response.status_code == 429


if __name__ == "__main__":
    # 必须留在文件末尾：放在两个测试类之间时，后面的类还没绑定到模块上就被收集，
    # 直接以脚本运行时会漏跑；且不 sys.exit 的话失败也会以 0 退出。
    raise SystemExit(pytest.main([__file__]))
