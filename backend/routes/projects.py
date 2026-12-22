import asyncio
import json
import logging
import time
from datetime import datetime

from constants import SSE_IDLE_TIMEOUT, SSE_QUEUE_MAXSIZE
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from migrations import upgrade_project
from models import (
    ProjectCreateRequest,
    ProjectLoadModel,
    ProjectModel,
    ProjectSaveModel,
    ProjectUpdateRequest,
    WorkspaceCreateRequest,
    WorkspaceUpdateRequest,
)
from services.common import _project_id, now_iso, project_dict
from utils import asset_file_response, atomic_write_text, quarantine_corrupt_file

logger = logging.getLogger(__name__)


def build_router(assets_service, index_service, runtime, sse_service, history=None):
    router = APIRouter()

    @router.get("/api/projects")
    async def list_projects():
        return index_service._read_index()


    @router.post("/api/workspaces")
    async def create_workspace(request: WorkspaceCreateRequest):
        index = index_service._read_index()
        workspace = {"id": _project_id(), "name": request.name.strip() or "未命名项目", "projectIds": [], "order": max((item.get("order", 0) for item in index["workspaces"]), default=-1) + 1, "createdAt": now_iso()}
        index["workspaces"].append(workspace)
        index_service._write_index(index)
        return workspace


    @router.patch("/api/workspaces/{workspace_id}")
    async def update_workspace(workspace_id: str, request: WorkspaceUpdateRequest):
        index = index_service._read_index()
        workspace = next((item for item in index["workspaces"] if item["id"] == workspace_id), None)
        if not workspace:
            raise HTTPException(status_code=404, detail="项目不存在")
        is_default = workspace_id == index.get("defaultWorkspaceId")
        if is_default and request.name is not None: raise HTTPException(status_code=400, detail="默认项目无法重命名")
        if is_default and request.pinned is not None: raise HTTPException(status_code=400, detail="默认项目无法取消置顶")
        if request.name is not None: workspace["name"] = request.name.strip() or workspace["name"]
        if request.projectIds is not None: workspace["projectIds"] = request.projectIds
        if request.pinned is not None:
            workspace["pinned"] = request.pinned
            if request.pinned: workspace["pinnedAt"] = time.time()
            else: workspace.pop("pinnedAt", None)
        index_service._write_index(index)
        return workspace


    @router.delete("/api/workspaces/{workspace_id}")
    async def delete_workspace(workspace_id: str, project_action: str = "move"):
        index = index_service._read_index()
        workspace = next((item for item in index["workspaces"] if item["id"] == workspace_id), None)
        if not workspace: raise HTTPException(status_code=404, detail="项目不存在")
        if workspace_id == index.get("defaultWorkspaceId"): raise HTTPException(status_code=400, detail="默认项目无法删除")
        default = next((item for item in index["workspaces"] if item["id"] == index.get("defaultWorkspaceId")), None)
        if not default: default = next((item for item in index["workspaces"] if item["id"] != workspace_id), None)
        if not default: raise HTTPException(status_code=400, detail="至少保留一个项目")
        project_ids = set(workspace["projectIds"])
        moved_assets = []
        if project_ids and project_action == "delete":
            remaining = [item for item in index["projects"] if item["id"] not in project_ids]
            if not remaining and not index_service.config.desktop:
                opened_at = now_iso()
                project = {"id": _project_id(), "workspaceId": default["id"], "name": f"新建画布 {datetime.now().strftime('%H:%M:%S')}", "createdAt": opened_at, "updatedAt": opened_at, "lastOpenedAt": opened_at}
                remaining.append(project)
                default["projectIds"].append(project["id"])
                path = index_service._project_path(project["id"])
                path.mkdir(parents=True, exist_ok=True)
                (path / "project.json").write_text(json.dumps(project_dict(ProjectModel()), ensure_ascii=False, indent=2), encoding="utf-8")
            index["projects"] = remaining
            retained_assets = assets_service.retained_asset_refs(index)
            for project_id in project_ids:
                moved_assets.extend(assets_service.trash_project(project_id, retained_assets))
        elif project_ids:
            default["projectIds"].extend(workspace["projectIds"])
            for project in index["projects"]:
                if project["id"] in project_ids: project["workspaceId"] = default["id"]
        index["workspaces"].remove(workspace)
        if not any(item["id"] == index["activeProjectId"] for item in index["projects"]):
            index["activeProjectId"] = index["projects"][0]["id"] if index["projects"] else None
        index_service._write_index(index)
        if history and project_action == "delete":
            for project_id in project_ids:
                await asyncio.to_thread(history.remove_source, "project", project_id)
        for source in moved_assets:
            await assets_service.thumbnails.invalidate(source)
        return {"success": True}


    @router.post("/api/projects")
    async def create_project(request: ProjectCreateRequest):
        logger.info(f"创建项目: name={request.name}, workspace_id={request.workspaceId}")
        index = index_service._read_index()
        workspace = next((item for item in index["workspaces"] if item["id"] == request.workspaceId), None)
        if not workspace: raise HTTPException(status_code=404, detail="项目不存在")
        default_name = f"新建画布 {datetime.now().strftime('%H:%M:%S')}"
        opened_at = now_iso()
        project = {"id": _project_id(), "workspaceId": workspace["id"], "name": request.name.strip() or default_name, "createdAt": opened_at, "updatedAt": opened_at, "lastOpenedAt": opened_at}
        index["projects"].append(project)
        workspace["projectIds"].append(project["id"])
        index["activeProjectId"] = project["id"]
        index_service._project_path(project["id"]).mkdir(parents=True, exist_ok=True)
        (index_service._project_path(project["id"]) / "project.json").write_text(json.dumps(project_dict(ProjectModel()), ensure_ascii=False, indent=2), encoding="utf-8")
        index_service._write_index(index)
        logger.info(f"项目创建成功: id={project['id']}, name={project['name']}")
        return project


    @router.patch("/api/projects/{project_id}")
    async def update_project(project_id: str, request: ProjectUpdateRequest):
        index = index_service._read_index()
        project = next((item for item in index["projects"] if item["id"] == project_id), None)
        if not project: raise HTTPException(status_code=404, detail="画布不存在")
        if request.name is not None: project["name"] = request.name.strip() or project["name"]
        if request.workspaceId and request.workspaceId != project["workspaceId"]:
            target = next((item for item in index["workspaces"] if item["id"] == request.workspaceId), None)
            if not target: raise HTTPException(status_code=404, detail="项目不存在")
            old = next((item for item in index["workspaces"] if item["id"] == project["workspaceId"]), None)
            if old is None: raise HTTPException(status_code=400, detail="源项目不存在，无法移动画布")
            old["projectIds"] = [item for item in old["projectIds"] if item != project_id]
            target["projectIds"].append(project_id)
            project["workspaceId"] = target["id"]
        project["updatedAt"] = now_iso()
        index_service._write_index(index)
        return project


    @router.post("/api/projects/{project_id}/activate")
    async def activate_project(project_id: str):
        index = index_service._read_index()
        project = next((item for item in index["projects"] if item["id"] == project_id), None)
        if not project: raise HTTPException(status_code=404, detail="画布不存在")
        project["lastOpenedAt"] = now_iso()
        index["activeProjectId"] = project_id
        index_service._write_index(index)
        return index


    @router.delete("/api/projects/{project_id}")
    async def delete_project(project_id: str, delete_assets: bool = True):
        index = index_service._read_index()
        project = next((item for item in index["projects"] if item["id"] == project_id), None)
        if not project: raise HTTPException(status_code=404, detail="画布不存在")
        if len(index["projects"]) == 1 and not index_service.config.desktop:
            raise HTTPException(status_code=400, detail="至少保留一个画布")
        index["projects"] = [item for item in index["projects"] if item["id"] != project_id]
        for workspace in index["workspaces"]: workspace["projectIds"] = [item for item in workspace["projectIds"] if item != project_id]
        if index["activeProjectId"] == project_id:
            index["activeProjectId"] = index["projects"][0]["id"] if index["projects"] else None
        retained_assets = assets_service.retained_asset_refs(index) if delete_assets else set()
        moved_assets = assets_service.trash_project(project_id, retained_assets, delete_assets)
        index_service._write_index(index)
        if history:
            await asyncio.to_thread(history.remove_source, "project", project_id)
        for source in moved_assets:
            await assets_service.thumbnails.invalidate(source)
        return {"success": True, "activeProjectId": index["activeProjectId"]}


    @router.get("/api/projects/{project_id}/preview")
    async def project_preview(project_id: str):
        try:
            return await asyncio.to_thread(index_service.project_preview, project_id)
        except (OSError, ValueError, TypeError, AttributeError):
            logger.exception("画布封面读取失败: %s", project_id)
            raise HTTPException(status_code=500, detail="画布封面读取失败")


    def read_project(project_id: str, include_logs: bool = True):
        path = index_service._require_indexed_project(project_id) / "project.json"
        fallback = ProjectModel()
        if not path.exists():
            return fallback.model_dump(exclude=None if include_logs else {"generationLogs"})
        try:
            payload = upgrade_project(json.loads(path.read_text(encoding="utf-8")))  # [R5] /api/project 的 load_project 委托至此，共用同一入口
            if not isinstance(payload, dict):
                raise ValueError("项目数据不是 JSON 对象")
            # [D-14] 读盘走 ProjectLoadModel：不加规模/视口上限，超限的存量项目也必须能打开
            return ProjectLoadModel(**payload).model_dump(exclude=None if include_logs else {"generationLogs"})
        except (OSError, ValueError) as error:
            # [P0-1] 项目文件损坏 / 结构非法 / 内层校验失败（pydantic ValidationError 继承
            # ValueError）时隔离现场并回退空项目，避免单个坏文件让项目永久打不开、用户只能手工删文件。
            logger.error("[P0-1] 项目数据无法解析或校验失败，隔离原文件: %s", error)
            quarantine_corrupt_file(path)
            return fallback.model_dump(exclude=None if include_logs else {"generationLogs"})


    @router.get("/api/projects/{project_id}")
    async def load_project_by_id(project_id: str, includeGenerationLogs: bool = True):
        return read_project(project_id, includeGenerationLogs)


    @router.get("/api/projects/{project_id}/generation-logs")
    async def load_generation_logs(project_id: str):
        project = read_project(project_id)
        return {"revision": project["revision"], "generationLogs": project["generationLogs"]}


    @router.put("/api/projects/{project_id}")
    async def save_project_by_id(project_id: str, project: ProjectSaveModel, request: Request):
        path = index_service._require_indexed_project(project_id) / "project.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        existing = {}
        # 省略完整记录意味着保留磁盘历史；只有显式提交 generationLogs 才能替换。
        additions = None if "generationLogs" in project.model_fields_set else project.generationLogAdditions or []
        if path.exists():
            try:
                existing = json.loads(path.read_text(encoding="utf-8"))
                if not isinstance(existing, dict):
                    raise ValueError("项目数据不是 JSON 对象")
            except (OSError, ValueError):
                if additions is not None or project.deleteAssets:
                    raise HTTPException(status_code=503, detail="暂时无法读取已有生成记录")
                existing = {}
                # [L-13] 此前是 `except (OSError, ValueError): pass`：读既有文件失败时 existing
                # 退化成 {}，于是下面 [R11] 的 409 冲突判定被**整条跳过**（existing_revision 变
                # None），`payload["revision"]` 从 1 重新开始 —— revision 基线被静默清零，
                # 「其他窗口已更新」的保护随之失效，且日志里没有任何痕迹。
                #
                # 这里选择「记日志后继续写」而不是 fail-closed：文件已经不可解析，不存在
                # 「被覆盖的可读数据」；拒绝写入会让用户在项目文件损坏时彻底无法保存，
                # 而 [P0-1] 的损坏隔离机制会在 GET 侧兜住现场。可观测性由这条 error 保证。
                logger.error(
                    "[L-13] 读取既有项目文件失败，本次保存将重置 revision 基线（409 冲突保护本次不生效）: %s",
                    path,
                )
        payload = project.model_dump(exclude={"generationLogAdditions", "deleteAssets"})
        # [R11] 区分"字段缺失"(legacy 无基线) 与显式 revision=0：仅存量文件带 revision 时才判过期。
        # 前端回显服务端 revision（main.js 的 projectSnapshot() 发送 / applyProject() 回填，409 时重载），
        # 不自增，< 判定安全。
        # 注：此处刻意引用**函数名**而非行号 —— 原注释写 `main.js :306 / :479`，早已漂移失效。
        # 版本值统一走安全转换：磁盘残留脏数据或客户端传非数字时回退默认值，不抛 ValueError→500。
        def _safe_int(value, default=None):
            if value is None:
                return default
            try:
                return int(value)
            except (TypeError, ValueError):
                return default

        existing_revision = _safe_int(existing.get("revision"))
        client_revision = _safe_int(payload.get("revision"), 0)
        if existing_revision is not None and client_revision < existing_revision:
            raise HTTPException(status_code=409, detail="画布已在其他窗口更新")
        if additions is not None:
            logs = existing.get("generationLogs", [])
            if not isinstance(logs, list):
                raise HTTPException(status_code=503, detail="暂时无法读取已有生成记录")
            # 重试可能再次送来已落盘的记录。已有记录不重新排序，也不覆盖其他窗口的修改。
            seen = {log.get("id") for log in logs if isinstance(log, dict) and isinstance(log.get("id"), str)}
            new_logs = []
            for log in additions:
                if log["id"] not in seen:
                    new_logs.append(log)
                    seen.add(log["id"])
            payload["generationLogs"] = new_logs + logs
        payload["revision"] = (existing_revision or 0) + 1
        # 在同一个同步区间核对引用、暂移素材并原子写入画布。写入失败时恢复素材。
        content = json.dumps(payload, ensure_ascii=False, indent=2)
        index = index_service._read_index()
        moved_assets = ()
        if project.deleteAssets:
            with assets_service.stage_unreferenced_assets(project.deleteAssets, project_id, index, existing, payload) as staged:
                atomic_write_text(path, content)
                moved_assets = tuple(staged)
        else:
            atomic_write_text(path, content)
        asset_cleanup = {"deleted": len(moved_assets), "retained": 0}
        if project.deleteAssets:
            requested = {ref for url in project.deleteAssets if (ref := assets_service.asset_ref(url))}
            existing_refs = assets_service.asset_refs(existing)
            staged_refs = {(source.parent.name, source.name) for source in moved_assets}
            retained_refs = (requested & existing_refs) - staged_refs
            asset_cleanup["retained"] = sum(assets_service.asset_path(*ref).is_file() for ref in retained_refs)
        item = next((item for item in index["projects"] if item["id"] == project_id), None)
        if item:
            item["updatedAt"] = now_iso()
        try:
            index_service._write_index(index)
        except OSError:
            logger.exception("画布已保存，画布列表更新时间写入失败: %s", project_id)
        for source in moved_assets:
            try:
                await assets_service.thumbnails.invalidate(source)
            except OSError:
                logger.exception("画布已保存，已删除素材的缩略图清理失败: %s", source)
        if history:
            try:
                await asyncio.to_thread(history.update_source, "project", project_id, payload, item.get("name", "") if item else "")
            except Exception:
                logger.exception("画布已保存，历史索引更新失败: %s", project_id)
        try:
            await sse_service.broadcast_project(json.dumps(payload, ensure_ascii=False, separators=(',', ':')), exclude=request.headers.get("X-Client-Id"), project_id=project_id)
        except Exception:
            logger.exception("画布已保存，跨窗口同步失败: %s", project_id)
        return {"success": True, "revision": payload["revision"], "assetCleanup": asset_cleanup}


    @router.get("/api/projects/{project_id}/assets/{kind}/{filename}")
    async def get_project_asset(project_id: str, kind: str, filename: str):
        target = assets_service.asset_path(kind, filename, project_id)
        if not target.is_file(): raise HTTPException(status_code=404, detail="图片资源不存在")
        return asset_file_response(target, filename)


    @router.get("/api/projects/{project_id}/assets/{kind}/{filename}/thumbnail")
    async def get_project_thumbnail(project_id: str, kind: str, filename: str, req: Request, edge: int = 512):
        target = assets_service.asset_path(kind, filename, project_id)
        return await assets_service.thumbnails.response(target, edge, req.headers.get("if-none-match"))


    @router.delete("/api/projects/{project_id}/assets/{kind}/{filename}")
    async def delete_project_asset(project_id: str, kind: str, filename: str):
        target = assets_service.asset_path(kind, filename, project_id)
        if target.is_file():
            identity = target.resolve()
            target.unlink()
            await assets_service.thumbnails.invalidate(identity)
        return {"success": True}


    @router.get("/api/project")
    async def load_project():
        return await load_project_by_id(index_service._read_index()["activeProjectId"])


    @router.put("/api/project")
    async def save_project(project: ProjectSaveModel, request: Request):
        return await save_project_by_id(index_service._read_index()["activeProjectId"], project, request)


    @router.get("/api/project/stream")
    async def project_stream(request: Request, clientId: str = "", projectId: str = "", sinceRevision: int | None = None):
        # [F-08] 先限流再建队列：超限直接 429，不要留下一个没人消费的队列
        sse_service._enforce_sse_limit(runtime.project_subscribers, clientId)
        # ↑ 与下面的 add 之间**不得插入 await**：见 _enforce_sse_limit 的「原子性前提」
        queue: asyncio.Queue = asyncio.Queue(maxsize=SSE_QUEUE_MAXSIZE)
        queue.client_id = clientId
        queue.project_id = projectId
        runtime.project_subscribers.add(queue)
        sse_service._index_project_subscriber(queue)

        async def event_generator():
            try:
                active_id = projectId or index_service._read_index()["activeProjectId"]
                path = index_service._project_path(active_id) / "project.json" if active_id else None
                if path is not None and path.exists():
                    try:
                        payload = json.loads(path.read_text(encoding="utf-8"))
                    except (OSError, ValueError):
                        # [P0-1] 项目文件损坏时不要 500，交由 load_project_by_id 的隔离逻辑处理
                        logger.error("[P0-1] SSE 首帧读取项目失败，跳过首帧: %s", path.name)
                        payload = None
                    if payload is not None:
                        if sinceRevision is not None and isinstance(payload, dict) and payload.get("revision") == sinceRevision:
                            yield ": up to date\n\n"
                        else:
                            yield f"data: {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n\n"
                while True:
                    if await request.is_disconnected(): break
                    # [P0-5] 加超时 + 心跳：断连后 queue.get() 永不返回会让 finally 不执行，
                    # 每次刷新泄漏一个挂起任务 + 常驻队列。
                    try:
                        message = await asyncio.wait_for(queue.get(), timeout=SSE_IDLE_TIMEOUT)
                    except asyncio.TimeoutError:
                        yield ": ping\n\n"
                        continue
                    yield f"data: {message}\n\n"
            finally:
                runtime.project_subscribers.discard(queue)
                sse_service._unindex_project_subscriber(queue)

        return StreamingResponse(event_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    return router
