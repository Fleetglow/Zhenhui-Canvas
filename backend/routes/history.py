"""Lightweight history queries and independent favorite flags."""

import asyncio
from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field, StrictBool


class HistoryFavoriteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    favorite: StrictBool


class HistoryDeleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ids: list[str] = Field(min_length=1, max_length=1000)


def build_router(history_service, assets_service=None):
    router = APIRouter()

    @router.get("/api/history")
    async def query_history(
        cursor: str = "",
        limit: int = Query(default=60, ge=1, le=100),
        search: str = Query(default=""),
        sort: Literal["newest", "oldest"] = "newest",
        favorites: bool = False,
    ):
        return await asyncio.to_thread(
            history_service.query,
            cursor=cursor, limit=limit, search=search, sort=sort, favorites=favorites,
        )

    @router.delete("/api/history")
    async def delete_history(request: HistoryDeleteRequest):
        return await asyncio.to_thread(
            history_service.delete, request.ids, True, assets_service,
        )

    @router.put("/api/history/{item_id}/favorite")
    async def set_favorite(item_id: str, request: HistoryFavoriteRequest):
        return await asyncio.to_thread(history_service.set_favorite, item_id, request.favorite)

    return router
