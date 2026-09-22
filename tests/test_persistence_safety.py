import asyncio
import contextlib
import importlib.util
import json
import shutil
import tempfile
import threading
import time
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
spec = importlib.util.spec_from_file_location("zhenhui_canvas_persistence_backend", BACKEND)
main = importlib.util.module_from_spec(spec)
spec.loader.exec_module(main)
from fastapi import HTTPException
from models import ProjectModel
from utils import AppConfig
import services.common as common
import services.jobs as services_jobs
import services.storage as services_storage

backend = main.application


class FakeZipInfo:
    def __init__(self, file_size, compress_size):
        self.file_size = file_size
        self.compress_size = compress_size

    def is_dir(self):
        return False


class FakeZip:
    def __init__(self, infos):
        self._infos = infos

    def infolist(self):
        return self._infos


@contextlib.contextmanager
def isolated_job_store(project_root: Path):
    """把 PROJECTS_DIR 与 job 相关全局状态切到临时目录，退出时整体还原。

    并发/线程类断言的前提是「没有别的测试留下脏全局」，所以还原必须完整；
    ``_write_jobs_file`` 也会被这些测试替换成桩，一并还原。
    """
    saved_projects = backend.config.projects_dir
    saved_jobs = dict(backend.runtime.generation_jobs)
    saved_reverse = {key: set(value) for key, value in backend.runtime.generation_job_projects.items()}
    saved_index = dict(backend.runtime.generation_job_index)
    saved_chat_jobs = dict(backend.runtime.agent_chat_jobs)
    saved_chat_reverse = {key: set(value) for key, value in backend.runtime.agent_chat_job_projects.items()}
    saved_chat_index = dict(backend.runtime.agent_chat_job_index)
    saved_write = backend.persistence._write_jobs_file
    backend.config.projects_dir = project_root
    for store in (
        backend.runtime.generation_jobs, backend.runtime.generation_job_projects, backend.runtime.generation_job_index,
        backend.runtime.agent_chat_jobs, backend.runtime.agent_chat_job_projects, backend.runtime.agent_chat_job_index,
    ):
        store.clear()
    try:
        yield
    finally:
        backend.config.projects_dir = saved_projects
        for store, snapshot in (
            (backend.runtime.generation_jobs, saved_jobs),
            (backend.runtime.generation_job_projects, saved_reverse),
            (backend.runtime.generation_job_index, saved_index),
            (backend.runtime.agent_chat_jobs, saved_chat_jobs),
            (backend.runtime.agent_chat_job_projects, saved_chat_reverse),
            (backend.runtime.agent_chat_job_index, saved_chat_index),
        ):
            store.clear()
            store.update(snapshot)
        backend.persistence._write_jobs_file = saved_write
        backend.runtime.job_store_locks.clear()


