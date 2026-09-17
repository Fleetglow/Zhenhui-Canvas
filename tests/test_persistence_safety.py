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

    def test_configured_data_dir_missing_raises(self):
        with tempfile.TemporaryDirectory() as directory:
            location = Path(directory) / "data-location.json"
            missing = Path(directory) / "missing-data"
            location.write_text(json.dumps({"dataDir": str(missing)}), encoding="utf-8")
            with self.assertRaises(RuntimeError):
                backend.AppConfig._load_configured_data_dir(location, Path(directory) / "default")


if __name__ == "__main__":
    unittest.main()
