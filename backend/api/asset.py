"""资源管理路由"""
from fastapi import APIRouter, File, Form, UploadFile, HTTPException, Request
from fastapi.responses import FileResponse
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
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp")
    temporary.write_bytes(content)
    temporary.replace(target)
    url = f"/api/projects/{projectId}/assets/{kind}/{filename}" if projectId else f"/api/assets/{kind}/{filename}"
    return {"url": url, "filename": filename}

@router.get("/assets/{kind}/{filename}")
async def get_asset(kind: str, filename: str, req: Request):
    asset_path = req.app.state.asset_path
    image_media_type = req.app.state.image_media_type
    _read_index = req.app.state._read_index
    target = asset_path(kind, filename)
    if not target.is_file():
        active_project_id = _read_index().get("activeProjectId")
        if active_project_id:
            target = asset_path(kind, filename, active_project_id)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="图片资源不存在")
    return FileResponse(target, media_type=image_media_type(filename))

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
        target.unlink()
    return {"success": True}
