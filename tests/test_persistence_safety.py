import importlib.util
import json
import shutil
import tempfile
import time
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
spec = importlib.util.spec_from_file_location("zhenhui_canvas_persistence_backend", BACKEND)
backend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend)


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


class PersistenceSafetyTest(unittest.TestCase):
    def test_zip_budget_rejects_oversized_member(self):
        archive = FakeZip([FakeZipInfo(backend.MAX_IMPORT_BYTES + 1, 10)])
        with self.assertRaises(backend.HTTPException) as ctx:
            backend._check_import_zip_budget(archive)
        self.assertEqual(ctx.exception.status_code, 400)

    def test_zip_budget_rejects_high_ratio(self):
        archive = FakeZip([FakeZipInfo(10_000, 1)])
        with self.assertRaises(backend.HTTPException) as ctx:
            backend._check_import_zip_budget(archive)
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
            backend._replace_directory(live, staged)
            self.assertEqual((live / "a.txt").read_text(encoding="utf-8"), "new")
            self.assertFalse(staged.exists())

    def test_persist_generation_job_drops_expired(self):
        with tempfile.TemporaryDirectory() as directory:
            old_projects = backend.PROJECTS_DIR
            backend.PROJECTS_DIR = Path(directory) / "projects"
            backend.generation_jobs.clear()
            try:
                project_id = "a" * 32
                backend.write_generation_job_store(project_id, {
                    "old": {"status": "success", "completedAt": 1},
                    "keep": {"status": "generating"},
                })
                backend.generation_jobs["new"] = {
                    "projectId": project_id,
                    "status": "success",
                    "completedAt": time.time(),
                }
                backend.persist_generation_job("new")
                store = backend.read_generation_job_store(project_id)
                self.assertNotIn("old", store)
                self.assertIn("keep", store)
                self.assertIn("new", store)
            finally:
                backend.PROJECTS_DIR = old_projects
                backend.generation_jobs.clear()

    def test_paths_overlap_detects_nested_and_parent(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            child = root / "child"
            other = root / "other"
            child.mkdir()
            other.mkdir()
            self.assertTrue(backend._paths_overlap(root, child))
            self.assertTrue(backend._paths_overlap(child, root))
            self.assertFalse(backend._paths_overlap(child, other))

    def test_fetch_models_has_no_get_route(self):
        methods = set()
        for route in backend.app.routes:
            if getattr(route, "path", "") == "/api/settings/platforms/{platform_id}/fetch-models":
                methods.update(route.methods or [])
        self.assertIn("POST", methods)
        self.assertNotIn("GET", methods)

    def test_ensure_job_slot_returns_429_when_full(self):
        old = backend.MAX_RUNNING_JOBS
        backend.MAX_RUNNING_JOBS = 0
        try:
            with self.assertRaises(backend.HTTPException) as ctx:
                backend.ensure_job_slot()
            self.assertEqual(ctx.exception.status_code, 429)
        finally:
            backend.MAX_RUNNING_JOBS = old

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
            data_dir, reason = backend.AppConfig._load_configured_data_dir(location, default)
            self.assertEqual(data_dir, default)
            self.assertTrue(reason)

    def test_corrupt_data_location_falls_back_to_default(self):
        """[P0-7] 配置文件损坏同样回退默认目录，而不是让应用启动崩溃。"""
        with tempfile.TemporaryDirectory() as directory:
            location = Path(directory) / "data-location.json"
            default = Path(directory) / "default"
            location.write_text("{not-json", encoding="utf-8")
            data_dir, reason = backend.AppConfig._load_configured_data_dir(location, default)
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

            config = backend.AppConfig.load()  # conftest 已隔离到临时目录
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
        project = backend.ProjectModel(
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
                backend.ProjectModel(nodes=[{"id": 1, "type": "prompt", "data": bad}])

    def test_prompt_height_injection_is_still_rejected(self):
        """[P0-3] 放宽 data 不能给注入开口子：非数字字符串的 promptHeight 必须继续被拦。"""
        with self.assertRaises(ValueError):
            backend.ProjectModel(
                nodes=[{"id": 1, "type": "prompt", "data": {"promptHeight": '116px" onmouseover="x'}}]
            )

    def test_numeric_string_prompt_height_is_tolerated(self):
        """前端历史形态 `"120"`（数字字符串）走 pydantic 宽松转换，不应 422。"""
        project = backend.ProjectModel(
            nodes=[{"id": 1, "type": "prompt", "data": {"promptHeight": "120"}}]
        )
        # 同样不回写：磁盘上的原始字符串保持原样
        self.assertEqual(project.nodes[0]["data"]["promptHeight"], "120")

    def test_get_project_with_null_data_is_not_quarantined(self):
        """端到端：`data: null` 的项目 GET 要返回原节点，且**不能**生成 .corrupt-* 隔离文件。"""
        project_id = "d" * 32
        index_file = backend.PROJECT_INDEX_FILE
        original_index = index_file.read_text(encoding="utf-8") if index_file.exists() else None
        project_dir = backend.PROJECTS_DIR / project_id
        project_dir.mkdir(parents=True, exist_ok=True)
        (project_dir / "project.json").write_text(json.dumps({
            "version": 1,
            "revision": 0,
            "nodes": [{"id": 1, "type": "prompt", "data": None}],
            "connections": [],
        }, ensure_ascii=False), encoding="utf-8")
        index = backend._read_index()
        index.setdefault("projects", []).append({
            "id": project_id,
            "workspaceId": index.get("defaultWorkspaceId", ""),
            "name": "F-02 回归",
            "createdAt": "2026-01-01T00:00:00",
            "updatedAt": "2026-01-01T00:00:00",
            "lastOpenedAt": "2026-01-01T00:00:00",
        })
        backend._write_index(index)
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
