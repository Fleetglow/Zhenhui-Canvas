"""同构 job 路由的工厂（R-36）。

图片生成与 Agent 对话的 job 三件套（create / get / cancel）原本在
`api/generation.py` 与 `api/agent.py` 里各写一遍，逻辑同构、只差几处细节：
state 键名、初始字段、取消时的更新字段、错误文案。任何一处修 bug 都要改两遍，
漏改就是两套行为悄悄分叉。

这里把它们抽成一个参数化的工厂。两套路由的差异全部收进 `JobRouteSpec`，
路由本身只保留一份实现。

**静态类型检查对这里的请求模型完全不可见**：下面 create 路由的请求体注解是
`request: request_model  # type: ignore[valid-type]`，动态类型把模型类整个抹掉了。
所以新增/修改请求模型（加字段、改名、改校验）时**不能指望类型检查报错**，
需要另行验证状态码、幂等与脱敏行为。
"""

# 注意：本模块**不要**加 `from __future__ import annotations` ——
# 那会把注解变成字符串，FastAPI 无法解析 `request: request_model` 里的动态类型。

import asyncio
import logging
import re
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict

from fastapi.responses import JSONResponse

from fastapi import APIRouter, HTTPException, Request

logger = logging.getLogger(__name__)

# 两套路由共用的 job_id 规则
JOB_ID_PATTERN = r"[a-zA-Z0-9-]{8,80}"

# 取消流程**不可改写**的终态（白名单）。job 的 status 全集只有五种（位置按函数名给出，
# 不写行号 —— 行号会随每次重构漂移，[R-31] 合并 job store 时它们已经全线失效过一次）：
#   generating  —— api/agent.py / api/generation.py 的 build_job 初始值
#   success     —— main.py 的 run_agent_chat_job、run_generation_job，注意是
#                  `job["status"] = "success"` 赋值，不在任何字典字面量里，
#                  只 grep `"status":` 会漏掉它
#   error       —— 同上两个 run_* 的 except 分支，以及 restore_generation_jobs
#   cancelled   —— api/agent.py / api/generation.py 的 cancel_update
#   interrupted —— main.py 的 restore_agent_chat_jobs（重启后标记）
#
# 用「终态白名单」而不是「非 generating 即终态」，是刻意的 fail-safe 选择：后者一旦
# 将来新增在途状态（pending / retrying / queued），取消会**静默变成 no-op** —— 既不报错
# 也不改状态码，正是本项目反复踩的那类回归。白名单下新增状态默认可取消。
#
# `interrupted` 故意不在其中：它仍可被取消并落到 cancelled，与重构前（DELETE 无条件
# `job.update(cancel_update())`）保持一致，属于本批「最小行为变更」的保守选择。代价是
# 「后端已重启，请手动重试」这条信息会被「任务已取消」覆盖 —— 已知的信息丢失，但那是
# 新语义，不夹带进本次修复，记为待办。
TERMINAL_STATUSES = ("success", "error", "cancelled")


@dataclass(frozen=True)
class JobRouteSpec:
    """两套 job 路由的全部差异点。

    - ``jobs_path``：job 子路径（生成是 ``/jobs``，Agent 是 ``/chat/jobs``）
    - ``*_key``：`app.state` 上的属性名（依赖由 lifespan 注册，此处只按名取）
    - ``build_job``：新建任务时的初始字段（生成类多 success/images/upstreamTasks）
    - ``cancel_update``：取消时合并进 job 的字段（生成类多 success=False）
    - ``label``：日志与「不存在」错误文案里的人类可读名字
    - ``invalid_id_detail`` / ``create_log``：对前端可见的 400 文案与创建日志文案，
      **由 spec 给整句，不要在工厂里拼** —— 两套路由的原文案并不都等于
      ``f"无效的{label} ID"``（Agent 侧是 ``无效的 Agent 任务 ID``，中间那个空格
      会被拼接吃掉），写死才能逐字保住对外的字符串。
    """

    jobs_path: str
    request_model: type
    jobs_key: str
    tasks_key: str
    load_key: str
    persist_key: str
    run_key: str
    public_key: str
    cancel_reservations_key: str
    label: str
    invalid_id_detail: str
    build_job: Callable[[str, Dict[str, Any]], Dict[str, Any]]
    cancel_update: Callable[[], Dict[str, Any]]
    create_log: Callable[[str, Any], str]


