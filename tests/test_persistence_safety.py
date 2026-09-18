import importlib.util
import json
import tempfile
import time
import unittest
from pathlib import Path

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


if __name__ == "__main__":
    unittest.main()
