import asyncio
import json
import logging
import re
import time
from pathlib import Path
from typing import Any, Dict

from utils import atomic_write_text, quarantine_corrupt_file

from services.common import _sync_job_index, job_expired

logger = logging.getLogger(__name__)

class JobPersistence:
    def __init__(self, config, runtime, index):
        self.config = config
        self.runtime = runtime
        self.index = index

    def _job_store_lock(self, project_id: str) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        per_loop = self.runtime.job_store_locks.get(loop)
        if per_loop is None:
            per_loop = {}
            self.runtime.job_store_locks[loop] = per_loop
        return per_loop.setdefault(project_id, asyncio.Lock())


    def _iter_project_ids(self):
        """遍历项目目录下的合法 project_id。

        [R-37] 按**目录**遍历而不是按文件名 glob：新旧文件名由各自 store 的 `legacy_filenames`
        统一回退处理，两个名字各自 glob 会让同一个项目被处理两次。

        ⚠️ 前提（[M1] 相对旧实现是**收紧**）：这里只认目录名为 32 位十六进制的目录，
        而 Agent 侧旧实现是按 `*/agent-chat-tasks.json` glob —— 只要有任务文件的目录都会
        被遍历。差别在于：**目录名不规范但确实存了任务文件的项目，现在会被跳过**。
        项目目录一律由 `_project_id()` 生成（32 位 hex），所以正常数据不受影响；若将来
        出现手工拷入的非规范目录且里面有任务文件，需要在这里放宽过滤，而不是改调用方。
        """
        if not self.config.projects_dir.is_dir():
            return
        # [M-04] `iterdir()` 是惰性迭代器：目录在迭代过程中被删除/替换、或权限变化，
        # 都会在 for 中途抛 OSError（`is_dir()` 同理）。本函数是 4 个入口的唯一来源
        # （prune_all / reindex_job_stores / 两个 restore_*），而它们的 for 都在各自
        # try 之外 —— 异常会一路冒泡到 lifespan（启动失败）或 set_data_dir 路由（500）。
        # 这里一次求值并兜住：读不到的项目本次跳过，好过整个应用起不来。
        try:
            entries = list(self.config.projects_dir.iterdir())
        except OSError as error:
            logger.warning("[M-04] 项目目录不可读，本次跳过遍历: %s (%s)", self.config.projects_dir, error)
            return
        for project_dir in entries:
            try:
                if project_dir.is_dir() and re.fullmatch(r"[a-f0-9]{32}", project_dir.name):
                    yield project_dir.name
            except OSError:
                # 单个目录不可读不该拖垮其余项目
                continue


    def owner_path(self, owner_id: str) -> Path:
        if owner_id.startswith("conversation:"):
            conversation_id = owner_id.removeprefix("conversation:")
            if not re.fullmatch(r"[a-f0-9]{32}", conversation_id):
                raise ValueError("无效的会话任务来源")
            return self.config.data_dir / "conversations" / conversation_id
        return self.index._project_path(owner_id)

    def iter_owner_ids(self):
        yield from self._iter_project_ids()
        directory = self.config.data_dir / "conversations"
        try:
            entries = list(directory.iterdir()) if directory.is_dir() else []
        except OSError:
            logger.exception("会话任务目录不可读，本次跳过: %s", directory)
            return
        for entry in entries:
            try:
                if entry.is_dir() and re.fullmatch(r"[a-f0-9]{32}", entry.name) and (entry / "conversation.json").is_file():
                    yield f"conversation:{entry.name}"
            except OSError:
                continue

    def _read_job_store_file(self, path: Path):
        """读一个任务文件；不存在返回空 store，**损坏则隔离保留现场**。

        [R-31] 两类 store 共用（原先只有生成侧有这个函数，Agent 侧是内联重复的一遍）。

        [M-01] 此前「不是合法 JSON / 不是对象」一律静默当成空 store，而调用方随后会用这份
        空 store 覆盖原文件 —— 损坏的任务数据**不可恢复且不留任何痕迹**。现在与 project.json
        的处理保持一致：先隔离保留现场（改名为 .corrupt-<时间戳>），再返回空 store，
        让应用能照常启动，同时数据仍可从隔离文件里捞回来。
        """
        if not path.is_file():
            return {}
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            # 读不动或解析不了都当损坏处理；只打日志不隔离的话，下一次写入就会把它覆盖掉
            logger.error("[M-01] 任务文件损坏，已隔离保留现场: %s (%s)", path.name, error)
            quarantine_corrupt_file(path)
            return {}
        if not isinstance(payload, dict):
            logger.error("[M-01] 任务文件不是对象，已隔离保留现场: %s", path.name)
            quarantine_corrupt_file(path)
            return {}
        return payload


    def _write_jobs_file(self, path: Path, jobs: Dict[str, Any]) -> None:
        """序列化 + 原子写，整体作为**一个**任务交给线程池。

        拆成两次 to_thread 会多一次线程切换，而 CPU（json.dumps）与 IO（写盘）本来就串行，
        合并即可。注意收益主要来自 IO（write_text 会释放 GIL）：纯 CPU 的 json.dumps 仍要
        在线程里持 GIL 跑完，所以这里换来的是「事件循环不被阻塞」，不是「序列化不再占 CPU」。

        不写 indent：image-tasks.json / agent-chat-tasks.json 是机器读写的运行态文件，
        缩进只增加体积与序列化耗时（人看的项目文件 project.json 保留缩进）。
        """
        atomic_write_text(path, json.dumps(jobs, ensure_ascii=False, separators=(",", ":")))  # [P0-4] 唯一 tmp 原子写


    def load_persisted_job(self, job_id: str, index: Dict[str, str], cache: Dict[str, Any], read_store):
        """借助 job_id -> project_id 索引读取单个任务的持久化记录，只读一个文件"""
        project_id = index.get(job_id)
        if not project_id:
            return None
        job = read_store(project_id).get(job_id)
        if not isinstance(job, dict):
            index.pop(job_id, None)
            return None
        cache[job_id] = job
        return job


