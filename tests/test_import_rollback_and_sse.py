"""第一批止血修复的回归测试（R-02 导入回滚 / R-03 SSE 背压）。

R-02：导入中途抛非 OSError/ValueError 异常时必须回滚；且**回滚失败时不能对用户
      声称「已回滚」**——所以断言的重点是「磁盘状态是否真的被还原」与「文案是否与事实一致」。

R-03：`push_latest` 是同步函数、内部无 await，队列只在同一事件循环里读写，
      因此「取走一个旧值后 put 仍失败」是不可能的交错。本文件**不构造这种假竞态**
      （第一版曾用重写 get_nowait 的方式注入，给了错误的信心），只断言真实语义：
      最新态必达、丢弃可计数、队列不阻塞。
"""

import asyncio
import importlib.util
import io
import json
import shutil
import unittest
import zipfile
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
spec = importlib.util.spec_from_file_location("zhenhui_canvas_rollback_backend", BACKEND)
main = importlib.util.module_from_spec(spec)
spec.loader.exec_module(main)


backend = main.application


def _drain(queue):
    items = []
    while not queue.empty():
        items.append(queue.get_nowait())
    return items


class PushLatestTest(unittest.TestCase):
    def setUp(self):
        backend.runtime.sse_dropped_snapshots = 0

    def test_keeps_newest_when_queue_full(self):
        queue = asyncio.Queue(maxsize=4)
        for index in range(4):
            queue.put_nowait(f"old-{index}")
        backend.sse.push_latest(queue, "newest")
        items = _drain(queue)
        self.assertLessEqual(len(items), 4, "不得突破队列上限")
        self.assertEqual(items[-1], "newest", "最新快照必须进队列")

    def test_full_queue_drops_oldest_and_counts_it(self):
        """丢弃中间态是设计内语义，但必须被计数（可观测），否则客户端停在旧状态无从排查。"""
        queue = asyncio.Queue(maxsize=2)
        queue.put_nowait("a")
        queue.put_nowait("b")
        backend.sse.push_latest(queue, "newest")
        self.assertEqual(backend.runtime.sse_dropped_snapshots, 1)
        self.assertEqual(_drain(queue), ["b", "newest"])

    def test_not_full_does_not_count_drop(self):
        queue = asyncio.Queue(maxsize=4)
        backend.sse.push_latest(queue, "only")
        self.assertEqual(backend.runtime.sse_dropped_snapshots, 0)
        self.assertEqual(_drain(queue), ["only"])

    def test_does_not_block_producer(self):
        """put_nowait 语义必须保留：生产端不得被慢消费者阻塞。"""
        queue = asyncio.Queue(maxsize=1)
        queue.put_nowait("old")
        backend.sse.push_latest(queue, "newest")
        self.assertEqual(_drain(queue), ["newest"])


class SseStatsTest(unittest.TestCase):
    def test_health_exposes_sse_metrics(self):
        backend.runtime.sse_dropped_snapshots = 0
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            response = client.get("/api/health")
        self.assertIn(response.status_code, (200, 503), response.text)
        stats = response.json().get("sse")
        self.assertIsInstance(stats, dict)
        self.assertIn("droppedSnapshots", stats)
        self.assertIn("projectSubscribers", stats)
        self.assertIn("generalSettingsSubscribers", stats)


class RollbackHelperTest(unittest.TestCase):
    def test_no_backup_is_success_noop(self):
        """还没建备份 = 还没动过数据，视为成功（无需回滚）。"""
        self.assertTrue(backend.storage._rollback_import(None, True, True))

    def test_nothing_applied_skips_restore(self):
        """intent 标记都为 False 时不应重放整段恢复（避免早期失败的 IO 放大）。"""
        calls = []
        original = backend.storage._restore_backup
        backend.storage._restore_backup = lambda *args: calls.append(args)
        try:
            self.assertTrue(backend.storage._rollback_import(Path("backup.zip"), False, False))
        finally:
            backend.storage._restore_backup = original
        self.assertEqual(calls, [])

    def test_returns_false_when_restore_raises(self):
        """回滚失败必须如实返回 False，调用方据此决定对用户说什么。"""
        original = backend.storage._restore_backup

        def explode(*args):
            raise ValueError("模拟回滚失败")

        backend.storage._restore_backup = explode
        try:
            self.assertFalse(backend.storage._rollback_import(Path("backup.zip"), True, True))
        finally:
            backend.storage._restore_backup = original

    def test_restore_backup_rejects_incomplete_backup(self):
        """备份缺项目成员时必须拒绝回滚，而不是把线上目录换成空目录。"""
        with io.BytesIO() as buffer:
            with zipfile.ZipFile(buffer, "w") as archive:
                archive.writestr("zhenhui-canvas-backup/manifest.json", json.dumps({"version": 2}))
            buffer.seek(0)
            import tempfile

            with tempfile.TemporaryDirectory() as directory:
                backup = Path(directory) / "backup.zip"
                backup.write_bytes(buffer.getvalue())
                with self.assertRaises(ValueError):
                    backend.storage._restore_backup(backup, False, True)


