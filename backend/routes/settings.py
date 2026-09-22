import asyncio
import json
import logging

from constants import SSE_IDLE_TIMEOUT, SSE_QUEUE_MAXSIZE
from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from models import AgentSettingsModel, ApiSettingsModel, GeneralSettingsModel

logger = logging.getLogger(__name__)


def build_router(config, runtime, settings_service, sse_service):
    router = APIRouter()

    @router.get("/api/settings/general")
    async def get_general_settings():
        # [P0-1] 不直接裸读 settings.json：损坏文件会在这里 500；交由 load_settings() 统一隔离回退。
        raw = {}
        if config.settings_file.exists():
            try:
                candidate = json.loads(config.settings_file.read_text(encoding="utf-8"))
                raw = candidate if isinstance(candidate, dict) else {}
            except (OSError, ValueError):
                logger.error("[P0-1] 读取 generalSettings 原文失败，交由 load_settings 隔离处理")
        return {"settings": settings_service.load_settings().get("generalSettings", dict(runtime.general_settings)), "initialized": isinstance(raw.get("generalSettings"), dict)}


    @router.put("/api/settings/general")
    async def update_general_settings(settings: GeneralSettingsModel, request: Request):
        current = settings_service.load_settings()
        general = settings.model_dump()
        current["generalSettings"] = general
        settings_service._write_settings(current)
        await sse_service.broadcast_general_settings(general, request.headers.get("X-Client-Id"))
        return general


    @router.get("/api/settings/general/stream")
    async def general_settings_stream(request: Request, clientId: str = ""):
        # [F-08] 先限流再建队列：超限直接 429，不要留下一个没人消费的队列
        sse_service._enforce_sse_limit(runtime.general_settings_subscribers, clientId)
        # ↑ 与下面的 add 之间**不得插入 await**：见 _enforce_sse_limit 的「原子性前提」
        queue = asyncio.Queue(maxsize=SSE_QUEUE_MAXSIZE)
        queue.client_id = clientId
        runtime.general_settings_subscribers.add(queue)

        async def event_generator():
            try:
                yield f"data: {json.dumps(settings_service.load_settings().get('generalSettings', dict(runtime.general_settings)), ensure_ascii=False, separators=(',', ':'))}\n\n"
                while not await request.is_disconnected():
                    # [P0-5] 加超时：断连后 queue.get() 永不返回，finally 不执行 → 每次刷新
                    # 泄漏一个挂起任务 + 常驻队列。超时后发心跳并回到循环顶部检查断连。
                    try:
                        message = await asyncio.wait_for(queue.get(), timeout=SSE_IDLE_TIMEOUT)
                    except asyncio.TimeoutError:
                        yield ": ping\n\n"
                        continue
                    yield f"data: {message}\n\n"
            finally:
                runtime.general_settings_subscribers.discard(queue)

        return StreamingResponse(event_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


    @router.get("/api/settings")
    async def get_settings():
        return settings_service.public_settings(settings_service.load_settings())


    @router.put("/api/settings")
    async def update_settings(settings: ApiSettingsModel):
        return settings_service.public_settings(settings_service.save_settings(settings))


    @router.get("/api/settings/agent")
    async def get_agent_settings():
        return settings_service.load_settings().get("agentSettings", {})


    @router.put("/api/settings/agent")
    async def update_agent_settings(settings: AgentSettingsModel):
        current = settings_service.load_settings()
        current["agentSettings"] = settings.model_dump() if hasattr(settings, "model_dump") else settings.dict()
        settings_service._write_settings(current)
        return current["agentSettings"]

    return router
