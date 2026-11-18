"""Agent 对话路由"""

import asyncio
import hashlib
from copy import deepcopy
import secrets
import time
from typing import Any, Dict

from fastapi import APIRouter, HTTPException, Request

from api.job_routes import JobRouteSpec, create_job_routes
from models import AgentChatRequest, AgentOperationRequest, AgentOperationResult, AgentQuestionAnswer
from services.agent_runtime import AgentToolDispatcher, MAX_AGENT_ROUNDS, scope_agent_request
from utils import mask_secrets

router = APIRouter(prefix="/api/agent", tags=["agent"])


_OPERATION_LABELS = {
    "generate_images": "图片生成",
    "send_images_to_canvas": "发送图片到画布",
    "create_node": "创建节点",
    "update_node": "修改节点",
    "delete_nodes": "删除节点",
    "move_nodes": "移动节点",
}


def _operation_label(tool: str) -> str:
    return _OPERATION_LABELS.get(tool, tool)


_IMAGE_GENERATION_TOOLS = {"generate_images", "run_image_generation", "retry_generation"}
_IMAGE_GENERATION_FALLBACK_ERROR = "图片生成失败，请手动重试"
_IMAGE_GENERATION_ERROR_LIMIT = 1000


def _image_generation_error(request: Any) -> str:
    """生图失败原因：取本次回报的 result.error。

    - result.error 存在且为字符串 → 脱敏（mask_secrets）+ 截断（1000 字符）后使用，
      与 backend/services/common.py 的 _job_error_text 口径一致（该字段会落盘并回给前端）；
    - result 无 error、或 error 非字符串（如数字）→ 回退原固定文案，**绝不抛异常**。
    """
    result = getattr(request, "result", None)
    error = result.get("error") if isinstance(result, dict) else None
    if not isinstance(error, str) or not error.strip():
        return _IMAGE_GENERATION_FALLBACK_ERROR
    try:
        return mask_secrets(error)[:_IMAGE_GENERATION_ERROR_LIMIT]
    except Exception:  # noqa: BLE001 - 脱敏失败也不能让回执接口 500
        return _IMAGE_GENERATION_FALLBACK_ERROR


@router.get("/skills")
async def agent_skills(req: Request):
    return await asyncio.to_thread(req.app.state.list_agent_skills)


@router.post("/chat")
async def agent_chat(request: AgentChatRequest, req: Request):
    if request.conversationId:
        req.app.state.validate_task_source(request)
    request_agent_with_fallback = req.app.state.request_agent_with_fallback
    return await request_agent_with_fallback(request)


def _matches_source(job: dict, context: dict):
    if job.get("conversationId"):
        return context.get("conversationId") == job["conversationId"] and not context.get("projectId") and not context.get("nodes")
    return context.get("projectId") == job.get("projectId") and not context.get("conversationId")


def _agent_job(job_id: str, context: dict, req: Request, status: str):
    job = req.app.state.load_agent_chat_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Agent 任务不存在")
    if job.get("request", {}).get("protocolVersion") != 3 or job.get("status") != status:
        raise HTTPException(status_code=409, detail="Agent 任务状态已变化，请刷新会话")
    if not _matches_source(job, context):
        raise HTTPException(status_code=403, detail="当前来源与 Agent 任务所属来源不一致")
    return job