class ImportRollbackIntegrationTest(unittest.TestCase):
    """端到端：导入中途抛未预期异常时，必须回滚到导入前状态。"""

    PROJECT_ID = "e" * 32
    IMPORTED_ID = "a" * 32

    def _build_package(self) -> bytes:
        root = "zhenhui-canvas-backup/"
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr(f"{root}manifest.json", json.dumps({"version": 2}))
            archive.writestr(f"{root}projects.json", json.dumps({
                "projects": [{"id": self.IMPORTED_ID, "name": "导入项目"}],
                "activeProjectId": self.IMPORTED_ID,
            }))
            archive.writestr(f"{root}templates/prompt-templates.json", json.dumps({}))
            archive.writestr(f"{root}projects/{self.IMPORTED_ID}/project.json", json.dumps({
                "version": 1,
                "revision": 0,
                "nodes": [],
                "connections": [],
            }))
        return buffer.getvalue()

    def _seed_existing_project(self):
        index_file = backend.config.project_index_file
        original_index = index_file.read_text(encoding="utf-8") if index_file.exists() else None
        project_dir = backend.config.projects_dir / self.PROJECT_ID
        project_dir.mkdir(parents=True, exist_ok=True)
        (project_dir / "project.json").write_text(json.dumps({
            "version": 1,
            "revision": 7,
            "nodes": [{"id": 1, "type": "prompt", "data": {"text": "哨兵节点"}}],
            "connections": [],
        }, ensure_ascii=False), encoding="utf-8")
        index = backend.index._read_index()
        index.setdefault("projects", []).append({
            "id": self.PROJECT_ID,
            "workspaceId": index.get("defaultWorkspaceId", ""),
            "name": "哨兵项目",
            "createdAt": "2026-01-01T00:00:00",
            "updatedAt": "2026-01-01T00:00:00",
            "lastOpenedAt": "2026-01-01T00:00:00",
        })
        backend.index._write_index(index)
        return original_index, index_file, project_dir

    def _post_import(self, package: bytes):
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            return client.post(
                "/api/storage/import?includeConfig=false&includeProject=true",
                content=package,
                headers={"Content-Type": "application/zip"},
            )

    def test_unexpected_exception_restores_disk_state(self):
        """断言的是**磁盘状态被还原**，而不是「某个内部函数被怎么调用」。"""
        original_index, index_file, project_dir = self._seed_existing_project()
        original_swap = backend.storage._swap_imported_project_dirs

        calls = {"count": 0}

        def exploding_swap(staging):
            # 只让「导入那一次」在换完目录后抛错，制造「已部分写入」的状态；
            # 回滚时走正常路径（生产代码不会在成功后又抛错）。
            calls["count"] += 1
            original_swap(staging)
            if calls["count"] == 1:
                raise KeyError("模拟未预期异常：旧实现的 except 元组不会捕获它")

        backend.storage._swap_imported_project_dirs = exploding_swap
        try:
            response = self._post_import(self._build_package())
            self.assertEqual(response.status_code, 500, response.text)
            self.assertIn("已回滚", response.json()["detail"])

            restored = project_dir / "project.json"
            self.assertTrue(restored.is_file(), "导入失败后原项目必须被回滚还原")
            payload = json.loads(restored.read_text(encoding="utf-8"))
            self.assertEqual(payload.get("revision"), 7, "回滚必须还原到导入前的内容，而不是空目录")
            self.assertEqual(payload["nodes"][0]["data"]["text"], "哨兵节点")
        finally:
            backend.storage._swap_imported_project_dirs = original_swap
            shutil.rmtree(project_dir, ignore_errors=True)
            if original_index is None:
                index_file.unlink(missing_ok=True)
            else:
                index_file.write_text(original_index, encoding="utf-8")

    def test_rollback_failure_is_reported_honestly(self):
        """回滚失败时绝不能回答「已回滚」——那是向用户承诺一件没发生的事。"""
        original_index, index_file, project_dir = self._seed_existing_project()
        original_swap = backend.storage._swap_imported_project_dirs
        original_restore = backend.storage._restore_backup

        def exploding_swap(staging):
            raise KeyError("模拟未预期异常")

        def failing_restore(*args):
            raise OSError("模拟回滚失败")

        backend.storage._swap_imported_project_dirs = exploding_swap
        backend.storage._restore_backup = failing_restore
        try:
            response = self._post_import(self._build_package())
            self.assertEqual(response.status_code, 500, response.text)
            detail = response.json()["detail"]
            self.assertNotIn("已回滚到导入前的状态", detail)
            self.assertIn("自动回滚未成功", detail)
        finally:
            backend.storage._swap_imported_project_dirs = original_swap
            backend.storage._restore_backup = original_restore
            shutil.rmtree(project_dir, ignore_errors=True)
            if original_index is None:
                index_file.unlink(missing_ok=True)
            else:
                index_file.write_text(original_index, encoding="utf-8")

    def test_httpexception_path_reports_rollback_failure(self):
        """HTTPException 出口（校验失败最常走）也必须如实说出回滚失败。

        第一版只在兜底 Exception 一条出口上报，其余出口把 _rollback_import 的返回值
        直接丢掉 —— 用户只看到「数据包无效」，不知道线上数据可能已被部分替换。
        """
        original_index, index_file, project_dir = self._seed_existing_project()
        original_swap = backend.storage._swap_imported_project_dirs
        original_restore = backend.storage._restore_backup

        def rejecting_swap(staging):
            raise HTTPException(status_code=400, detail="模拟落盘后被拒绝")

        def failing_restore(*args):
            raise OSError("模拟回滚失败")

        backend.storage._swap_imported_project_dirs = rejecting_swap
        backend.storage._restore_backup = failing_restore
        try:
            response = self._post_import(self._build_package())
            self.assertEqual(response.status_code, 400, response.text)
            detail = response.json()["detail"]
            self.assertIn("模拟落盘后被拒绝", detail)
            self.assertIn("自动回滚未成功", detail)
        finally:
            backend.storage._swap_imported_project_dirs = original_swap
            backend.storage._restore_backup = original_restore
            shutil.rmtree(project_dir, ignore_errors=True)
            if original_index is None:
                index_file.unlink(missing_ok=True)
            else:
                index_file.write_text(original_index, encoding="utf-8")

    def test_httpexception_path_with_successful_rollback_stays_clean(self):
        """反向对照：回滚成功时不得多挂告警，否则「数据可能不完整」本身成了误导。

        同时证明 _restore_backup 新增的备份成员校验不会误拒一份合法备份。
        """
        original_index, index_file, project_dir = self._seed_existing_project()
        original_swap = backend.storage._swap_imported_project_dirs
        calls = {"count": 0}

        def rejecting_swap(staging):
            # 只拒绝导入那一次；回滚走的是同一个函数，必须放行，
            # 否则是替身自己把回滚弄失败，测不到「回滚成功时不多挂告警」。
            calls["count"] += 1
            if calls["count"] == 1:
                raise HTTPException(status_code=400, detail="模拟落盘后被拒绝")
            original_swap(staging)

        backend.storage._swap_imported_project_dirs = rejecting_swap
        try:
            response = self._post_import(self._build_package())
            self.assertEqual(response.status_code, 400, response.text)
            detail = response.json()["detail"]
            self.assertEqual(detail, "模拟落盘后被拒绝")
            self.assertNotIn("回滚", detail)
            restored = project_dir / "project.json"
            self.assertTrue(restored.is_file(), "回滚必须真的把原项目还原回来")
            self.assertEqual(json.loads(restored.read_text(encoding="utf-8")).get("revision"), 7)
        finally:
            backend.storage._swap_imported_project_dirs = original_swap
            shutil.rmtree(project_dir, ignore_errors=True)
            if original_index is None:
                index_file.unlink(missing_ok=True)
            else:
                index_file.write_text(original_index, encoding="utf-8")

    def test_early_rejection_does_not_replay_restore(self):
        """在动到线上数据之前就失败的请求，不应触发整段恢复（intent 标记全为 False）。"""
        original_restore = backend.storage._restore_backup
        calls = []
        backend.storage._restore_backup = lambda *args: calls.append(args)
        try:
            response = self._post_import(b"not a zip at all")
            self.assertEqual(response.status_code, 400, response.text)
            self.assertEqual(calls, [], "未改动任何数据时不应重放恢复")
        finally:
            backend.storage._restore_backup = original_restore

    def test_successful_import_still_works(self):
        """正向对照：不加异常时导入必须照常成功（确认回滚改造没有误伤正常路径）。"""
        original_index, index_file, project_dir = self._seed_existing_project()
        imported_dir = backend.config.projects_dir / self.IMPORTED_ID
        try:
            response = self._post_import(self._build_package())
            self.assertEqual(response.status_code, 200, response.text)
            self.assertTrue((imported_dir / "project.json").is_file())
        finally:
            shutil.rmtree(project_dir, ignore_errors=True)
            shutil.rmtree(imported_dir, ignore_errors=True)
            if original_index is None:
                index_file.unlink(missing_ok=True)
            else:
                index_file.write_text(original_index, encoding="utf-8")


if __name__ == "__main__":
    unittest.main()