class JobStore:
    """一类任务的持久化存储：一个 JSON 文件 + 反向/正向两张索引 + 一份内存表。

    `generation_store` / `agent_chat_store` 两个实例共享这里的全部实现，差异只在构造参数。
    """

    def __init__(
        self,
        *,
        persistence: JobPersistence,
        filename: str,
        ttl: float,
        public_exclude: frozenset,
        cache: Dict[str, Any],
        job_to_project: Dict[str, str],
        project_to_jobs: Dict[str, set],
        legacy_filenames: tuple = (),
    ):
        self.persistence = persistence
        self.filename = filename
        self.ttl = ttl
        self.public_exclude = public_exclude
        self.cache = cache
        self.job_to_project = job_to_project  # 反向索引 job_id -> project_id
        self.project_to_jobs = project_to_jobs  # [R-17] 正向索引 project_id -> set(job_id)
        # [R-37] 旧文件名。Agent 侧从未改过名，传空元组即可 —— 读写路径上不必为
        # 「有没有旧名」分叉。
        self.legacy_filenames = legacy_filenames

    # -- 路径 -------------------------------------------------------------
    def path(self, project_id: str) -> Path:
        return self.persistence.owner_path(project_id) / self.filename

    def _legacy_paths(self, project_id: str):
        base = self.persistence.owner_path(project_id)
        return [base / name for name in self.legacy_filenames]

    # -- 读 ---------------------------------------------------------------
    def read(self, project_id: str) -> Dict[str, Any]:
        """读取本项目任务存储；旧名文件是**补充**而非单纯回退。

        [R-37] 新旧文件并存时（迁移中途崩溃、手工拷过目录）取**并集**，同 id 以新名为准：
        写入成功后旧名会被清掉，只在新名缺失时才回退旧名会让旧名独有的 job 永久消失。
        """
        store = self.persistence._read_job_store_file(self.path(project_id))
        for legacy in self._legacy_paths(project_id):
            if not legacy.is_file():
                continue
            for job_id, job in self.persistence._read_job_store_file(legacy).items():
                store.setdefault(job_id, job)
        return store

    # -- 写 ---------------------------------------------------------------
    async def write(self, project_id: str, jobs: Dict[str, Any]) -> None:
        """[R-16] 序列化与写盘移出事件循环；[R-17] 索引维护走正向索引。

        前置条件：`jobs` 必须已合并过磁盘旧数据，否则旧名文件里独有的 job 会随着下面
        对旧名的清理永久消失。两个调用方都先走 `read` 读盘合并，满足该前提。

        [M-02] 这条前置条件此前**只写在 docstring 里**，没有任何代码约束 —— 任何新调用点
        传一个没读过盘的 dict，旧名独有的 job 就静默没了（正是 R-37 做"取并集"要防的事）。
        现在清旧名前先比对一次：发现没合并全就**跳过清理**并告警 —— 宁可留着一个旧文件，
        也不能让 job 悄无声息地消失。
        """
        await asyncio.to_thread(self.persistence._write_jobs_file, self.path(project_id), jobs)
        _sync_job_index(self.job_to_project, self.project_to_jobs, project_id, jobs)
        for legacy in self._legacy_paths(project_id):
            if not self._legacy_fully_merged(legacy, jobs):
                logger.warning(
                    "[M-02] 旧名文件 %s 里仍有 job 未并入本次写入，跳过清理以避免数据丢失",
                    legacy.name,
                )
                continue
            self._clear_legacy(legacy)

    @staticmethod
    def _legacy_fully_merged(legacy: Path, jobs: Dict[str, Any]) -> bool:
        """[M-02] 旧名文件里的每个 job 是否都在 `jobs` 里。

        这里**刻意不用** `_read_job_store_file`：那个函数遇到损坏文件会隔离（副作用），
        而本函数只是写盘路径上的一道护栏，不该顺手改动磁盘。读不出来一律按"未合并"处理，
        保守地跳过清理。
        """
        if not legacy.is_file():
            return True  # 没有旧文件，不存在丢数据的可能
        try:
            legacy_store = json.loads(legacy.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        if not isinstance(legacy_store, dict):
            return False
        return all(job_id in jobs for job_id in legacy_store)

    @staticmethod
    def _clear_legacy(legacy: Path) -> None:
        if not legacy.is_file():
            return
        try:
            legacy.unlink()
        except FileNotFoundError:
            pass  # 并发写者已经清掉了，不算失败
        except OSError:
            # 清不掉不影响正确性（读取优先新名），下个周期再试
            logger.warning("[R-37] 旧任务文件 %s 清理失败，将在下次写入时重试", legacy.name)
        else:
            # [R-37] 成功路径也要留痕：此前只在失败时 warning，排障时无法知道迁移是否发生过
            logger.info("[R-37] 已迁移旧任务文件 %s", legacy.name)

    # -- 过期 -------------------------------------------------------------
    def drop_expired(self, store: Dict[str, Any]) -> Dict[str, Any]:
        """剔除已过期的 job；在途（generating）与 completedAt 无法解析的脏记录一律保留
        （理由见 `job_expired`：宁可留一条脏记录，也不该悄悄丢掉用户的任务历史）。"""
        cutoff = time.time() - self.ttl
        return {
            key: value for key, value in store.items()
            if isinstance(value, dict) and (value.get("status") == "generating" or not job_expired(value, cutoff))
        }

    # -- 读-改-写 ---------------------------------------------------------
    async def merge_and_write(self, project_id: str, overlay) -> None:
        """把 `overlay(store)` 的改动并入磁盘快照后整体写回。

        [R-16] 「读盘 -> 合并 -> 写盘 -> 同步索引」必须整段持锁，否则同项目并发 persist
        会各自基于陈旧快照写出、互相覆盖（详见 `_job_store_lock` 注释）。
        """
        async with self.persistence._job_store_lock(project_id):
            store = await asyncio.to_thread(self.read, project_id)
            # 会话永久记录补齐后再由 GC 清理任务，避免投影失败时丢失结果。
            if not project_id.startswith("conversation:"):
                store = self.drop_expired(store)
            overlay(store)
            await self.write(project_id, store)

    async def prune_all(self) -> None:
        """遍历项目目录清理过期任务（生成侧的 GC 周期任务调用）。

        [R-09] 逐项目隔离异常：此前一条脏记录会让整个 GC 抛出并永久终止，此后**所有**
        项目的任务文件都不再被清理、无限增长。
        """
        for project_id in self.persistence.iter_owner_ids():
            try:
                # [R-16] 与 persist 共用同一把项目锁：否则 GC 可能基于「读到陈旧 store」
                # 的快照把并发写入的新 job 覆盖掉。
                async with self.persistence._job_store_lock(project_id):
                    store = await asyncio.to_thread(self.read, project_id)
                    pruned = self.drop_expired(store)
                    # 无变化就不写盘，避免每个 GC 周期都重写一遍文件
                    if pruned != store:
                        await self.write(project_id, pruned)
            except (OSError, ValueError, TypeError):
                # 只吞「数据坏了 / 磁盘写不了」这类预期内失败；收窄捕获面，避免把实现 bug
                # （AttributeError / NameError 等）也一起吞进日志里难以发现。
                logger.exception("[R-09] 清理项目任务存储失败，跳过该项目: %s", project_id)

    # -- 读回 / 脱敏 -------------------------------------------------------
    def load(self, job_id: str):
        job = self.cache.get(job_id)
        return job if job else self.persistence.load_persisted_job(job_id, self.job_to_project, self.cache, self.read)

    # [M-03] job 的已知字段全集。**只用于 fail-open 提醒，不参与过滤** —— 见 public()。
    # 新增字段时请同步更新这里，否则 public() 会持续告警（这是刻意的：提醒你去想清楚
    # 这个新字段该不该出现在对前端的响应里）。
    KNOWN_FIELDS = frozenset({
        # 两类任务共有
        "jobId", "projectId", "conversationId", "sourceType", "sourceId", "status", "request", "startedAt", "completedAt", "error",
        # 图片生成任务
        "success", "images", "upstreamTasks", "result", "count", "actualPrompt", "failureConfirmed",
        # Agent 对话任务
        "reply", "operations", "model", "interruptedAt", "confirmedReceipts",
        "readScope", "toolContext", "contextMeta", "currentRequest", "sessionId", "runId",
        "step", "lastStep", "events", "toolHistory", "pendingOperations", "round", "lastToolResults", "skillSnapshot",
    })

    def public(self, job: Dict[str, Any]) -> Dict[str, Any]:
        # [M-03] 黑名单式排除是 **fail-open**：，将来往 job 里加任何字段都会默认出现在
        # 对前端的响应里，而排除集不会提醒任何人（上游请求头、apiKey 快照、内部重试计数
        # 都可能这样漏出去）。
        # 这里刻意**不改语义**（改白名单会改变 Agent 侧行为），只在出现未知字段时告警，
        # 让"忘了加进排除集"这件事可观测，而不是等它在某个响应里被发现。
        unknown = set(job) - self.KNOWN_FIELDS
        if unknown:
            logger.warning("[M-03] job 出现了未知字段，将默认对外公开: %s", sorted(unknown))
        return {key: value for key, value in job.items() if key not in self.public_exclude}