@router.post("/chat/jobs/{job_id}/operations")
async def authorize_agent_operation(job_id: str, request: AgentOperationRequest, req: Request):
    """只授权当前轮操作；连续生图可逐条授权后同时执行。"""
    async with req.app.state.agent_run_lock(job_id):
        job = _agent_job(job_id, request.canvasContext, req, "waiting_client")
        operations = job["pendingOperations"]
        index = next((index for index, item in enumerate(operations) if item["operationId"] == request.operationId), -1)
        pending = operations[index] if index >= 0 else None
        if not pending:
            raise HTTPException(status_code=409, detail=f"未找到待授权操作（ID：{request.operationId}），任务可能已过期或已处理")
        if pending["status"] != "pending":
            status = pending["status"]
            if status == "executing":
                detail = f"{_operation_label(pending['tool'])}已经授权，正在等待执行结果，请勿重复提交"
            elif status == "reported":
                detail = f"{_operation_label(pending['tool'])}结果已经回报，请勿重复执行"
            else:
                detail = f"{_operation_label(pending['tool'])}当前状态为 {status}，无法再次授权"
            raise HTTPException(status_code=409, detail=detail)
        blocker = next((item for item in operations[:index] if item["status"] != "reported" and not (
            pending["tool"] == item["tool"] == "generate_images" and item["status"] == "executing"
        )), None)
        if blocker:
            state = "正在执行并等待结果" if blocker["status"] == "executing" else "尚未执行"
            raise HTTPException(
                status_code=409,
                detail=f"请先完成前一项 {_operation_label(blocker['tool'])}（{state}），再执行 {_operation_label(pending['tool'])}",
            )
        check = AgentToolDispatcher(request.canvasContext).dispatch(
            pending["tool"], pending["args"], approved=request.approved,
        )
        if not check.get("ok"):
            raise HTTPException(status_code=409, detail=check.get("error", {}).get("message", "操作未通过校验"))
        pending.update(status="executing", executionId=secrets.token_urlsafe(18), approved=request.approved)
        job.setdefault("events", []).append({"type": "tool_authorized", "tool": pending["tool"], "at": time.time()})
        job["events"] = job["events"][-240:]
        await req.app.state.persist_agent_chat_job(job_id)
        if job.get("status") != "waiting_client":
            raise HTTPException(status_code=409, detail="Agent 任务已停止")
        return {"ok": True, "operation": check["operation"], "executionId": pending["executionId"]}


