import asyncio
import json
import logging
import time

from constants import SSE_IDLE_TIMEOUT, SSE_QUEUE_MAXSIZE
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from models import AgentSettingsModel, ApiSettingsModel, GeneralSettingsModel
from models.schemas import ModelPreferencesUpdate, SupplierSettingsUpdate

logger = logging.getLogger(__name__)


def build_router(config, runtime, settings_service, sse_service):
    router = APIRouter()
    revision = time.time_ns()

    def general_snapshot(settings, initialized):
        return {"settings": settings, "initialized": initialized, "revision": str(revision)}

    def read_general_snapshot():
        # [P0-1] 不直接裸读 settings.json：损坏文件会在这里 500；交由 load_settings() 统一隔离回退。
        raw = {}
        if config.settings_file.exists():
            try:
                candidate = json.loads(config.settings_file.read_text(encoding="utf-8"))
                raw = candidate if isinstance(candidate, dict) else {}
            except (OSError, ValueError):
                logger.error("[P0-1] 读取 generalSettings 原文失败，交由 load_settings 隔离处理")
        return general_snapshot(settings_service.load_settings().get("generalSettings", dict(runtime.general_settings)), isinstance(raw.get("generalSettings"), dict))

    @router.get("/api/settings/general")
    async def get_general_settings():
        return read_general_snapshot()

    @router.put("/api/settings/general")
    async def update_general_settings(settings: GeneralSettingsModel, request: Request, response: Response):
        nonlocal revision
        current = settings_service.load_settings()
        general = {**current.get("generalSettings", runtime.general_settings), **settings.model_dump(exclude_unset=True)}
        current["generalSettings"] = general
        settings_service._write_settings(current)
        revision = max(revision + 1, time.time_ns())
        response.headers["X-Settings-Revision"] = str(revision)
        await sse_service.broadcast_general_settings(general_snapshot(general, True), request.headers.get("X-Client-Id"))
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
                yield f"data: {json.dumps(read_general_snapshot(), ensure_ascii=False, separators=(',', ':'))}\n\n"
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

    @router.patch("/api/settings/platforms")
    async def update_supplier_settings(update: SupplierSettingsUpdate):
        current = settings_service.load_settings()
        platforms = {platform["id"]: platform for platform in current["platforms"]}
        if update.platform is not None:
            platform_id = update.platform.get("id")
            if not isinstance(platform_id, str) or not platform_id:
                raise HTTPException(400, "平台缺少编号")
            platforms[platform_id] = update.platform
        if update.deleteId is not None:
            platforms.pop(update.deleteId, None)
        if update.order is not None:
            order = dict.fromkeys(update.order + list(platforms))
            platforms = {key: platforms[key] for key in order if key in platforms}
        current["platforms"] = list(platforms.values())
        return settings_service.public_settings(settings_service.save_settings(current))

    @router.patch("/api/settings/model-preferences")
    async def update_model_preferences(update: ModelPreferencesUpdate):
        current = settings_service.load_settings()
        preferences = current["modelPreferences"]
        for kind in ("image", "text"):
            fields = update.modelPreferences.get(kind)
            if isinstance(fields, dict):
                preferences[kind].update(fields)
        if "priority" in update.modelPreferences:
            preferences["priority"] = update.modelPreferences["priority"]
        current["modelPreferences"] = settings_service.normalize_model_preferences(preferences, current["platforms"])
        settings_service._write_settings(current)
        return settings_service.public_settings(current)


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
