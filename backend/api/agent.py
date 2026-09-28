"""Agent 对话路由"""

import asyncio
import secrets
import time
from typing import Any, Dict

from fastapi import APIRouter, HTTPException, Request

from api.job_routes import JobRouteSpec, create_job_routes
from models import AgentChatRequest, AgentOperationRequest, AgentOperationResult, AgentQuestionAnswer
from services.agent_runtime import AgentToolDispatcher, MAX_AGENT_ROUNDS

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


@router.post("/chat")
async def agent_chat(request: AgentChatRequest, req: Request):
    request_agent_with_fallback = req.app.state.request_agent_with_fallback
    return await request_agent_with_fallback(request)


def _agent_job(job_id: str, context: dict, req: Request, status: str):
    job = req.app.state.load_agent_chat_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Agent 任务不存在")
    if job.get("request", {}).get("protocolVersion") != 3 or job.get("status") != status:
        raise HTTPException(status_code=409, detail="Agent 任务状态已变化，请刷新会话")
    if context.get("projectId") != job.get("projectId"):
        raise HTTPException(status_code=403, detail="画布与 Agent 任务项目不一致")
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
        if not job or job.get("request", {}).get("protocolVersion") != 3 or request.canvasContext.get("projectId") != job.get("projectId"):
            raise HTTPException(status_code=404, detail="Agent 任务不存在")
        pending = next((item for item in job.get("pendingOperations", []) if item["operationId"] == request.operationId), None)
        if not pending or pending.get("executionId") != request.executionId:
            raise HTTPException(status_code=409, detail="操作结果与授权不匹配")
        if pending["status"] == "reported":
            return {"ok": True, "status": job["status"]}
        if job.get("status") != "waiting_client":
            raise HTTPException(status_code=409, detail="Agent 任务状态已变化，请刷新会话")
        if pending["status"] != "executing":
            raise HTTPException(status_code=409, detail="操作未获授权")
        pending.update(status="reported", success=request.success, result=request.result)
        job.setdefault("toolHistory", []).append({"step": job["step"], "tool": pending["tool"], "args": pending["args"], "ok": request.success, "result": request.result, "at": time.time()})
        job["toolHistory"] = job["toolHistory"][-240:]
        job.setdefault("events", []).append({"type": "tool_completed" if request.success else "tool_failed", "tool": pending["tool"], "at": time.time()})
        job["events"] = job["events"][-240:]
        if all(item["status"] == "reported" for item in job["pendingOperations"]):
            if any(not item.get("success") and item["tool"] in {"generate_images", "run_image_generation", "retry_generation"} for item in job["pendingOperations"]):
                job.update(status="error", error="图片生成失败，请手动重试", completedAt=time.time())
                await req.app.state.persist_agent_chat_job(job_id)
            elif job.get("round", 0) < MAX_AGENT_ROUNDS:
                next_request = req.app.state.next_agent_request(job, request.canvasContext)
                job["status"] = "generating"
                await req.app.state.persist_agent_chat_job(job_id)
                req.app.state.agent_chat_tasks[job_id] = asyncio.create_task(req.app.state.run_agent_chat_job(job_id, next_request))
            else:
                job["status"] = "success"
                job["completedAt"] = time.time()
                await req.app.state.persist_agent_chat_job(job_id)
        else:
            await req.app.state.persist_agent_chat_job(job_id)
        return {"ok": True, "status": job["status"]}


@router.post("/chat/jobs/{job_id}/answer")
async def answer_agent_question(job_id: str, request: AgentQuestionAnswer, req: Request):
    async with req.app.state.agent_run_lock(job_id):
        job = _agent_job(job_id, request.canvasContext, req, "waiting_user")
        next_request = req.app.state.next_agent_request(job, request.canvasContext, request.answer)
        job["request"]["message"] = next_request.message
        job["round"] = 0
        job["status"] = "generating"
        job.setdefault("events", []).append({"type": "user_answer", "at": time.time()})
        await req.app.state.persist_agent_chat_job(job_id)
        req.app.state.agent_chat_tasks[job_id] = asyncio.create_task(req.app.state.run_agent_chat_job(job_id, next_request))
        return {"ok": True, "status": job["status"]}


# [R-36] job 三件套（create / get / cancel）改由工厂生成，实现见 api/job_routes.py。
# Agent 任务的初始字段比生成任务少（没有 success / images / upstreamTasks），
# 取消时也不置 success —— 这些差异就集中在这两个函数里。
def _build_agent_job(job_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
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
