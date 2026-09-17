"""Image generation routes"""
from fastapi import APIRouter, HTTPException, Request
from models import ImageGenerateRequest
import asyncio
import logging
import re
import time

router = APIRouter(prefix="/api/generate/image", tags=["generation"])
logger = logging.getLogger(__name__)

@router.post("")
async def generate_image(request: ImageGenerateRequest, req: Request):
    generate_image_result = req.app.state.generate_image_result
    logger.info(f"图片生成请求: platform={request.platformId}, model={request.model}, count={request.count}, size={request.width}x{request.height}")
    try:
        result = await generate_image_result(request)
        logger.info(f"图片生成成功: count={len(result.get('images', []))}")
        return result
    except Exception as error:
        logger.error(f"图片生成失败: {error}", exc_info=True)
        raise

@router.post("/jobs/{job_id}")
async def create_generation_job(job_id: str, request: ImageGenerateRequest, req: Request):
    if not re.fullmatch(r"[a-zA-Z0-9-]{8,80}", job_id):
        raise HTTPException(status_code=400, detail="无效的生成任务 ID")
    logger.info(f"创建图片生成任务: job_id={job_id}, platform={request.platformId}, model={request.model}")
    generation_jobs = req.app.state.generation_jobs
    generation_tasks = req.app.state.generation_tasks
    persist_generation_job = req.app.state.persist_generation_job
    run_generation_job = req.app.state.run_generation_job
    public_generation_job = req.app.state.public_generation_job
    cleanup_generation_jobs = req.app.state.cleanup_generation_jobs
    load_generation_job = req.app.state.load_generation_job
    ensure_job_slot = req.app.state.ensure_job_slot
    cleanup_generation_jobs()
    job = load_generation_job(job_id)
    if not job:
        ensure_job_slot()
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        generation_jobs[job_id] = {
            "success": True,
            "jobId": job_id,
            "projectId": request.projectId,
            "status": "generating",
            "images": [],
            "upstreamTasks": {},
            "request": payload,
            "startedAt": time.time(),
        }
        try:
            persist_generation_job(job_id)
        except Exception as write_error:
            generation_jobs.pop(job_id, None)
            logger.error(f"创建任务写盘失败 job={job_id}: {write_error}")
            raise HTTPException(status_code=500, detail="保存任务失败")
        generation_tasks[job_id] = asyncio.create_task(run_generation_job(job_id, request))
    return public_generation_job(generation_jobs[job_id])

@router.get("/jobs/{job_id}")
async def get_generation_job(job_id: str, req: Request):
    public_generation_job = req.app.state.public_generation_job
    cleanup_generation_jobs = req.app.state.cleanup_generation_jobs
    load_generation_job = req.app.state.load_generation_job
    cleanup_generation_jobs()
    job = load_generation_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="生成任务不存在")
    return public_generation_job(job)

@router.delete("/jobs/{job_id}")
async def cancel_generation_job(job_id: str, req: Request):
    generation_tasks = req.app.state.generation_tasks
    persist_generation_job = req.app.state.persist_generation_job
    public_generation_job = req.app.state.public_generation_job
    load_generation_job = req.app.state.load_generation_job
    job = load_generation_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="生成任务不存在")
    task = generation_tasks.get(job_id)
    if task:
        task.cancel()
    job.update({"success": False, "status": "cancelled", "error": "任务已取消", "completedAt": time.time()})
    try:
        persist_generation_job(job_id)
    except Exception as write_error:
        logger.error(f"取消任务写盘失败 job={job_id}: {write_error}")
        raise HTTPException(status_code=500, detail="保存取消状态失败")
    return public_generation_job(job)