class PersistenceSafetyTest(unittest.TestCase):
    def test_zip_budget_rejects_oversized_member(self):
        archive = FakeZip([FakeZipInfo(services_storage.MAX_IMPORT_BYTES + 1, 10)])
        with self.assertRaises(HTTPException) as ctx:
            backend.storage._check_import_zip_budget(archive)
        self.assertEqual(ctx.exception.status_code, 400)

    def test_zip_budget_rejects_high_ratio(self):
        archive = FakeZip([FakeZipInfo(10_000, 1)])
        with self.assertRaises(HTTPException) as ctx:
            backend.storage._check_import_zip_budget(archive)
        self.assertEqual(ctx.exception.status_code, 400)

    def test_replace_directory_swaps_content(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            live = root / "live"
            staged = root / "staged"
            live.mkdir()
            staged.mkdir()
            (live / "a.txt").write_text("old", encoding="utf-8")
            (staged / "a.txt").write_text("new", encoding="utf-8")
            backend.storage._replace_directory(live, staged)
            self.assertEqual((live / "a.txt").read_text(encoding="utf-8"), "new")
            self.assertFalse(staged.exists())

    def test_persist_generation_job_drops_expired(self):
        # [R-16] 写盘与持久化已改为 async（序列化/写盘移出事件循环），测试需驱动协程
        async def scenario():
            project_id = "a" * 32
            await backend.jobs.generation_store.write(project_id, {
                "old": {"status": "success", "completedAt": 1},
                "keep": {"status": "generating"},
                # 磁盘-only：不在内存 generation_jobs 里。写盘前必须先读盘合并，
                # 否则「本项目内存并集」会把它整份覆盖掉（首次 persist 写出空 store 同源）。
                "diskOnly": {"status": "success", "completedAt": time.time()},
            })
            backend.runtime.generation_jobs["new"] = {
                "projectId": project_id,
                "status": "success",
                "completedAt": time.time(),
            }
            await backend.jobs.persist_generation_job("new")
            return backend.jobs.generation_store.read(project_id)

        with tempfile.TemporaryDirectory() as directory:
            with isolated_job_store(Path(directory) / "projects"):
                store = asyncio.run(scenario())
                self.assertNotIn("old", store)
                self.assertIn("keep", store)
                self.assertIn("diskOnly", store)
                self.assertIn("new", store)

    def test_concurrent_agent_chat_persist_does_not_lose_updates(self):
        """[P0-1 回归] 同项目并发持久化必须整段串行「读盘-合并-写盘」。

        agent-chat 侧是「把**单个** job 合并进 store」，所以两个并发 persist 若不持锁，
        会各自基于陈旧快照写回，后写者把先写者整个覆盖 —— 内存两份、磁盘只剩一份，
        反向索引同时丢掉一个 job。写盘前注入 50ms 延时放大竞态窗口：锁一旦被摘掉，
        本测试必然失败（要么断言失败，要么并发 os.replace 直接抛 PermissionError）。

        注意 generation 侧没有同类问题：它写的是「本项目内存 job 的并集」，
        并发也写不出更小的集合，故其锁属纵深防御（由 read-merge 契约测试覆盖）。
        """
        project_id = "b" * 32
        real_write = backend.persistence._write_jobs_file

        def slow_write(path, jobs):
            time.sleep(0.05)
            real_write(path, jobs)

        async def scenario():
            for job_id in ("jobA", "jobB"):
                backend.runtime.agent_chat_jobs[job_id] = {"projectId": project_id, "status": "generating"}
            backend.persistence._write_jobs_file = slow_write
            await asyncio.gather(
                backend.jobs.persist_agent_chat_job("jobA"),
                backend.jobs.persist_agent_chat_job("jobB"),
            )

        with tempfile.TemporaryDirectory() as directory:
            with isolated_job_store(Path(directory) / "projects"):
                asyncio.run(scenario())
                store = backend.jobs.agent_chat_store.read(project_id)
                self.assertIn("jobA", store)
                self.assertIn("jobB", store)
                # 索引必须与磁盘一致：不能漏掉被覆盖的那个 job
                # （agent_chat_job_projects 是 job->project，AGENT_CHAT_JOB_INDEX 是其反向）
                self.assertEqual(backend.runtime.agent_chat_job_index[project_id], {"jobA", "jobB"})
                self.assertEqual(backend.runtime.agent_chat_job_projects["jobA"], project_id)
                self.assertEqual(backend.runtime.agent_chat_job_projects["jobB"], project_id)

    def test_persist_serializes_off_the_event_loop_thread(self):
        """[R-16 回归] json.dumps + 写盘必须在线程池里执行，不得占用事件循环线程。"""
        project_id = "c" * 32
        real_write = backend.persistence._write_jobs_file
        worker_threads = []

        def recording_write(path, jobs):
            worker_threads.append(threading.current_thread())
            real_write(path, jobs)

        async def scenario():
            backend.runtime.generation_jobs["job"] = {"projectId": project_id, "status": "generating"}
            backend.persistence._write_jobs_file = recording_write
            await backend.jobs.persist_generation_job("job")

        with tempfile.TemporaryDirectory() as directory:
            with isolated_job_store(Path(directory) / "projects"):
                asyncio.run(scenario())

        self.assertTrue(worker_threads, "写盘桩必须被调用到")
        self.assertNotIn(threading.main_thread(), worker_threads, "序列化与写盘不得在事件循环线程上同步执行")

    def test_write_jobs_file_is_compact_and_idempotent(self):
        """运行态 job 文件：不写缩进（省体积与序列化时间）、重复写同内容结果一致、不留 tmp。"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "agent-tasks.json"
            payload = {"job": {"status": "generating", "images": [{"url": "a"}, {"url": "b"}]}}
            backend.persistence._write_jobs_file(path, payload)
            first = path.read_text(encoding="utf-8")
            backend.persistence._write_jobs_file(path, payload)
            self.assertEqual(path.read_text(encoding="utf-8"), first)
            self.assertNotIn("\n", first, "运行态文件不应写缩进")
            self.assertEqual(json.loads(first), payload)
            self.assertEqual(sorted(item.name for item in Path(directory).iterdir()), ["agent-tasks.json"])

    def test_paths_overlap_detects_nested_and_parent(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            child = root / "child"
            other = root / "other"
            child.mkdir()
            other.mkdir()
            self.assertTrue(common._paths_overlap(root, child))
            self.assertTrue(common._paths_overlap(child, root))
            self.assertFalse(common._paths_overlap(child, other))
    def test_fetch_models_has_no_get_route(self):
        methods = set()
        def walk(routes):
            for route in routes:
                if getattr(route, "path", "") == "/api/settings/platforms/{platform_id}/fetch-models":
                    methods.update(route.methods or [])
                for attr in ("original_router", "router"):
                    inner = getattr(route, attr, None)
                    if inner is not None and inner is not route:
                        walk(getattr(inner, "routes", []) or [])
                nested = getattr(route, "routes", None)
                if isinstance(nested, list):
                    walk(nested)

        walk(backend.app.routes)
        self.assertIn("POST", methods)
        self.assertNotIn("GET", methods)

    def test_ensure_job_slot_returns_429_when_full(self):
        old = services_jobs.MAX_RUNNING_JOBS
        services_jobs.MAX_RUNNING_JOBS = 0
        try:
            with self.assertRaises(HTTPException) as ctx:
                backend.jobs.ensure_job_slot()
            self.assertEqual(ctx.exception.status_code, 429)
        finally:
            services_jobs.MAX_RUNNING_JOBS = old

    def test_configured_data_dir_missing_falls_back_to_default(self):
        """[P0-7] 配置的数据目录不可达时回退默认目录并给出降级原因。

        旧行为是在 import 期抛 RuntimeError，应用直接起不来且无 UI 可恢复
        （数据目录设在移动硬盘 / OneDrive 未挂载时必然踩到），故此处断言新契约。
        """
        with tempfile.TemporaryDirectory() as directory:
            location = Path(directory) / "data-location.json"
            missing = Path(directory) / "missing-data"
            default = Path(directory) / "default"
            location.write_text(json.dumps({"dataDir": str(missing)}), encoding="utf-8")
            data_dir, reason = AppConfig._load_configured_data_dir(location, default)
            self.assertEqual(data_dir, default)
            self.assertTrue(reason)

    def test_corrupt_data_location_falls_back_to_default(self):
        """[P0-7] 配置文件损坏同样回退默认目录，而不是让应用启动崩溃。"""
        with tempfile.TemporaryDirectory() as directory:
            location = Path(directory) / "data-location.json"
            default = Path(directory) / "default"
            location.write_text("{not-json", encoding="utf-8")
            data_dir, reason = AppConfig._load_configured_data_dir(location, default)
            self.assertEqual(data_dir, default)
            self.assertTrue(reason)

    def test_initialize_storage_survives_when_both_dirs_unwritable(self):
        """[P0-7] 最后一层兜底：配置目录与数据目录**同时不可写**时，启动仍不得抛异常。

        做法：用「同名文件占住目录位置」，mkdir 必然抛 OSError（FileExistsError 是其子类）。
        期望：initialize_storage() 不抛；degraded=True 且 reason 非空；data_dir 落到一个
        可用的临时目录（应用能起来、UI 才有机会提示用户重选目录）。
        """
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            blocked_appdata = root / "appdata" / "ZhenHui Canvas"
            blocked_appdata.parent.mkdir(parents=True)
            blocked_appdata.write_text("占位文件，不是目录", encoding="utf-8")
            blocked_data = root / "blocked-data"
            blocked_data.write_text("占位文件，不是目录", encoding="utf-8")

            config = AppConfig.load()  # conftest 已隔离到临时目录
            config.app_config_dir = blocked_appdata
            config._apply_data_dir(blocked_data)

            config.initialize_storage()  # 关键断言：这里不能抛

            self.assertTrue(config.degraded)
            self.assertTrue(config.degraded_reason)
            self.assertNotEqual(config.data_dir, blocked_data)
            self.assertTrue(config.data_dir.is_dir(), "必须落在一个可用的目录上")
            # 降级目录必须真的可用：写入索引并读回
            config.project_index_file.write_text('{"projects": []}', encoding="utf-8")
            self.assertEqual(json.loads(config.project_index_file.read_text(encoding="utf-8")), {"projects": []})


class ProjectSchemaToleranceTest(unittest.TestCase):
    """[F-02 回归] P0-3 的内层校验不能把「无害的存量形态」判成项目损坏。

    实测过的旧行为：`{"data": null}` 的节点 → GET 返回 200 但 nodes=[]，且原文件被改名成
    `project.json.corrupt-*`（用户视角 = 项目突然变空）。data 为 null 不含任何 XSS 向量。
    """

    def test_node_with_null_data_passes_inner_validation(self):
        project = ProjectModel(
            version=1,
            nodes=[{"id": 1, "type": "prompt", "data": None}],
            connections=[],
        )
        # 校验器只校验不回写：原始 dict（含 data=None）原样保留
        self.assertIsNone(project.nodes[0]["data"])

    def test_non_dict_data_is_still_rejected(self):
        """非 dict 的 data（[] / "x"）结构本身就是坏的，仍然拒绝。"""
        for bad in ([], "x", 3):
            with self.assertRaises(ValueError):
                ProjectModel(nodes=[{"id": 1, "type": "prompt", "data": bad}])

    def test_prompt_height_injection_is_still_rejected(self):
        """[P0-3] 放宽 data 不能给注入开口子：非数字字符串的 promptHeight 必须继续被拦。"""
        with self.assertRaises(ValueError):
            ProjectModel(
                nodes=[{"id": 1, "type": "prompt", "data": {"promptHeight": '116px" onmouseover="x'}}]
            )

    def test_numeric_string_prompt_height_is_tolerated(self):
        """前端历史形态 `"120"`（数字字符串）走 pydantic 宽松转换，不应 422。"""
        project = ProjectModel(
            nodes=[{"id": 1, "type": "prompt", "data": {"promptHeight": "120"}}]
        )
        # 同样不回写：磁盘上的原始字符串保持原样
        self.assertEqual(project.nodes[0]["data"]["promptHeight"], "120")

    def test_get_project_with_null_data_is_not_quarantined(self):
        """端到端：`data: null` 的项目 GET 要返回原节点，且**不能**生成 .corrupt-* 隔离文件。"""
        project_id = "d" * 32
        index_file = backend.config.project_index_file
        original_index = index_file.read_text(encoding="utf-8") if index_file.exists() else None
        project_dir = backend.config.projects_dir / project_id
        project_dir.mkdir(parents=True, exist_ok=True)
        (project_dir / "project.json").write_text(json.dumps({
            "version": 1,
            "revision": 0,
            "nodes": [{"id": 1, "type": "prompt", "data": None}],
            "connections": [],
        }, ensure_ascii=False), encoding="utf-8")
        index = backend.index._read_index()
        index.setdefault("projects", []).append({
            "id": project_id,
            "workspaceId": index.get("defaultWorkspaceId", ""),
            "name": "F-02 回归",
            "createdAt": "2026-01-01T00:00:00",
            "updatedAt": "2026-01-01T00:00:00",
            "lastOpenedAt": "2026-01-01T00:00:00",
        })
        backend.index._write_index(index)
        try:
            with TestClient(backend.app, base_url="http://127.0.0.1") as client:
                response = client.get(f"/api/projects/{project_id}")
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(len(response.json()["nodes"]), 1)
            self.assertEqual(list(project_dir.glob("*.corrupt-*")), [], "不得把 data=null 判成损坏并隔离")
        finally:
            shutil.rmtree(project_dir, ignore_errors=True)
            if original_index is None:
                index_file.unlink(missing_ok=True)
            else:
                index_file.write_text(original_index, encoding="utf-8")


if __name__ == "__main__":
    unittest.main()
