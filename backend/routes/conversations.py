"""Conversation API models stay local; existing project schemas are untouched."""
import json
import math
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_CONVERSATION_BYTES = 16 * 1024 * 1024
MAX_RECORD_BYTES = 2 * 1024 * 1024
MAX_CONTENT_LENGTH = 1024 * 1024
Title = Annotated[str, Field(strict=True, max_length=200)]
JobId = Annotated[str, Field(strict=True, min_length=1, max_length=128)]


def _check_content(value, depth=0):
    if depth > 32:
        raise ValueError("会话内容嵌套超过 32 层")
    if isinstance(value, str):
        if len(value) > MAX_CONTENT_LENGTH:
            raise ValueError("单段会话内容超过 1 Mi 字符上限")
    elif isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str) or len(key) > 256:
                raise ValueError("会话字段名称超过上限或类型无效")
            _check_content(item, depth + 1)
    elif isinstance(value, list):
        if len(value) > 20000:
            raise ValueError("嵌套会话列表超过 20000 条上限")
        for item in value:
            _check_content(item, depth + 1)
    elif isinstance(value, float) and not math.isfinite(value):
        raise ValueError("会话内容不能包含非有限数字")
    elif value is not None and not isinstance(value, (bool, int, float)):
        raise ValueError("会话内容必须为 JSON 值")


class ConversationCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: Title = "未命名对话"


class ConversationSaveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # Missing revision reaches the service and returns 409 rather than bypassing CAS.
    revision: int | None = Field(default=None, ge=0)
    title: Title = "未命名对话"
    pinned: bool = False
    messages: list[dict[str, Any]] = Field(default_factory=list, max_length=10000)
    generationLogs: list[dict[str, Any]] = Field(default_factory=list, max_length=10000)
    attachments: list[dict[str, Any]] = Field(default_factory=list, max_length=256)
    jobIds: list[JobId] = Field(default_factory=list, max_length=20000)
    dismissedJobIds: list[JobId] = Field(default_factory=list, max_length=20000)
    mode: Literal["image", "agent"] = "image"
    draft: dict[str, Any] = Field(default_factory=dict)
    # Accept a complete GET response; immutable metadata is ignored by the service.
    id: Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")] | None = None
    createdAt: Annotated[str, Field(max_length=64)] | None = None
    updatedAt: Annotated[str, Field(max_length=64)] | None = None
    pinnedAt: Annotated[float, Field(ge=0, allow_inf_nan=False)] | None = None
    pending: bool | None = None

    @field_validator("messages", "generationLogs", "attachments")
    @classmethod
    def record_limits(cls, records):
        for record in records:
            _check_content(record)
            if len(json.dumps(record, ensure_ascii=False, allow_nan=False).encode("utf-8")) > MAX_RECORD_BYTES:
                raise ValueError("单条会话记录超过 2 MiB 上限")
        return records

    @model_validator(mode="after")
    def content_limits(self):
        payload = self.model_dump(exclude_unset=True)
        _check_content(payload)
        if len(json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")) > MAX_CONVERSATION_BYTES:
            raise ValueError("会话保存请求超过 16 MiB 上限")
        return self


def build_router(conversations_service, runtime):
    router = APIRouter()

    # Sync handlers run filesystem work in FastAPI's worker pool.
    @router.get("/api/conversations")
    def list_conversations(search: str = Query(default="", max_length=200)):
        return conversations_service.list(search)

    @router.post("/api/conversations")
    def create_conversation(request: ConversationCreateRequest):
        return conversations_service.create(request.title, pending=True)

    @router.get("/api/conversations/{conversation_id}")
    def get_conversation(conversation_id: str):
        return conversations_service.require(conversation_id)

    @router.put("/api/conversations/{conversation_id}")
    def save_conversation(conversation_id: str, request: ConversationSaveRequest):
        return conversations_service.save(conversation_id, request.model_dump(exclude_unset=True))

    @router.delete("/api/conversations/{conversation_id}")
    async def delete_conversation(conversation_id: str):
        # No await between checking runtime jobs and hiding the snapshot: job creation
        # validates its source and registers in memory on this same event loop.
        return conversations_service.delete(conversation_id, runtime)

    return router
