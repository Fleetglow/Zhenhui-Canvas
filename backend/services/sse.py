import asyncio
import json
import logging

from constants import SSE_MAX_SUBSCRIBERS, SSE_MAX_SUBSCRIBERS_PER_CLIENT
from fastapi import HTTPException

logger = logging.getLogger(__name__)

class SSEService:
    def __init__(self, runtime):
        self.runtime = runtime

    def _index_project_subscriber(self, queue) -> None:
        self.runtime.project_subscriber_index.setdefault(getattr(queue, "project_id", "") or "", set()).add(queue)


    def _unindex_project_subscriber(self, queue) -> None:
        owned = self.runtime.project_subscriber_index.get(getattr(queue, "project_id", "") or "")
        if owned is None:
            return
        owned.discard(queue)
        if not owned:
            self.runtime.project_subscriber_index.pop(getattr(queue, "project_id", "") or "", None)


    def _enforce_sse_limit(self, subscribers, client_id: str) -> None:
        """[F-08] 订阅超限直接 429，而不是让集合无限增长。

        只统计**当前集合**：连接断开时 finally 会 discard，所以这里看到的都是活跃连接。
        未带 clientId 的订阅无法归属到具体页面，只受全局上限约束。

        **这是资源护栏，不是安全边界 / 访问控制。** clientId 来自查询参数、由客户端自报，
        可以随意伪造，也可以置空（置空后就只受全局上限约束）。因此「伪造/更换 clientId
        绕过每客户端上限」在设计上是**已知且可接受**的 —— 本函数要防的是失控重连把连接
        数与队列撑到无限大（内存泄漏、广播变慢），不是防恶意访问者。若将来把服务暴露到
        局域网或多用户环境，必须改按不可伪造的标识（来源 IP、鉴权后的用户 ID）计数。

        **原子性前提（改动前必读）**：调用方在本函数返回与 `SUBSCRIBERS.add(queue)` 之间
        **不得插入任何 await 或会让出事件循环的代码**。当前是 asyncio 单线程协作式调度，
        两者之间没有挂起点，所以「检查—添加」是原子的；一旦中间出现 await，两个协程就会
        同时通过检查从而突破上限。
        该前提**仅成立于单进程单 worker 部署**：多 worker 时每个进程各持一套订阅集合，
        上限形同虚设（N 个 worker 实际可到 N×上限），要真正生效必须把计数挪到进程外
        （Redis 等共享存储）并用原子自增。

        429 带 `Retry-After`：超限是「稍后重试就能成功」的临时状态（旧连接超时后会让出
        名额），给客户端一个明确退避窗口，避免它自己乱猜间隔、把重试打得更密。
        """
        if len(subscribers) >= SSE_MAX_SUBSCRIBERS:
            logger.warning("[F-08] SSE 订阅数达到全局上限 %d，拒绝新连接（clientId=%s）", SSE_MAX_SUBSCRIBERS, client_id or "-")
            raise HTTPException(status_code=429, detail="实时连接数已达上限，请关闭一些页面后重试", headers={"Retry-After": "5"})
        if not client_id:
            return
        same_client = sum(1 for queue in subscribers if getattr(queue, "client_id", None) == client_id)
        if same_client >= SSE_MAX_SUBSCRIBERS_PER_CLIENT:
            # 这条 warning 是「用户反馈同步断了」时唯一的现场线索：旧连接要等心跳超时才
            # 释放名额，没有日志就只能靠猜。
            logger.warning(
                "[F-08] 同一 clientId 的 SSE 连接达到上限 %d，拒绝新连接（clientId=%s，当前订阅总数=%d）",
                SSE_MAX_SUBSCRIBERS_PER_CLIENT, client_id, len(subscribers),
            )
            raise HTTPException(status_code=429, detail="当前页面的实时连接数已达上限，请刷新页面", headers={"Retry-After": "5"})


    def push_latest(self, queue, serialized: str):
        """[R33] 有界 SSE 队列背压：满时丢最旧、保最新。

        两条流同步的都是「最新状态快照」（设置 / 项目），慢消费者堆积的中间态无重放
        价值，丢中间态保最新态是正确语义；用 put_nowait 不阻塞生产端，避免单个慢
        客户端拖住整个广播循环。

        不变量（对调用方，不只是对本函数）：queue 必须是 asyncio.Queue，且只被**同一个
        事件循环**访问，除本函数外没有人对它调用 await put()/join()。在这条前提下本函数
        （同步、内部无 await）取走一个旧值后队列长度必然 -1，紧随其后的 put_nowait 不可能
        再失败，所以「最新态必达」由这三行保证，无需循环重试 —— 那个分支永不可达。
        若将来引入多线程生产者或 await 版 put()，这条不变量即被打破，需连带改这里。
        """
        try:
            queue.put_nowait(serialized)
            return
        except asyncio.QueueFull:
            # [R-38] 队列满是有界队列的预期状态，落到下面的「丢最旧、保最新」逻辑
            pass
        try:
            queue.get_nowait()
            self.runtime.sse_dropped_snapshots += 1
        except asyncio.QueueEmpty:
            # [R-38] 正要丢弃就被消费者取走了，正好腾出位置，直接重试写入即可
            pass
        try:
            queue.put_nowait(serialized)
        except asyncio.QueueFull:  # pragma: no cover - 单事件循环下不可达，保留为防御性兜底
            logger.warning("[SSE] 丢弃旧值后仍无法写入，本次快照被丢弃")


    async def broadcast_general_settings(self, settings, exclude: str | None = None):
        serialized = json.dumps(settings, ensure_ascii=False, separators=(",", ":"))
        dead = []
        for queue in list(self.runtime.general_settings_subscribers):
            if getattr(queue, "client_id", None) == exclude:
                continue
            try:
                self.push_latest(queue, serialized)
            except Exception:
                dead.append(queue)
        for queue in dead:
            self.runtime.general_settings_subscribers.discard(queue)


    async def broadcast_project(self, serialized: str, exclude: str | None = None, project_id: str | None = None):
        """[R-27] 指定 project_id 时只遍历该项目的订阅者（O(目标订阅者) 而非 O(全部)）。

        未指定 project_id 时退化为全量广播（语义与原来一致），保证既有调用方行为不变。

        索引命中为空时回退到全量扫描：索引化把「漏登记订阅者」从旧实现的天然容错
        （遍历全集再过滤）变成了静默收不到消息。回退只在异常/未登记路径产生成本
        （目标项目确实无人订阅时也只是扫一遍很小的全局集合），换来的是不会静默丢广播。
        """
        if project_id:
            targets = list(self.runtime.project_subscriber_index.get(project_id) or self.runtime.project_subscribers)
        else:
            targets = list(self.runtime.project_subscribers)
        dead = []
        for queue in targets:
            # 走索引快路径时 project_id 必然相等，该判断只对上面的回退路径生效。
            if getattr(queue, "client_id", None) == exclude or (project_id and getattr(queue, "project_id", project_id) != project_id):
                continue
            try:
                self.push_latest(queue, serialized)
            except Exception:
                dead.append(queue)
        for queue in dead:
            self.runtime.project_subscribers.discard(queue)
            self._unindex_project_subscriber(queue)


    def _sse_stats(self):
        """SSE 实时推送的可观测指标。

        丢弃中间态是设计内的背压语义，但此前完全不可见：客户端「一直停在旧状态」只能靠猜。
        订阅者数量同时是 [F-08]（订阅数无上限）的观察窗口。
        """
        return {
            "projectSubscribers": len(self.runtime.project_subscribers),
            "generalSettingsSubscribers": len(self.runtime.general_settings_subscribers),
            "droppedSnapshots": self.runtime.sse_dropped_snapshots,
            # [F-08] 把上限一并下发：前端只拿它做「是否触顶」的粗判，但常量若只在前端
            # 镜像一份，后端调阈值时前端必然漂移（判错只是沿用原提示，不会更差，但会
            # 长期给出错误指引）。下发后前端以这里为准，镜像值降级为「读不到时」的兜底。
            "limits": {
                "maxSubscribers": SSE_MAX_SUBSCRIBERS,
                "maxPerClient": SSE_MAX_SUBSCRIBERS_PER_CLIENT,
            },
        }
