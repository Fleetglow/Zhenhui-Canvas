"""资源管理路由"""
from fastapi import APIRouter, File, Form, UploadFile, HTTPException, Request
from pathlib import Path
from typing import Optional
import re
import uuid

router = APIRouter(prefix="/api", tags=["assets"])

@router.post("/assets")
async def save_asset(
    req: Request,
    file: UploadFile = File(...),
    name: str = Form(...),
    kind: str = Form(...),
    projectId: Optional[str] = Form(None)
):
    ASSET_TYPES = req.app.state.ASSET_TYPES
    read_upload_limited = req.app.state.read_upload_limited
    sniff_image_mime = req.app.state.sniff_image_mime
    IMAGE_MIME_EXTENSIONS = req.app.state.IMAGE_MIME_EXTENSIONS
    asset_path = req.app.state.asset_path
    _require_indexed_project = req.app.state._require_indexed_project
    if projectId:
        _require_indexed_project(projectId)
    if kind not in ASSET_TYPES:
        raise HTTPException(status_code=400, detail="无效的图片资源类型")
    content = await read_upload_limited(file)
    mime = sniff_image_mime(content, file.content_type)
    if not mime:
        raise HTTPException(status_code=400, detail="不支持的图片格式")
    extension = IMAGE_MIME_EXTENSIONS[mime]
    stem = re.sub(r"[^a-zA-Z0-9_-]+", "-", Path(name).stem).strip("-")[:40] or kind
    filename = f"{stem}-{uuid.uuid4().hex[:12]}.{extension}"
    target = asset_path(kind, filename, projectId)
    # [P0-4] 复用统一原子写（唯一 tmp 名），不再用固定 .tmp 与并发写互相踩踏
    req.app.state.atomic_write_bytes(target, content)
    url = f"/api/projects/{projectId}/assets/{kind}/{filename}" if projectId else f"/api/assets/{kind}/{filename}"
    return {"url": url, "filename": filename}

@router.get("/assets/{kind}/{filename}")
async def get_asset(kind: str, filename: str, req: Request):
    asset_path = req.app.state.asset_path
    asset_file_response = req.app.state.asset_file_response
    _read_index = req.app.state._read_index
    target = asset_path(kind, filename)
    if not target.is_file():
        active_project_id = _read_index().get("activeProjectId")
        if active_project_id:
            target = asset_path(kind, filename, active_project_id)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="图片资源不存在")
    # [R-10] 非图片类型强制下载（未知扩展名不再只靠 octet-stream 兜底）
    return asset_file_response(target, filename)

@router.get("/assets/{kind}/{filename}/thumbnail")
async def get_asset_thumbnail(kind: str, filename: str, req: Request, edge: int = 512):
    target = req.app.state.asset_path(kind, filename)
    return await req.app.state.thumbnails.response(target, edge, req.headers.get("if-none-match"))


@router.delete("/assets/{kind}/{filename}")
async def delete_asset(kind: str, filename: str, req: Request):
    asset_path = req.app.state.asset_path
    _read_index = req.app.state._read_index
    target = asset_path(kind, filename)
    if not target.is_file():
        active_project_id = _read_index().get("activeProjectId")
        if active_project_id:
            target = asset_path(kind, filename, active_project_id)
    if target.is_file():
        identity = target.resolve()
        target.unlink()
        await req.app.state.thumbnails.invalidate(identity)
    return {"success": True}
