"""每个应用实例独立持有的运行时容器与锁；不依赖 main 或初始化存储。"""

import asyncio
import threading
import weakref
from typing import Any, Dict


class RuntimeState:
    """运行时状态容器。每实例独立初始化，不依赖应用配置与存储。"""

    def __init__(self) -> None:
        # [§6.2] tkinter 并发守卫：macOS/Linux 的 Tk 主循环不是线程安全的，
        # 同时打开两个对话框会导致段错误或死锁。用异步锁串行化所有 tkinter 调用。
        self.tkinter_lock: asyncio.Lock = asyncio.Lock()

        # [§6.3] 同步索引读写锁。
        # 为什么用 threading.RLock 而不是 asyncio.Lock：_read_index/_write_index 是同步函数，
        # 且全部调用点的 read→modify→write 之间没有 await，asyncio.Lock 无法在同步代码里
        # acquire；要硬套需把 12+ 个端点改成 async，风险大于收益。
        # _mutate_index 在锁内同步完成"读→改→写"，临界区不能跨 await。
        self.index_lock = threading.RLock()

        # 跨浏览器实时同步：保存项目时向所有已连接客户端推送快照
        self.project_subscribers: set = set()
        self.general_settings_subscribers: set = set()

        # [R-27] project_id -> set(queue) 索引。
        #
        # 原 broadcast_project 在每次保存时遍历**全部**订阅者再按 project_id 过滤，
        # 成本随「所有项目的订阅者总数」线性增长；多项目/多标签页同时打开时，每保存一次
        # 都要扫一遍与自己无关的队列。索引让广播只触达目标项目的订阅者。
        self.project_subscriber_index: Dict[str, set] = {}

        # Monotonic for this application lifetime: actual discarded intermediate snapshots.
        self.sse_dropped_snapshots = 0

        self.reserved_job_slots: set = set()
        self.generation_jobs: Dict[str, Dict[str, Any]] = {}
        self.generation_tasks: Dict[str, asyncio.Task] = {}
        # [independent-review-High] 取消预约表：用户在前端任务「受理前」（POST 还在途中）就点了停止，
        # 此时 DELETE 会拿到 404；把这次取消意图按 jobId 记到这里，等 `create_job` 建任务时若发现
        # 已有预约就立即标记取消、不启动执行器，从而闭合「停止语义不完整」的竞态窗口。
        # 键是 jobId，值是预约时间戳。jobId 由前端 `uid()` 生成、全局唯一，所以一条孤立预约只会影响
        # 那个精确 jobId（若它后来真的被创建），不会误伤其他任务；被 create_job 消费后即从这里弹出。
        self.generation_job_cancels: Dict[str, float] = {}
        self.agent_chat_jobs: Dict[str, Dict[str, Any]] = {}
        self.agent_chat_tasks: Dict[str, asyncio.Task] = {}
        # 见 `generation_job_cancels` 说明（Agent 对话侧同构）。
        self.agent_chat_job_cancels: Dict[str, float] = {}

        # job_id -> project_id 反向索引：按 job_id 查询时直接定位项目，避免遍历所有项目的任务文件
        self.agent_chat_job_projects: Dict[str, str] = {}
        self.generation_job_projects: Dict[str, str] = {}

        # [R-17] project_id -> set(job_id) 正向索引。
        #
        # 原实现在每次写入后为了「剔除本项目已消失的 job」，会遍历**全局** job_id -> project_id
        # 索引（含所有项目的历史 job），使单 job 持久化成本随历史总量线性增长 —— 批量 4 图
        # 顺序完成时即 O(N²)。有了正向索引，差集只在本项目的 job 子集上做，成本与历史总量解耦。
        self.generation_job_index: Dict[str, set] = {}
        self.agent_chat_job_index: Dict[str, set] = {}

        # [R-16] 任务存储的项目级写锁。
        #
        # 写盘改成 `await asyncio.to_thread(...)` 后，「读盘 -> 合并内存 -> 写盘 -> 同步索引」中间多了
        # 一个 await 点，原本靠同步执行隐式获得的原子性消失：同项目并发 persist 会各自基于陈旧快照
        # 写出，后落地的那次把先落地的 job 整体覆盖（批量出图时同项目必然并发）。
        # 这里按 project_id 串行化整段临界区；锁本身不阻塞事件循环（临界区里只有 to_thread 的 await）。
        #
        # 为什么按事件循环分组：`asyncio.Lock` 首次使用即绑定当时的事件循环，跨循环复用会抛
        # `RuntimeError: ... is bound to a different event loop`。测试用 `asyncio.run()` 每次新建循环，
        # 单例字典会直接炸；WeakKeyDictionary 让锁随循环回收，同时避免按 project_id 无界增长。
        self.job_store_locks: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, Dict[str, asyncio.Lock]]" = (
            weakref.WeakKeyDictionary()
        )

        self.general_settings = {'loadRecent': True, 'startupPage': 'inspiration', 'reduceMotion': False, 'muteFeedback': False, 'preserveConnections': True, 'showGenerationTime': True, 'wheelZoom': True, 'nodeHoverMotion': False, 'nodeCardRadius': True, 'connectionFlow': True, 'xDelete': False, 'outputToPreview': False}
