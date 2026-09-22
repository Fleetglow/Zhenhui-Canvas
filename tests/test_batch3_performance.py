# -*- coding: utf-8 -*-
"""第三批修复（性能与资源，R-16 ~ R-28）中**后端可测部分**的回归测试。

覆盖点：
- R-16 任务存储写盘改为异步（序列化 + 写盘移出事件循环）；
- R-17 正向索引只处理本项目子集，不再遍历全局 job 索引（消除 O(N²)）；
- R-27 SSE 广播按 project_id 索引，只触达目标订阅者。

前端部分（撤销栈字节预算、保存超时与自旋上限、蒙版脏矩形、GenerationLog 卡片复用、
小地图聚合、监听解绑）由 `frontend/scripts/*.mjs` 契约脚本与 eslint 覆盖 —— main.js 是
巨石模块、难以在单元测试里导入，沿用该仓库既有的 vm 切片校验方式。

全部为进程内黑盒驱动，不触网、不污染真实数据目录（conftest 已隔离）。
"""

from __future__ import annotations

import asyncio
import importlib.util
import inspect
import tempfile
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_batch3_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)
import services.common as common

backend = main.application


def _run(coro):
    return asyncio.run(coro)


def _queue(client_id: str, project_id: str):
    queue = asyncio.Queue(maxsize=32)
    queue.client_id = client_id
    queue.project_id = project_id
    return queue


# ---------------------------------------------------------------------------
# R-16 异步写盘
# ---------------------------------------------------------------------------
class TestAsyncJobStoreWrite:
    def test_write_is_coroutine_function(self):
        # 关键：必须是 async，否则序列化/写盘仍在事件循环里同步执行
        # [R-31] 两套 store 已合并为一个参数化的 JobStore，write 由实例方法提供；
        # 原先的 write_generation_job_store / write_agent_chat_job_store 两个模块级
        # 函数随之消失，断言目标改指向两个 store 实例（意图不变）。
        assert inspect.iscoroutinefunction(backend.jobs.generation_store.write)
        assert inspect.iscoroutinefunction(backend.jobs.agent_chat_store.write)
        assert inspect.iscoroutinefunction(backend.jobs.persist_generation_job)
        assert inspect.iscoroutinefunction(backend.jobs.persist_agent_chat_job)

    def test_write_persists_and_maintains_index(self):
        with tempfile.TemporaryDirectory() as directory:
            old_projects = backend.config.projects_dir
            backend.config.projects_dir = Path(directory) / "projects"
            try:
                project_id = "a" * 32

                async def scenario():
                    await backend.jobs.generation_store.write(project_id, {"j1": {"status": "generating"}})
                    return backend.jobs.generation_store.read(project_id)

                store = _run(scenario())
                assert store == {"j1": {"status": "generating"}}
                # 反向索引（job_id -> project_id）与正向索引（project -> jobs）都已建立
                assert backend.runtime.generation_job_projects.get("j1") == project_id
                assert backend.runtime.generation_job_index.get(project_id) == {"j1"}
            finally:
                backend.config.projects_dir = old_projects
                backend.runtime.generation_job_projects.clear()
                backend.runtime.generation_job_index.clear()


# ---------------------------------------------------------------------------
# R-17 正向索引（只处理本项目子集）
# ---------------------------------------------------------------------------
class TestJobIndexSubset:
    def test_only_own_project_jobs_are_reconciled(self):
        index: dict = {}
        reverse: dict = {}

        common._sync_job_index(index, reverse, "p1", {"a": 1, "b": 1})
        assert index == {"a": "p1", "b": "p1"}
        assert reverse["p1"] == {"a", "b"}

        common._sync_job_index(index, reverse, "p2", {"c": 1})
        assert index == {"a": "p1", "b": "p1", "c": "p2"}

        # p1 重新写入且少了 b：只应移除 p1 自己的 b，p2 的 c 必须留下
        common._sync_job_index(index, reverse, "p1", {"a": 1})
        assert index == {"a": "p1", "c": "p2"}
        assert reverse["p1"] == {"a"}
        assert reverse["p2"] == {"c"}

    def test_empty_project_drops_reverse_entry(self):
        index: dict = {}
        reverse: dict = {}
        common._sync_job_index(index, reverse, "p1", {"a": 1})
        common._sync_job_index(index, reverse, "p1", {})
        assert index == {}
        assert "p1" not in reverse

    def test_reindex_rebuilds_both_directions(self):
        with tempfile.TemporaryDirectory() as directory:
            old_projects = backend.config.projects_dir
            backend.config.projects_dir = Path(directory) / "projects"
            try:
                project_id = "b" * 32
                _run(backend.jobs.generation_store.write(project_id, {"j1": {"status": "generating"}}))
                # 故意把正向索引弄脏，验证 reindex 会整体重建而不是叠加
                backend.runtime.generation_job_index["ghost"] = {"stale"}
                backend.jobs.reindex_job_stores()
                assert "ghost" not in backend.runtime.generation_job_index
                assert backend.runtime.generation_job_index.get(project_id) == {"j1"}
                assert backend.runtime.generation_job_projects.get("j1") == project_id
            finally:
                backend.config.projects_dir = old_projects
                backend.runtime.generation_job_projects.clear()
                backend.runtime.generation_job_index.clear()


# ---------------------------------------------------------------------------
# R-27 SSE 广播按 project_id 索引
# ---------------------------------------------------------------------------
class TestBroadcastProjectIndexing:
    def setup_method(self):
        self._subscribers = set(backend.runtime.project_subscribers)
        self._index = dict(backend.runtime.project_subscriber_index)
        backend.runtime.project_subscribers.clear()
        backend.runtime.project_subscriber_index.clear()

    def teardown_method(self):
        backend.runtime.project_subscribers.clear()
        backend.runtime.project_subscriber_index.clear()
        backend.runtime.project_subscribers.update(self._subscribers)
        backend.runtime.project_subscriber_index.update(self._index)

    def _subscribe(self, client_id, project_id):
        queue = _queue(client_id, project_id)
        backend.runtime.project_subscribers.add(queue)
        backend.sse._index_project_subscriber(queue)
        return queue

    def test_only_target_project_receives(self):
        q1 = self._subscribe("c1", "p1")
        q2 = self._subscribe("c2", "p2")
        _run(backend.sse.broadcast_project("msg", project_id="p1"))
        assert q1.get_nowait() == "msg"
        assert q2.empty(), "非目标项目的订阅者不应收到广播"

    def test_exclude_still_respected(self):
        q1 = self._subscribe("c1", "p1")
        _run(backend.sse.broadcast_project("msg", exclude="c1", project_id="p1"))
        assert q1.empty(), "exclude 的客户端不应收到自己触发的保存"

    def test_without_project_id_broadcasts_to_all(self):
        q1 = self._subscribe("c1", "p1")
        q2 = self._subscribe("c2", "p2")
        _run(backend.sse.broadcast_project("msg"))
        assert q1.get_nowait() == "msg"
        assert q2.get_nowait() == "msg"

    def test_unsubscribe_removes_from_index(self):
        q1 = self._subscribe("c1", "p1")
        backend.runtime.project_subscribers.discard(q1)
        backend.sse._unindex_project_subscriber(q1)
        assert "p1" not in backend.runtime.project_subscriber_index
        _run(backend.sse.broadcast_project("msg", project_id="p1"))
        assert q1.empty()


if __name__ == "__main__":
    pytest.main([__file__])