def create_job_routes(spec: JobRouteSpec, *, tags: list | None = None) -> APIRouter:
    """生成 job 三件套路由。

    路由前缀由调用方的 router 提供 —— 工厂这边再带一次前缀会在 ``include_router``
    时被叠加成两段。
    """
    router = APIRouter(tags=tags or [])
    # 取出具体模型类，供下面路由函数的类型注解使用（FastAPI 靠它解析请求体）
    request_model = spec.request_model

    @router.post(f"{spec.jobs_path}/{{job_id}}")
    async def create_job(job_id: str, request: request_model, req: Request):  # type: ignore[valid-type]
        if not re.fullmatch(JOB_ID_PATTERN, job_id):
            raise HTTPException(status_code=400, detail=spec.invalid_id_detail)
        logger.info(spec.create_log(job_id, request))
        jobs = getattr(req.app.state, spec.jobs_key)
        tasks = getattr(req.app.state, spec.tasks_key)
        load_job = getattr(req.app.state, spec.load_key)
        persist = getattr(req.app.state, spec.persist_key)
        run = getattr(req.app.state, spec.run_key)
        public = getattr(req.app.state, spec.public_key)
        ensure_slot = req.app.state.ensure_job_slot

        # [R-36] 幂等与并发安全都押在「check 与 act 之间没有任何 await」上：
        # `load_job` / `ensure_slot()` / 字典赋值全是同步调用，本函数第一个 await 在
        # 下面的 `persist` 上，而 asyncio 只在 await 处切换协程 —— 所以不存在两个请求
        # 同时穿过 `if not job` 的窗口。往这三行之间插任何 await 都会重新引入竞态。
        # 另外 `jobs[job_id]` 必然存在：`load_job` 命中磁盘记录时 main.py 的
        # `load_persisted_job` 会顺手 `cache[job_id] = job`，而那个 cache 就是这里的
        # `jobs`（同一个 dict 对象），命中内存时更不用说。
        job = load_job(job_id)
        if job and (job.get("conversationId") != request.conversationId or (job.get("projectId") or "") != (request.projectId or "")):
            raise HTTPException(status_code=409, detail="任务 ID 已被其他来源使用")
        if not job:
            validate_source = getattr(req.app.state, "validate_task_source", None)
            if validate_source:
                validate_source(request)
            ensure_slot()
            reserved = getattr(req.app.state, "reserved_job_slots", None)
            slot_key = (spec.jobs_key, job_id)
            if reserved is not None:
                reserved.add(slot_key)
            try:
                payload = request.model_dump()
                jobs[job_id] = spec.build_job(job_id, payload)
                if request.conversationId:
                    jobs[job_id].update(conversationId=request.conversationId, sourceType="conversation", sourceId=request.conversationId)
                elif request.projectId:
                    jobs[job_id].update(sourceType="project", sourceId=request.projectId)
                # [independent-review-High] 取消预约：用户在任务创建前就点了停止，DELETE 已按
                # jobId 记入 `reservations`。这里一旦建任务就先看有没有预约 —— 有则立即标记取消、
                # 不启动执行器，避免上游额度被消耗、结果写回一个无人轮询的任务。`reservations.pop`
                # 是同步操作，与下面的 `persist` / `create_task` 之间仍有 await，但本函数「check 与
                # act 之间无 await」的并发保证不受影响：此刻 `jobs[job_id]` 已写入，第二个并发 POST
                # 会因 `if not job` 不成立而走幂等分支，不会再进入这里。
                reservations = getattr(req.app.state, spec.cancel_reservations_key)
                if reservations.pop(job_id, None) is not None:
                    jobs[job_id].update(spec.cancel_update())
                try:
                    await persist(job_id)
                except BaseException as write_error:
                    # 写盘失败或协程被取消就不能留一个「看起来在跑」的任务在内存里
                    jobs.pop(job_id, None)
                    if isinstance(write_error, asyncio.CancelledError):
                        raise
                    logger.error(f"创建{spec.label}写盘失败 job={job_id}: {write_error}")
                    raise HTTPException(status_code=500, detail="保存任务失败")
                # 仅当任务仍处于 generating（未被预约取消）才启动执行器
                if jobs[job_id].get("status") == "generating":
                    if reserved is not None:
                        reserved.discard(slot_key)
                    tasks[job_id] = asyncio.create_task(run(job_id, request))
            finally:
                if reserved is not None:
                    reserved.discard(slot_key)
        return public(jobs[job_id])

    @router.get(f"{spec.jobs_path}/{{job_id}}")
    async def get_job(job_id: str, req: Request):
        job = getattr(req.app.state, spec.load_key)(job_id)
        if not job:
            raise HTTPException(status_code=404, detail=f"{spec.label}不存在")
        return getattr(req.app.state, spec.public_key)(job)

    @router.delete(f"{spec.jobs_path}/{{job_id}}")
    async def cancel_job(job_id: str, req: Request):
        tasks = getattr(req.app.state, spec.tasks_key)
        load_job = getattr(req.app.state, spec.load_key)
        persist = getattr(req.app.state, spec.persist_key)
        public = getattr(req.app.state, spec.public_key)
        reservations = getattr(req.app.state, spec.cancel_reservations_key)

        job = load_job(job_id)
        if not job:
            # [independent-review-High] 取消预约：任务尚未创建（典型场景是前端 POST 还在途中
            # 时用户点了停止）。这里不再返回 404 让前端「静默当作不存在」，而是把取消意图按
            # jobId 记下，等 `create_job` 建任务时立即取消。返回 202 表示「已受理预约」。
            # 既有的前端调用方（AgentPanel.cancelJobRequest / GenerationController.cancelGenerationJob）
            # 都用 `status !== 404` 判定「无需告警」，202 属 2xx 同样不告警，行为兼容。
            reservations[job_id] = time.time()
            return JSONResponse(
                status_code=202,
                content={"jobId": job_id, "status": "cancel_reserved"},
            )
        # [R-36] 终态保护必须在 `task.cancel()` **之前**，且必须提前 return：
        # `task.cancel()` 只是把 CancelledError 投递进目标任务，并不立刻执行 —— 目标任务
        # 要等本协程在下面的 `await persist(...)` 处让出，才跑到 `except asyncio.CancelledError`，
        # 而那条分支读的是 `jobs[job_id]["status"]`，也就是我们刚写进去的值。于是
        # status 一旦被改写成 cancelled 就没有回头路：取消一个已经 success / error 的任务，
        # 会让该分支读到被改写的 cancelled，把「已出结果」误判成「用户主动取消」，
        # 前端按 status 展示的图片/报错文案也随之被抹掉（等于结果凭空消失）。
        # 所以对终态任务这里直接返回当前 job：不投递取消、不落盘、不动 completedAt。
        # 其中 `cancelled` 在集合内 → 重复 DELETE 是幂等的，不会刷新 completedAt。
        if job.get("status") in TERMINAL_STATUSES:
            return public(job)
        # [R-36] 先取消任务、再写取消态，两步之间不能有 await —— 因果同上，顺序的意义
        # 是让那个 `except asyncio.CancelledError` 分支读到 `status == "cancelled"`
        # （main.py 的 run_agent_chat_job 2252-2257 行、run_generation_job 2622-2626 行），
        # 据此区分「用户主动取消」与「重启等被动中断」，后者只记 interruptedAt。
        # 反过来，「防止 run_* 的 finally 覆盖刚写入的取消态」这个理由并不成立 ——
        # run_* 的 finally 只在 status 已非 generating 时补 completedAt，并不重写 status。
        task = tasks.get(job_id)
        if task and not task.done():
            task.cancel()
        job.update(spec.cancel_update())
        try:
            await persist(job_id)
        except Exception as write_error:
            logger.error(f"取消{spec.label}写盘失败 job={job_id}: {write_error}")
            raise HTTPException(status_code=500, detail="保存取消状态失败")
        return public(job)

    return router