@router.post("/chat/jobs/{job_id}/operations/result")
async def report_agent_operation(job_id: str, request: AgentOperationResult, req: Request):
    async with req.app.state.agent_run_lock(job_id):
        job = req.app.state.load_agent_chat_job(job_id)
        if not job or job.get("request", {}).get("protocolVersion") != 3 or not _matches_source(job, request.canvasContext):
            raise HTTPException(status_code=404, detail="Agent 任务不存在")
        # 独立于 pendingOperations：下一轮会替换操作列表，但已落盘的回执仍可只读确认。
        # 内部确认记录只保留 executionId 摘要，不保存原授权令牌。
        execution_hash = hashlib.sha256(request.executionId.encode()).hexdigest()
        receipts = job.get("confirmedReceipts", [])
        receipt = next((item for item in receipts if item["operationId"] == request.operationId), None)
        if receipt is not None:
            if receipt["projectId"] != job["projectId"] or receipt["jobId"] != job_id or receipt["executionHash"] != execution_hash:
                raise HTTPException(status_code=409, detail="操作结果与授权不匹配")
            if receipt["success"] != request.success or receipt["result"] != request.result:
                raise HTTPException(status_code=409, detail="操作结果与已回报结果冲突")
            return {"ok": True, "status": job["status"]}
        pending = next((item for item in job.get("pendingOperations", []) if item["operationId"] == request.operationId), None)
        if not pending or pending.get("executionId") != request.executionId:
            raise HTTPException(status_code=409, detail="操作结果与授权不匹配")
        if pending["status"] == "reported":
            if pending.get("success") != request.success or pending.get("result") != request.result:
                raise HTTPException(status_code=409, detail="操作结果与已回报结果冲突")
            if job.get("status") not in {"waiting_client", "generating", "success", "error"}:
                raise HTTPException(status_code=409, detail="Agent 任务状态已变化，请刷新会话")
        else:
            if job.get("status") != "waiting_client":
                raise HTTPException(status_code=409, detail="Agent 任务状态已变化，请刷新会话")
            if pending["status"] != "executing":
                raise HTTPException(status_code=409, detail="操作未获授权")
            pending.update(status="reported", success=request.success, result=request.result)
            job.setdefault("toolHistory", []).append({"step": job["step"], "phase": "execution", "operationId": request.operationId,
                "tool": pending["tool"], "args": pending["args"], "ok": request.success, "result": request.result, "at": time.time()})
            job["toolHistory"] = job["toolHistory"][-240:]
            job.setdefault("events", []).append({"type": "tool_completed" if request.success else "tool_failed", "tool": pending["tool"], "at": time.time()})
            job["events"] = job["events"][-240:]
        # Only successful, authorized creation receipts may extend frozen read IDs.
        scope = job.get("readScope") or job.get("request", {}).get("readScope")
        if scope and request.success and pending["tool"] in {"create_node", "duplicate_nodes", "send_images_to_canvas"}:
            values = request.result.get("nodeIds", [])
            values = values if isinstance(values, list) else []
            if request.result.get("nodeId") is not None:
                values = [*values, request.result["nodeId"]]
            present = {node.get("id") for node in request.canvasContext.get("nodes", []) if isinstance(node, dict)}
            added = [value for value in values if isinstance(value, int) and not isinstance(value, bool) and value in present]
            job["readScope"] = {**scope, "allowedNodeIds": list(dict.fromkeys([*scope["allowedNodeIds"], *added]))}
        operations = job["pendingOperations"]
        # Record each real receipt even when this is the terminal round (no continuation).
        ledger = list(job.get("toolContext", []))
        entry = next((item for item in ledger if item.get("step") == job["step"]), None)
        if entry is None:
            previous = job.get("result", {})
            entry = {"step": job["step"], "reply": previous.get("reply", ""),
                     "operations": previous.get("operations", []), "toolResults": previous.get("toolResults", [])}
            ledger.append(entry)
        receipt_result = {"operationId": request.operationId, "tool": pending["tool"],
                          "success": request.success, "result": deepcopy(request.result)}
        updated = {**entry, "toolResults": [*[item for item in entry.get("toolResults", [])
                    if item.get("operationId") != request.operationId], receipt_result]}
        job["toolContext"] = [updated if item.get("step") == job["step"] else item for item in ledger]
        next_request = None
        if job.get("status") == "waiting_client" and all(item["status"] == "reported" for item in operations):
            if any(not item.get("success") and item["tool"] in _IMAGE_GENERATION_TOOLS for item in operations):
                job.update(status="error", error=_image_generation_error(request), completedAt=time.time())
            elif job.get("round", 0) < MAX_AGENT_ROUNDS:
                next_request = req.app.state.next_agent_request(job, request.canvasContext)
                job["status"] = "generating"
            else:
                job["status"] = "success"
                job["completedAt"] = time.time()
        if job.get("status") == "generating" and all(item["status"] == "reported" for item in operations):
            task = req.app.state.agent_chat_tasks.get(job_id)
            # 旧轮任务可能仍在 finally 写盘，不能把它当成本轮已安排的续跑。
            if task is not None and not task.done() and getattr(task, "_agent_receipt_operations", None) is operations:
                next_request = None
            elif next_request is None:
                next_request = req.app.state.next_agent_request(job, request.canvasContext)
        # reported 也必须补落盘；上次写盘失败不能被一次空成功掩盖。
        # Copy-on-write：旧快照可被写盘线程安全消费，确认记录随 job 一起持久化。
        # 失败时撤回确认记录；pending 的 reported 状态仍走上面的补落盘/续跑恢复。
        job["confirmedReceipts"] = [*receipts, {
            "projectId": job["projectId"], "jobId": job_id,
            "operationId": request.operationId, "executionHash": execution_hash,
            "success": request.success, "result": deepcopy(request.result),
        }]
        try:
            await req.app.state.persist_agent_chat_job(job_id)
        except (Exception, asyncio.CancelledError):
            if receipts:
                job["confirmedReceipts"] = receipts
            else:
                job.pop("confirmedReceipts", None)
            raise
        if next_request is not None and job.get("status") == "generating":
            task = asyncio.create_task(req.app.state.run_agent_chat_job(job_id, next_request))
            task._agent_receipt_operations = operations
            req.app.state.agent_chat_tasks[job_id] = task
        return {"ok": True, "status": job["status"]}


