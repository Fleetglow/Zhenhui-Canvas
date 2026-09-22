# -*- coding: utf-8 -*-
"""两套 job store（图片生成 / Agent 对话）的持久化契约测试。

**为什么先写这个**：计划 R-31 要把两套各自实现的 job store 合并成一个参数化的
`JobStore`（差异收进 filename / public_exclude / ttl / 旧文件名回退）。这类合并最
典型的回归是「不报错、不改状态码」——任务写进去了但被下一次写盘覆盖、过期清理把
还在跑的任务删掉、脱敏少排一个字段、旧文件名里独有的 job 在写盘时被静默丢掉，
全都只在特定数据或并发时序下暴露。

所以本文件先把这些行为钉住，并且**刻意只经由两类任务的语义入口**断言
（`persist_*` / `store.load` / `store.public` / `reindex_job_stores` /
`cleanup_generation_jobs`），不锚定内部函数划分 —— 合并完成后本文件应当
**一字不改**地继续全绿；红了就说明行为被改坏，而不是结构变了。

（唯一一次改动是 `load_*` / `public_*` 两个模块级函数被收进 `JobStore` 后随之改名，
断言目标跟着走，断言内容没动。这也说明「对外稳定入口」的边界本身要靠人工判断，
不是写死就永远不动。）

磁盘状态一律由测试自己写 JSON 造（模拟「上次运行留下的文件 / 后端重启」），
不去调用 `write_*_job_store`，以免把用例绑在随时会消失的内部函数上。

各用例锁住的行为见每个 test 的 docstring 首行。
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import logging
import time
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_job_store_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)
import constants
import services.jobs as jobs_module

backend = main.application


PROJECT_ID = "a" * 32
OTHER_PROJECT_ID = "b" * 32
# 磁盘文件格式是**对外契约**（前端 check-agent.mjs 亦锚定这两个名字），
# 这里写字面量而不是读模块常量：常量名可以随便改，文件名不行。
GENERATION_FILE = "image-tasks.json"
LEGACY_GENERATION_FILE = "agent-tasks.json"
AGENT_CHAT_FILE = "agent-chat-tasks.json"

_MEMORY_STATE = ("generation_jobs", "generation_tasks", "agent_chat_jobs", "agent_chat_tasks")
_INDEX_STATE = ("generation_job_projects", "agent_chat_job_projects", "generation_job_index", "agent_chat_job_index")


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture
def projects(tmp_path):
    """把 PROJECTS_DIR 与全部 job 全局切到用例级临时目录，退出时整体还原。

    还原必须完整：这些字典是模块级单例，漏一个就会让后续用例读到上一个用例的
    job（索引残留尤其隐蔽 —— `load_*` 会顺着索引把别人的任务灌回内存）。
    """
    saved_projects = backend.config.projects_dir
    saved = {name: dict(getattr(backend.runtime, name)) for name in (*_MEMORY_STATE, *_INDEX_STATE)}
    # 正向索引的值是 set，浅拷贝会让 clear() 污染快照
    for name in ("generation_job_index", "agent_chat_job_index"):
        saved[name] = {key: set(value) for key, value in saved[name].items()}
    target = tmp_path / "projects"
    backend.config.projects_dir = target
    for name in (*_MEMORY_STATE, *_INDEX_STATE):
        getattr(backend.runtime, name).clear()
    backend.runtime.job_store_locks.clear()
    try:
        yield target
    finally:
        backend.config.projects_dir = saved_projects
        for name, snapshot in saved.items():
            state = getattr(backend.runtime, name)
            state.clear()
            state.update(snapshot)
        backend.runtime.job_store_locks.clear()


def _seed(project_id, filename, jobs):
    """直接在磁盘上造 store 文件（模拟上次运行遗留 / 重启后的读盘）。"""
    directory = backend.config.projects_dir / project_id
    directory.mkdir(parents=True, exist_ok=True)
    (directory / filename).write_text(json.dumps(jobs, ensure_ascii=False), encoding="utf-8")
    return directory


def _memory_generation_job(job_id, project_id=PROJECT_ID, **extra):
    job = {"jobId": job_id, "projectId": project_id, "status": "generating", "images": [], "upstreamTasks": {}}
    job.update(extra)
    backend.runtime.generation_jobs[job_id] = job
    return job


def _memory_agent_chat_job(job_id, project_id=PROJECT_ID, **extra):
    job = {"jobId": job_id, "projectId": project_id, "status": "generating"}
    job.update(extra)
    backend.runtime.agent_chat_jobs[job_id] = job
    return job


def _restart():
    """模拟后端重启：清空内存与索引，只按磁盘重建 —— 复用真实的启动路径。"""
    for name in _MEMORY_STATE:
        getattr(backend.runtime, name).clear()
    backend.jobs.reindex_job_stores()


# ---------------------------------------------------------------------------
# 1) 创建 -> 落盘 -> 重启 -> 能读回
# ---------------------------------------------------------------------------
class TestRoundTripAcrossRestart:

    def test_generation_job_is_readable_after_reindex(self, projects):
        """锁：落盘的任务在「重启」（清内存 + reindex）后仍能被 load 读到。"""
        _memory_generation_job("g1", status="success", completedAt=time.time())

        async def scenario():
            await backend.jobs.persist_generation_job("g1")
        _run(scenario())

        _restart()
        job = backend.jobs.generation_store.load("g1")
        assert isinstance(job, dict), "重启后必须能按 job_id 读回任务"
        assert job["status"] == "success"
        assert job["projectId"] == PROJECT_ID


    def test_agent_chat_job_is_readable_after_reindex(self, projects):
        """锁：同上，Agent 对话侧（不同文件名 / 不同索引 / 不同 TTL）。"""
        _memory_agent_chat_job("c1", status="success", completedAt=time.time())

        async def scenario():
            await backend.jobs.persist_agent_chat_job("c1")
        _run(scenario())

        _restart()
        job = backend.jobs.agent_chat_store.load("c1")
        assert isinstance(job, dict), "重启后必须能按 job_id 读回任务"
        assert job["status"] == "success"


    def test_the_two_stores_do_not_share_indexes(self, projects):
        """锁：同名 job_id 分属两个 store 时互不干扰（合并最容易把索引串到一起）。"""
        _memory_generation_job("same-id", status="success", completedAt=time.time())
        _memory_agent_chat_job("same-id", status="error", completedAt=time.time())

        async def scenario():
            await backend.jobs.persist_generation_job("same-id")
            await backend.jobs.persist_agent_chat_job("same-id")
        _run(scenario())

        _restart()
        assert backend.jobs.generation_store.load("same-id")["status"] == "success"
        assert backend.jobs.agent_chat_store.load("same-id")["status"] == "error"


    def test_legacy_generation_file_jobs_survive_a_write(self, projects):
        """锁：旧名 agent-tasks.json 里**独有的** job 不得在下一次写盘后消失。

        写盘（R-31 后是 `JobStore.write`）写完新名就会删掉旧名文件。若写盘前没把旧名
        内容并进来，那些 job 就永久丢了 —— 这是 R-37 改名时专门修的语义，
        也是「两套 store 合并」时最容易被顺手改坏的一条。
        """
        _seed(PROJECT_ID, LEGACY_GENERATION_FILE, {
            "legacy_only": {"status": "success", "completedAt": time.time()},
            "shared": {"status": "generating"},
        })
        _seed(PROJECT_ID, GENERATION_FILE, {"shared": {"status": "generating"}})
        _memory_generation_job("brand_new")

        async def scenario():
            await backend.jobs.persist_generation_job("brand_new")
        _run(scenario())

        assert not (backend.config.projects_dir / PROJECT_ID / LEGACY_GENERATION_FILE).exists(), "迁移后旧名文件应被清理"
        _restart()
        assert backend.jobs.generation_store.load("legacy_only") is not None, "旧名独有的 job 必须被并入新名文件"
        assert backend.jobs.generation_store.load("shared") is not None
        assert backend.jobs.generation_store.load("brand_new") is not None


# ---------------------------------------------------------------------------
# 2) TTL 过期清理
# ---------------------------------------------------------------------------
class TestExpiryPruning:

    def test_generation_prune_drops_expired_keeps_rest(self, projects):
        """锁：过期任务被清；未过期的已完成任务、以及 status=generating 的任务都保留。

        `generating` 是「还在跑」的在途态，它没有 completedAt，一旦被清掉用户就再也
        查不到自己的任务了 —— 这是过期清理里最不能错的一条。
        """
        now = time.time()
        _seed(PROJECT_ID, GENERATION_FILE, {
            "expired": {"status": "success", "completedAt": now - constants.GENERATION_JOB_TTL - 60},
            "fresh": {"status": "success", "completedAt": now - 60},
            "running": {"status": "generating"},
        })

        _run(backend.jobs.cleanup_generation_jobs())
        _restart()

        assert backend.jobs.generation_store.load("expired") is None, "超过 GENERATION_JOB_TTL 的任务应被清理"
        assert backend.jobs.generation_store.load("fresh") is not None, "未过期的任务不得被清理"
        assert backend.jobs.generation_store.load("running") is not None, "在途（generating）任务永不过期"


    def test_generation_expired_job_is_dropped_on_persist(self, projects):
        """锁：过期清理在「写入路径」上同样生效（不只有 GC 周期任务这一条）。"""
        now = time.time()
        _seed(PROJECT_ID, GENERATION_FILE, {"expired": {"status": "success", "completedAt": now - constants.GENERATION_JOB_TTL - 60}})
        _memory_generation_job("live")

        async def scenario():
            await backend.jobs.persist_generation_job("live")
        _run(scenario())

        _restart()
        assert backend.jobs.generation_store.load("expired") is None
        assert backend.jobs.generation_store.load("live") is not None


    def test_agent_chat_expired_job_is_dropped_on_persist(self, projects):
        """锁：Agent 侧过期判定取自 `AGENT_CHAT_JOB_TTL`（与生成侧是两个独立常量）。

        写入路径上的清理与 GC 周期清理是**两条并存**的路径：本条锁「写入时顺带清理」
        （[H-05] 之后 GC 周期任务也会清理 Agent 侧，见 TestAgentChatGcSymmetry，
        两条路径互不替代）。
        """
        now = time.time()
        _seed(PROJECT_ID, AGENT_CHAT_FILE, {
            "expired": {"status": "success", "completedAt": now - constants.AGENT_CHAT_JOB_TTL - 60},
            "fresh": {"status": "success", "completedAt": now - 60},
        })
        _memory_agent_chat_job("live")

        async def scenario():
            await backend.jobs.persist_agent_chat_job("live")
        _run(scenario())

        _restart()
        assert backend.jobs.agent_chat_store.load("expired") is None
        assert backend.jobs.agent_chat_store.load("fresh") is not None
        assert backend.jobs.agent_chat_store.load("live") is not None


    def test_generating_job_never_expires_even_with_old_completed_at(self, projects):
        """锁：status 优先于时间戳 —— 在途任务即便留着旧的 completedAt 也不得被清。"""
        _seed(PROJECT_ID, GENERATION_FILE, {
            "revived": {"status": "generating", "completedAt": time.time() - constants.GENERATION_JOB_TTL * 10},
        })
        _run(backend.jobs.cleanup_generation_jobs())
        _restart()
        assert backend.jobs.generation_store.load("revived") is not None


    def test_unparseable_completed_at_is_kept_not_deleted(self, projects):
        """锁：[R-09] completedAt 无法解析（脏数据）时按「保留」处理，不得静默删除。

        写这条时我先用了 `"2026-01-01T00:00:00Z"`，结果它**被清掉了** —— 那是正确行为：
        它是个能解析的合法 ISO 时间，且确实早于 cutoff。真正的脏数据是根本解析不出
        时间的串（parse_timestamp 返回 0），那种才必须保留。
        """
        _seed(PROJECT_ID, GENERATION_FILE, {"dirty": {"status": "success", "completedAt": "不是时间戳也不是日期"}})
        _run(backend.jobs.cleanup_generation_jobs())
        _restart()
        assert backend.jobs.generation_store.load("dirty") is not None, "脏数据宁可留着，也不能悄悄丢掉用户历史"


    def test_iso_completed_at_is_parsed_and_pruned(self, projects):
        """锁：[R-09] 历史数据里的 ISO 字符串 completedAt 要能解析并按时间清理。

        早期版本写入过 ISO 形态的 completedAt；解析不了会让 GC 直接抛异常终止
        （此后任务文件再也不清理、无限增长）。这里锁的是「解析成功且按时间判定」。
        """
        _seed(PROJECT_ID, GENERATION_FILE, {"iso": {"status": "success", "completedAt": "2020-01-01T00:00:00Z"}})
        _run(backend.jobs.cleanup_generation_jobs())
        _restart()
        assert backend.jobs.generation_store.load("iso") is None, "可解析的 ISO 时间应参与过期判定"


# ---------------------------------------------------------------------------
# 3) public 脱敏：两套的排除集并不相同
# ---------------------------------------------------------------------------
class TestPublicProjection:

    def test_generation_public_hides_request_upstream_tasks_and_project(self, projects):
        """锁：生成任务对外隐藏 request / upstreamTasks / projectId 三项。"""
        job = _memory_generation_job("g1", request={"prompt": "秘密"}, upstreamTasks={"0": "upstream-id"})
        body = backend.jobs.generation_store.public(job)
        for hidden in ("request", "upstreamTasks", "projectId"):
            assert hidden not in body, f"生成任务的公开视图不应包含 {hidden}"
        assert body["jobId"] == "g1"


    def test_agent_chat_public_hides_request_and_project_only(self, projects):
        """锁：Agent 任务的排除集比生成任务**少一项**（没有 upstreamTasks）。

        两条断言一起才锁住「两套排除集各自独立」：只写前一条的话，把 Agent 侧也改成
        排除 upstreamTasks 是看不出来的（Agent job 本来就没这个字段）。
        """
        job = _memory_agent_chat_job("c1", request={"message": "秘密"}, upstreamTasks={"0": "upstream-id"})
        body = backend.jobs.agent_chat_store.public(job)
        for hidden in ("request", "projectId"):
            assert hidden not in body, f"Agent 任务的公开视图不应包含 {hidden}"
        assert body["upstreamTasks"] == {"0": "upstream-id"}, "Agent 侧不排除 upstreamTasks（与生成侧的差别所在）"


    def test_generation_public_differs_from_agent_chat_public(self, projects):
        """锁：两个 public 出口不是同一个函数 —— 合并时最容易顺手统一成一份。"""
        job = {"jobId": "x", "projectId": PROJECT_ID, "request": {}, "upstreamTasks": {"0": "t"}}
        assert set(backend.jobs.generation_store.public(job)) != set(backend.jobs.agent_chat_store.public(job))


# ---------------------------------------------------------------------------
# 4) 同项目并发写盘不得互相覆盖
# ---------------------------------------------------------------------------
class TestConcurrentPersist:
    """[P0-1 回归] 同项目并发持久化必须整段串行「读盘 -> 合并 -> 写盘」。

    写盘改成 `asyncio.to_thread` 后中间多了 await 点，原本靠同步执行隐式获得的原子性
    消失：两个并发 persist 各自基于陈旧快照写出，后落地的把先落地的整份覆盖。
    这里在写盘前注入延时放大竞态窗口 —— 锁一旦被摘掉，用例必然失败。
    """

    def _slow_write(self):
        real_write = backend.persistence._write_jobs_file
        original = backend.persistence._write_jobs_file

        def slow_write(path, jobs):
            time.sleep(0.05)
            real_write(path, jobs)

        backend.persistence._write_jobs_file = slow_write
        return original


    def test_generation_concurrent_persist_keeps_both_jobs(self, projects):
        original = self._slow_write()
        try:
            _memory_generation_job("gA", status="success", completedAt=time.time())
            _memory_generation_job("gB", status="success", completedAt=time.time())

            async def scenario():
                await asyncio.gather(
                    backend.jobs.persist_generation_job("gA"),
                    backend.jobs.persist_generation_job("gB"),
                )
            _run(scenario())
        finally:
            backend.persistence._write_jobs_file = original

        _restart()
        assert backend.jobs.generation_store.load("gA") is not None, "并发写盘不得互相覆盖"
        assert backend.jobs.generation_store.load("gB") is not None, "并发写盘不得互相覆盖"


    def test_agent_chat_concurrent_persist_keeps_both_jobs(self, projects):
        """Agent 侧是「把**单个** job 合并进 store」，并发覆盖风险比生成侧更直接。"""
        original = self._slow_write()
        try:
            _memory_agent_chat_job("cA")
            _memory_agent_chat_job("cB")

            async def scenario():
                await asyncio.gather(
                    backend.jobs.persist_agent_chat_job("cA"),
                    backend.jobs.persist_agent_chat_job("cB"),
                )
            _run(scenario())
        finally:
            backend.persistence._write_jobs_file = original

        _restart()
        assert backend.jobs.agent_chat_store.load("cA") is not None, "并发写盘不得互相覆盖"
        assert backend.jobs.agent_chat_store.load("cB") is not None, "并发写盘不得互相覆盖"


    def test_disk_only_job_survives_a_concurrent_persist(self, projects):
        """锁：写盘前必须先读盘合并 —— 只写「内存里的 job」会把磁盘独有的 job 抹掉。"""
        _seed(PROJECT_ID, GENERATION_FILE, {"disk_only": {"status": "success", "completedAt": time.time()}})
        _memory_generation_job("from_memory")

        async def scenario():
            await backend.jobs.persist_generation_job("from_memory")
        _run(scenario())

        _restart()
        assert backend.jobs.generation_store.load("disk_only") is not None, "磁盘独有的 job 不得被内存并集覆盖"
        assert backend.jobs.generation_store.load("from_memory") is not None


    def test_corrupt_store_file_is_quarantined_not_silently_overwritten(self, projects):
        """[M-01] 损坏的任务文件必须隔离保留现场，而不是静默当成空 store 后被覆盖。
        修复前：JSON 解析失败一律返回 {}，调用方随后用这份空 store 写盘 ——
        损坏数据不可恢复且日志里没有任何痕迹。修复后与 project.json 一致：
        改名保留现场（.corrupt-<时间戳>），应用照常启动，数据仍可捞回。
        """
        directory = backend.config.projects_dir / PROJECT_ID
        directory.mkdir(parents=True, exist_ok=True)
        corrupt = directory / GENERATION_FILE
        corrupt.write_text("{ this is not valid json", encoding="utf-8")
        # 读取不得抛异常 —— 应用要能带着空 store 启动
        assert backend.jobs.generation_store.read(PROJECT_ID) == {}
        # 关键：原文件必须被隔离保留，而不是原样留在那里等着被下一次写盘覆盖
        assert not corrupt.exists(), "损坏文件应已被改名隔离，不应留在原路径等被覆盖"
        quarantined = list(directory.glob(f"{GENERATION_FILE}.corrupt-*"))
        assert len(quarantined) == 1, f"应恰好隔离出一份现场文件，实际：{quarantined}"
        # 隔离文件里仍是原始内容 —— 数据可人工恢复
        assert quarantined[0].read_text(encoding="utf-8") == "{ this is not valid json"

    def test_non_object_store_file_is_quarantined(self, projects):
        """[M-01] 合法 JSON 但不是对象（比如写成数组）同样属于损坏，需隔离。"""
        directory = backend.config.projects_dir / PROJECT_ID
        directory.mkdir(parents=True, exist_ok=True)
        (directory / AGENT_CHAT_FILE).write_text("[1, 2, 3]", encoding="utf-8")
        assert backend.jobs.agent_chat_store.read(PROJECT_ID) == {}
        assert list(directory.glob(f"{AGENT_CHAT_FILE}.corrupt-*")), "非对象内容也应隔离保留"

    def test_missing_store_file_is_not_treated_as_corrupt(self, projects):
        """不存在 ≠ 损坏：新项目没有任务文件是正常的，不该产生隔离文件。"""
        directory = backend.config.projects_dir / PROJECT_ID
        directory.mkdir(parents=True, exist_ok=True)
        assert backend.jobs.generation_store.read(PROJECT_ID) == {}
        assert list(directory.glob("*.corrupt-*")) == [], "文件不存在时不应误判为损坏"

    def test_write_skips_legacy_cleanup_when_not_fully_merged(self, projects):
        """[M-02] 护栏：旧名里还有未并入的 job 时，绝不能清理旧名文件。

        修复前 write 无条件删旧名，而「必须先合并」只是 docstring 里的一句话 ——
        任何调用方漏合并就会静默丢数据（正是 R-37 做「取并集」要防的事）。
        """
        directory = _seed(PROJECT_ID, LEGACY_GENERATION_FILE, {"legacyOnly": {"jobId": "legacyOnly"}})

        async def scenario():
            # 故意不读盘合并：只写内存里这个 job
            await backend.jobs.generation_store.write(PROJECT_ID, {"newJob": {"jobId": "newJob"}})
        _run(scenario())

        assert (directory / LEGACY_GENERATION_FILE).exists(), (
            "旧名文件里还有未合并的 job，绝不能清理 —— 否则 legacyOnly 永久消失"
        )

    def test_write_clears_legacy_when_fully_merged(self, projects):
        """[M-02] 对照：旧名 job 全部并入后应正常清理（确认护栏没把正常迁移也挡住）。"""
        directory = _seed(PROJECT_ID, LEGACY_GENERATION_FILE, {"legacyOnly": {"jobId": "legacyOnly"}})

        async def scenario():
            await backend.jobs.generation_store.write(
                PROJECT_ID, {"legacyOnly": {"jobId": "legacyOnly"}, "newJob": {"jobId": "newJob"}}
            )
        _run(scenario())

        assert not (directory / LEGACY_GENERATION_FILE).exists(), "全部并入后应正常清理旧名"

    def test_public_warns_on_unknown_field_but_still_returns_it(self, caplog):
        """[M-03] 黑名单是 fail-open：未知字段仍会公开，但**必须**告警提醒。

        这里刻意不改行为（改白名单会改变 Agent 侧语义），锁的是「可观测」——
        让「忘了加进排除集」这件事留痕，而不是等它在某个响应里被发现。
        """
        job = {"jobId": "j1", "status": "generating", "secretToken": "should-not-be-here"}
        with caplog.at_level(logging.WARNING):
            result = backend.jobs.generation_store.public(job)

        assert "secretToken" in result, "fail-open 语义未变：未知字段确实还在响应里"
        assert any(
            "M-03" in record.message and "secretToken" in record.message for record in caplog.records
        ), f"未知字段必须告警，实际日志：{[r.message for r in caplog.records]}"


# ---------------------------------------------------------------------------
# 5) [H-05] 两类 store 的 GC 周期清理必须对称
# ---------------------------------------------------------------------------
class _StopLoop(Exception):
    """用来在跑完一轮 GC 循环体后跳出 `while True`。"""


def _run_gc_loop_body_once(monkeypatch):
    """驱动 `_job_gc_loop` 跑完**一轮**循环体，再在第二次 sleep 时抛出退出。

    `_job_gc_loop` 是 `while True: await sleep(3600); ...`，直接 await 会挂死；这里把
    模块里的 `asyncio` 换成一个只让第一轮 sleep 通过的替身，从而能在毫秒级断言
    「一轮循环体到底清了几类 store」。`_run` 用的是测试模块自己的 asyncio，
    不受本次替换影响。
    """
    calls = {"sleep": 0}

    class _FakeAsyncio:
        async def sleep(self, _seconds):
            calls["sleep"] += 1
            if calls["sleep"] > 1:
                raise _StopLoop

    monkeypatch.setattr(jobs_module, "asyncio", _FakeAsyncio())
    with pytest.raises(_StopLoop):
        _run(backend.jobs._job_gc_loop())
    assert calls["sleep"] == 2, "循环体应恰好执行一轮"


class TestAgentChatGcSymmetry:
    """[H-05] `_job_gc_loop` 必须对生成侧与 Agent 对话侧**对称**清理。

    修复前 Agent 侧的过期清理只发生在「该 job 被再次写入」时顺带剔除
    （`persist_agent_chat_job` → `merge_and_write` → `drop_expired`），
    已完成且不再被写入的 job 永远留在内存表与 agent-chat-tasks.json 里无限增长，
    每次重启还会被 `restore_agent_chat_jobs` 读回内存。
    """

    def test_cleanup_agent_chat_jobs_drops_expired_from_memory(self, projects):
        """锁：过期 job 会被从 `agent_chat_jobs` **内存表**移除（此前从不发生）。"""
        now = time.time()
        backend.runtime.agent_chat_jobs["expired"] = {
            "jobId": "expired", "status": "success", "completedAt": now - constants.AGENT_CHAT_JOB_TTL - 60,
        }
        backend.runtime.agent_chat_jobs["fresh"] = {"jobId": "fresh", "status": "success", "completedAt": now - 60}

        _run(backend.jobs.cleanup_agent_chat_jobs())

        assert "expired" not in backend.runtime.agent_chat_jobs, "过期 job 必须从内存表移除"
        assert "fresh" in backend.runtime.agent_chat_jobs, "未过期 job 不得被移除"

    def test_cleanup_agent_chat_jobs_keeps_inflight_and_dirty_jobs(self, projects):
        """锁：在途（无 completedAt）与 completedAt 解析不出的脏记录一律保留。

        `job_expired` 的语义是「completedAt 缺失或解析不出 → 返回 False（保留）」——
        在途任务被 GC 误删会让用户再也查不到自己的任务，这是本项最不能错的一条。
        """
        backend.runtime.agent_chat_jobs["running"] = {"jobId": "running", "status": "generating"}
        backend.runtime.agent_chat_jobs["dirty"] = {"jobId": "dirty", "status": "success", "completedAt": "不是时间戳"}

        _run(backend.jobs.cleanup_agent_chat_jobs())

        assert "running" in backend.runtime.agent_chat_jobs, "在途任务不得被 GC 清掉"
        assert "dirty" in backend.runtime.agent_chat_jobs, "completedAt 解析不出的脏记录宁可保留"

    def test_cleanup_agent_chat_jobs_prunes_disk_snapshot(self, projects):
        """锁：清理同时落到**磁盘快照**（重启后过期 job 不再被读回内存）。"""
        now = time.time()
        _seed(PROJECT_ID, AGENT_CHAT_FILE, {
            "expired": {"status": "success", "completedAt": now - constants.AGENT_CHAT_JOB_TTL - 60},
            "fresh": {"status": "success", "completedAt": now - 60},
        })

        _run(backend.jobs.cleanup_agent_chat_jobs())
        _restart()

        assert backend.jobs.agent_chat_store.load("expired") is None, "过期 job 必须从磁盘快照移除"
        assert backend.jobs.agent_chat_store.load("fresh") is not None

    def test_job_gc_loop_cleans_both_stores(self, projects, monkeypatch):
        """锁：一轮 GC 必须**同时**清生成侧与 Agent 侧（对称性）。"""
        ran = []

        async def generation():
            ran.append("generation")

        async def agent_chat():
            ran.append("agent_chat")

        monkeypatch.setattr(backend.jobs, "cleanup_generation_jobs", generation)
        monkeypatch.setattr(backend.jobs, "cleanup_agent_chat_jobs", agent_chat)

        _run_gc_loop_body_once(monkeypatch)

        assert ran == ["generation", "agent_chat"], f"两类 store 必须都被清理，实际：{ran}"

    def test_job_gc_loop_survives_one_side_failure(self, projects, monkeypatch):
        """锁：一侧清理抛异常不得影响另一侧。

        否则生成侧一个脏项目就会让 Agent 侧永远得不到清理 —— 修复前的「静默死亡」
        正是同一类问题（一次异常终止整个循环）。
        """
        ran = []

        async def generation():
            ran.append("generation")
            raise RuntimeError("生成侧 GC 炸了")

        async def agent_chat():
            ran.append("agent_chat")

        monkeypatch.setattr(backend.jobs, "cleanup_generation_jobs", generation)
        monkeypatch.setattr(backend.jobs, "cleanup_agent_chat_jobs", agent_chat)

        _run_gc_loop_body_once(monkeypatch)

        assert "agent_chat" in ran, "生成侧失败后，Agent 侧仍必须被清理"

    def test_cleanup_generation_jobs_still_cleans_generation_side(self, projects):
        """对照：生成侧原有行为不得被本次对称化改动弄丢。"""
        now = time.time()
        backend.runtime.generation_jobs["expired"] = {
            "jobId": "expired", "projectId": PROJECT_ID, "status": "success",
            "completedAt": now - constants.GENERATION_JOB_TTL - 60,
        }
        backend.runtime.generation_jobs["running"] = {"jobId": "running", "projectId": PROJECT_ID, "status": "generating"}

        _run(backend.jobs.cleanup_generation_jobs())

        assert "expired" not in backend.runtime.generation_jobs
        assert "running" in backend.runtime.generation_jobs



if __name__ == "__main__":
    pytest.main([__file__])
