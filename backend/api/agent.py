"""Agent 对话路由"""
from fastapi import APIRouter, HTTPException, Request
from models import AgentChatRequest
import asyncio
import logging
import re
import time

router = APIRouter(prefix="/api/agent", tags=["agent"])
logger = logging.getLogger(__name__)

@router.post("/chat")
async def agent_chat(request: AgentChatRequest, req: Request):
    request_agent_with_fallback = req.app.state.request_agent_with_fallback
    return await request_agent_with_fallback(request)

@router.post("/chat/jobs/{job_id}")
async def create_agent_chat_job(job_id: str, request: AgentChatRequest, req: Request):
    agent_chat_jobs = req.app.state.agent_chat_jobs
    agent_chat_tasks = req.app.state.agent_chat_tasks
    load_agent_chat_job = req.app.state.load_agent_chat_job
    ensure_job_slot = req.app.state.ensure_job_slot
    persist_agent_chat_job = req.app.state.persist_agent_chat_job
    run_agent_chat_job = req.app.state.run_agent_chat_job
    public_agent_chat_job = req.app.state.public_agent_chat_job
    if not re.fullmatch(r"[a-zA-Z0-9-]{8,80}", job_id):
        raise HTTPException(status_code=400, detail="无效的 Agent 任务 ID")
    job = load_agent_chat_job(job_id)
    if not job:
        ensure_job_slot()
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        agent_chat_jobs[job_id] = {
            "jobId": job_id,
            "projectId": request.projectId,
            "status": "generating",
            "request": payload,
            "startedAt": time.time(),
        }
        try:
            persist_agent_chat_job(job_id)
        except Exception as write_error:
            agent_chat_jobs.pop(job_id, None)
            logger.error(f"创建 Agent 任务写盘失败 job={job_id}: {write_error}")
            raise HTTPException(status_code=500, detail="保存任务失败")
        agent_chat_tasks[job_id] = asyncio.create_task(run_agent_chat_job(job_id, request))
    return public_agent_chat_job(agent_chat_jobs[job_id])

@router.get("/chat/jobs/{job_id}")
async def get_agent_chat_job(job_id: str, req: Request):
    load_agent_chat_job = req.app.state.load_agent_chat_job
    public_agent_chat_job = req.app.state.public_agent_chat_job
    job = load_agent_chat_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Agent 任务不存在")
    return public_agent_chat_job(job)

@router.delete("/chat/jobs/{job_id}")
async def cancel_agent_chat_job(job_id: str, req: Request):
    agent_chat_tasks = req.app.state.agent_chat_tasks
    load_agent_chat_job = req.app.state.load_agent_chat_job
    persist_agent_chat_job = req.app.state.persist_agent_chat_job
    public_agent_chat_job = req.app.state.public_agent_chat_job
    job = load_agent_chat_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Agent 任务不存在")
    job.update({"status": "cancelled", "error": "任务已取消", "completedAt": time.time()})
    task = agent_chat_tasks.get(job_id)
    if task:
        task.cancel()
    try:
        persist_agent_chat_job(job_id)
    except Exception as write_error:
        logger.error(f"取消 Agent 任务写盘失败 job={job_id}: {write_error}")
        raise HTTPException(status_code=500, detail="保存取消状态失败")
    return public_agent_chat_job(job)