@router.post("/chat/jobs/{job_id}/answer")
async def answer_agent_question(job_id: str, request: AgentQuestionAnswer, req: Request):
    async with req.app.state.agent_run_lock(job_id):
        job = _agent_job(job_id, request.canvasContext, req, "waiting_user")
        question = next((operation for operation in job.get("result", {}).get("operations", [])
                         if operation.get("tool") == "ask_user"), {})
        reply = job.get("result", {}).get("reply", "")
        # next_agent_request also replaces readScope/toolContext; rollback starts before it.
        fields = ("readScope", "toolContext", "round", "status", "events")
        before = {key: deepcopy(job[key]) for key in fields if key in job}
        try:
            next_request = req.app.state.next_agent_request(job, request.canvasContext, request.answer)
            job["round"] = 0
            job["status"] = "generating"
            job["events"] = [*job.get("events", []), {"type": "user_answer", "at": time.time(),
                "step": job.get("step", 0), "questionId": question.get("operationId", ""),
                "question": question.get("args", {}), "content": reply, "answer": request.answer}]
            await req.app.state.persist_agent_chat_job(job_id)
        except (Exception, asyncio.CancelledError):
            for key in fields:
                # DELETE can cancel while persistence yields; never revive a stopped job.
                if key == "status" and job.get("status") == "cancelled":
                    continue
                if key in before:
                    job[key] = before[key]
                else:
                    job.pop(key, None)
            raise
        if job.get("status") == "generating":
            req.app.state.agent_chat_tasks[job_id] = asyncio.create_task(req.app.state.run_agent_chat_job(job_id, next_request))
        return {"ok": True, "status": job["status"]}


# [R-36] job 三件套（create / get / cancel）改由工厂生成，实现见 api/job_routes.py。
# Agent 任务的初始字段比生成任务少（没有 success / images / upstreamTasks），
# 取消时也不置 success —— 这些差异就集中在这两个函数里。
def _build_agent_job(job_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    payload = scope_agent_request(AgentChatRequest.model_validate(payload)).model_dump()
    return {
        "jobId": job_id,
        "runId": job_id,
        "projectId": payload.get("projectId"),
        "sessionId": payload.get("sessionId", ""),
        "status": "generating",
        "step": 0,
        "lastStep": 0,
        "events": [],
        "toolHistory": [],
        "pendingOperations": [],
        "request": payload,
        "readScope": payload["readScope"],
        "toolContext": payload["toolContext"],
        "startedAt": time.time(),
    }


def _agent_cancel_update() -> Dict[str, Any]:
    return {"status": "cancelled", "error": "任务已取消", "completedAt": time.time()}


def _agent_create_log(job_id: str, request: Any) -> str:
    # 重构前 Agent 侧没有创建日志（生成侧有），这里补一条最小记录：
    # 「任务已建但从未执行」这类问题只靠 500 日志定位不到。
    return f"创建 Agent 任务: job_id={job_id}, model={request.model}"


router.include_router(
    create_job_routes(
        JobRouteSpec(
            jobs_path="/chat/jobs",
            request_model=AgentChatRequest,
            jobs_key="agent_chat_jobs",
            tasks_key="agent_chat_tasks",
            load_key="load_agent_chat_job",
            persist_key="persist_agent_chat_job",
            run_key="run_agent_chat_job",
            public_key="public_agent_chat_job",
            cancel_reservations_key="agent_chat_job_cancels",
            label="Agent 任务",
            # 逐字沿用重构前的文案（"无效的 Agent 任务 ID"）：label 拼不出来中间那个空格
            invalid_id_detail="无效的 Agent 任务 ID",
            build_job=_build_agent_job,
            cancel_update=_agent_cancel_update,
            create_log=_agent_create_log,
        ),
        tags=["agent"],
    )
)
