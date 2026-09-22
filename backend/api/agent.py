"""Agent 对话路由"""

import time
from typing import Any, Dict

from fastapi import APIRouter, Request

from api.job_routes import JobRouteSpec, create_job_routes
from models import AgentChatRequest

router = APIRouter(prefix="/api/agent", tags=["agent"])


@router.post("/chat")
async def agent_chat(request: AgentChatRequest, req: Request):
    request_agent_with_fallback = req.app.state.request_agent_with_fallback
    return await request_agent_with_fallback(request)


# [R-36] job 三件套（create / get / cancel）改由工厂生成，实现见 api/job_routes.py。
# Agent 任务的初始字段比生成任务少（没有 success / images / upstreamTasks），
# 取消时也不置 success —— 这些差异就集中在这两个函数里。
def _build_agent_job(job_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "jobId": job_id,
        "projectId": payload.get("projectId"),
        "status": "generating",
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
