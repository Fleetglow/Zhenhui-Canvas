"""Image generation routes"""

import logging
import time
from typing import Any, Dict

from fastapi import APIRouter, Request

from api.job_routes import JobRouteSpec, create_job_routes
from models import ImageGenerateRequest

router = APIRouter(prefix="/api/generate/image", tags=["generation"])
logger = logging.getLogger(__name__)


@router.post("")
async def generate_image(request: ImageGenerateRequest, req: Request):
    generate_image_result = req.app.state.generate_image_result
    logger.info(f"图片生成请求: platform={request.platformId}, model={request.model}, count={request.count}, size={request.width}x{request.height}")
    # Track immediate requests as well as queued jobs while they may hold references to local files.
    reservations = req.app.state.reserved_job_slots
    reservation = ("direct_generation", object())
    reservations.add(reservation)
    try:
        result = await generate_image_result(request)
        logger.info(f"图片生成成功: count={len(result.get('images', []))}")
        return result
    except Exception as error:
        logger.error(f"图片生成失败: {error}", exc_info=True)
        raise
    finally:
        reservations.discard(reservation)


# [R-36] job 三件套（create / get / cancel）改由工厂生成，实现见 api/job_routes.py。
# 这里只声明「生成任务」相对 Agent 任务的差异点。
def _build_generation_job(job_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "success": True,
        "jobId": job_id,
        "projectId": payload.get("projectId"),
        "status": "generating",
        "images": [],
        "upstreamTasks": {},
        "request": payload,
        "startedAt": time.time(),
    }


def _generation_cancel_update() -> Dict[str, Any]:
    # 与 Agent 任务的差别：生成任务额外把 success 置为 False
    return {"success": False, "status": "cancelled", "error": "任务已取消", "completedAt": time.time()}


def _generation_create_log(job_id: str, request: Any) -> str:
    # 逐字沿用重构前 create_generation_job 首行的日志文案 —— platform/model 是排查
    # 「建了任务但上游没出图」的唯一线索，抽到工厂时曾整条丢过一次。
    return f"创建图片生成任务: job_id={job_id}, platform={request.platformId}, model={request.model}"


router.include_router(
    create_job_routes(
        JobRouteSpec(
            jobs_path="/jobs",
            request_model=ImageGenerateRequest,
            jobs_key="generation_jobs",
            tasks_key="generation_tasks",
            load_key="load_generation_job",
            persist_key="persist_generation_job",
            run_key="run_generation_job",
            public_key="public_generation_job",
            cancel_reservations_key="generation_job_cancels",
            label="生成任务",
            invalid_id_detail="无效的生成任务 ID",
            build_job=_build_generation_job,
            cancel_update=_generation_cancel_update,
            create_log=_generation_create_log,
        ),
        tags=["generation"],
    )
)
