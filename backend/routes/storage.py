import asyncio
import copy
import logging
import os
import re
import shutil
import uuid
import zipfile
from base64 import b64decode
from contextlib import suppress
from datetime import date, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Literal

from constants import MAX_IMPORT_META_BYTES, ROLLBACK_FAILED_SUFFIX
from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from models import InspirationPreferences, PromptTemplatesPayloadModel
from pydantic import BaseModel, Field
from services.disk_space import DiskAssetCategory, DiskAssetPeriod, DiskSafeCategory, DiskSpaceService
from utils import (
    IMAGE_MIME_EXTENSIONS,
    asset_file_response,
    atomic_write_bytes,
    sniff_image_mime,
)
from utils.backup_encryption import PORTABLE_SETTINGS_NAME, SETTINGS_OVERHEAD, decrypt_backup_settings

logger = logging.getLogger(__name__)


def _decrypt_portable_settings(request: Request, storage, archive, name: str, budget: dict) -> bytes:
    retry = {"X-Backup-Password-Required": "1"}
    encoded = request.headers.get("X-Backup-Password")
    if not encoded:
        raise HTTPException(400, "请输入此数据包的备份密码", headers=retry)
    try:
        # 128 Unicode characters fit in at most 512 UTF-8 bytes before Base64.
        if len(encoded) > 684:
            raise ValueError
        password = b64decode(encoded, validate=True).decode("utf-8")
        if not 6 <= len(password) <= 128 or not password.strip():
            raise ValueError
    except ValueError:
        raise HTTPException(400, "备份密码无效，请重新输入", headers=retry) from None
    payload = storage._read_zip_member(archive, name, budget, limit=MAX_IMPORT_META_BYTES + SETTINGS_OVERHEAD)
    if len(payload) <= SETTINGS_OVERHEAD:
        raise HTTPException(400, "数据包内的加密配置已损坏")
    try:
        return decrypt_backup_settings(payload, password.encode("utf-8"))
    except ValueError:
        raise HTTPException(400, "备份密码不正确，或加密配置已损坏", headers=retry) from None


class DiskCleanupRequest(BaseModel):
    category: Literal["safe", "orphans", "unused", "in-use", "thumbnails", "trash"]
    dataDir: str
    revision: str = ""
    revisions: dict[DiskSafeCategory, str] = Field(default_factory=dict)
    period: DiskAssetPeriod = "all"
    startDate: date | None = None
    endDate: date | None = None
    assetIds: list[str] = Field(default_factory=list)


class StorageExportRequest(BaseModel):
    inspiration: InspirationPreferences | None = None
    backupPassword: str = Field(default="", repr=False)


def build_router(config, runtime, storage_service, templates_service, upstream_service, thumbnails, history):
    router = APIRouter()
    disk_space = DiskSpaceService(config, thumbnails, runtime, storage_service.jobs, history)

    def job_snapshots():
        return copy.deepcopy(list(runtime.generation_jobs.values())), copy.deepcopy(list(runtime.agent_chat_jobs.values()))

    @router.get("/api/storage")
    async def get_storage():
        return storage_service.storage_layout()

    @router.get("/api/storage/disk-space")
    async def get_disk_space():
        return await asyncio.to_thread(disk_space.usage, *job_snapshots())

    @router.get("/api/storage/disk-space/assets")
    async def get_disk_assets(category: DiskAssetCategory, period: DiskAssetPeriod = "quarter",
                              startDate: date | None = None, endDate: date | None = None):
        return await asyncio.to_thread(disk_space.list_assets, category, period, startDate, endDate, *job_snapshots())

    @router.post("/api/storage/disk-space/cleanup")
    async def cleanup_disk_space(request: DiskCleanupRequest):
        if request.category in ("unused", "in-use") and not request.assetIds:
            raise HTTPException(400, "请选择要清理的资产")
        args = (request.category, request.dataDir, request.revision, request.period,
                request.startDate, request.endDate, request.assetIds)
        # Project and template writes run on the event loop. Keep the final reference check and
        # removal on that same loop so no save or storage switch can interleave with either.
        if request.category == "safe":
            if not request.revisions or not all(request.revisions.values()):
                raise HTTPException(400, "请刷新磁盘空间后重新确认")
            return disk_space.cleanup_safe(request.dataDir, request.revisions)
        if request.category != "thumbnails":
            return disk_space.cleanup(*args)
        return await asyncio.to_thread(disk_space.cleanup, *args)


    @router.get("/api/prompt-templates")
    async def get_prompt_templates():
        return templates_service._read_prompt_templates() or {}


    @router.put("/api/prompt-templates")
    async def put_prompt_templates(payload: PromptTemplatesPayloadModel):
        templates_service._write_prompt_templates(payload.model_dump())
        return {"success": True}


    @router.post("/api/templates/assets")
    async def save_template_asset(file: UploadFile = File(...), name: str = Form(...)):
        content = await upstream_service.read_upload_limited(file)
        mime = sniff_image_mime(content, file.content_type)
        if not mime:
            raise HTTPException(status_code=400, detail="不支持的图片格式")
        extension = IMAGE_MIME_EXTENSIONS[mime]
        stem = re.sub(r"[^a-zA-Z0-9_-]+", "-", Path(name).stem).strip("-")[:40] or "template"
        filename = f"{stem}-{uuid.uuid4().hex[:12]}.{extension}"
        config.template_asset_dir.mkdir(parents=True, exist_ok=True)
        target = config.template_asset_dir / filename
        atomic_write_bytes(target, content)  # [P0-4] 统一原子写，tmp 名唯一
        return {"url": f"/api/templates/assets/{filename}", "filename": filename}


    @router.get("/api/templates/assets/{filename}")
    async def get_template_asset(filename: str):
        if filename != Path(filename).name:
            raise HTTPException(status_code=404, detail="图片资源不存在")
        target = config.template_asset_dir / filename
        if not target.is_file():
            raise HTTPException(status_code=404, detail="图片资源不存在")
        return asset_file_response(target, filename)


    @router.post("/api/storage/choose-directory")
    async def choose_storage_directory():
        def choose():
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            selected = filedialog.askdirectory(title="选择 ZhenHui Canvas 数据目录", mustexist=False)
            root.destroy()
            return selected
        # [§6.2] tkinter 并发守卫：在锁内调用，避免并发打开多个对话框导致 Tcl 解释器冲突
        async with runtime.tkinter_lock:
            try:
                selected = await asyncio.to_thread(choose)
            except Exception as error:
                # [P0-9] 不把异常原文回带（tkinter 报错里含本机绝对路径），只写日志
                logger.exception("[P0-9] 打开目录选择窗口失败: %s", error)
                raise HTTPException(status_code=500, detail="无法打开目录选择窗口，请重试") from error
        if not selected:
            return {"cancelled": True, **storage_service.storage_layout()}
        try:
            storage_service.select_data_directory(Path(selected).expanduser().resolve())
        except OSError as error:
            # [P0-9] 异常原文含本机绝对路径，只写日志
            logger.exception("[P0-9] 保存数据目录失败: %s", error)
            raise HTTPException(status_code=500, detail="无法保存数据目录，请检查目标目录是否可写后重试") from error
        return storage_service.storage_layout()


    @router.post("/api/storage/export")
    async def export_storage(includeConfig: bool = True, includeProject: bool = True, includeLibrary: bool = True,
                             options: StorageExportRequest | None = None):
        if not includeConfig and not includeProject and not includeLibrary:
            raise HTTPException(status_code=400, detail="至少选择一项导出数据")
        inspiration = None
        password = b""
        if options is not None and options.inspiration is not None:
            inspiration = options.inspiration.model_dump_json(exclude_unset=True).encode("utf-8")
            if len(inspiration) > MAX_IMPORT_META_BYTES:
                raise HTTPException(400, "灵感页偏好过大，无法导出")
        if includeConfig:
            value = options.backupPassword if options is not None else ""
            if not 6 <= len(value) <= 128 or not value.strip():
                raise HTTPException(400, "请设置 6 至 128 个字符的备份密码")
            try:
                password = value.encode("utf-8")
            except UnicodeEncodeError:
                raise HTTPException(400, "备份密码含有无效字符") from None

        def choose():
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            target = filedialog.asksaveasfilename(
                title="导出 ZhenHui Canvas 数据",
                defaultextension=".zip",
                initialfile=f"zhenhui-canvas-{datetime.now().strftime('%Y%m%d-%H%M%S')}.zip",
                filetypes=[("ZIP 数据包", "*.zip")],
            )
            root.destroy()
            return target

        # [§6.2] tkinter 并发守卫：在锁内调用，避免并发打开多个对话框导致 Tcl 解释器冲突
        async with runtime.tkinter_lock:
            try:
                selected = await asyncio.to_thread(choose)
            except Exception as error:
                # [P0-9] 不把异常原文回带（含本机绝对路径），只写日志
                logger.exception("[P0-9] 打开保存窗口失败: %s", error)
                raise HTTPException(status_code=500, detail="无法打开保存窗口，请重试") from error
        if not selected:
            return {"cancelled": True}
        target = Path(selected).expanduser().resolve()
        temporary = None
        try:
            portable_settings = storage_service.portable_settings(password) if includeConfig else None
            with NamedTemporaryFile(dir=target.parent, prefix=".export-", suffix=".zip", delete=False) as file:
                temporary = Path(file.name)
                with zipfile.ZipFile(file, "w", zipfile.ZIP_DEFLATED) as archive:
                    storage_service.archive_paths(includeConfig, includeProject, archive,
                                                  include_library=includeLibrary,
                                                  inspiration=inspiration, portable_settings=portable_settings)
                if os.name == "posix":
                    # 新文件默认仅所有者读写。覆盖时也保留原文件更严格的权限。
                    with suppress(FileNotFoundError):
                        os.fchmod(file.fileno(), target.stat().st_mode & 0o600)
            temporary.replace(target)
        except OSError as error:
            # [P0-9] OSError 原文含目标绝对路径，只写日志
            logger.exception("[P0-9] 导出数据包失败: %s", error)
            raise HTTPException(status_code=500, detail="导出失败，请检查目标位置是否可写") from error
        finally:
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    logger.warning("无法清理导出临时文件", exc_info=True)
        result = {"success": True, "path": str(target)}
        if includeConfig:
            result["notice"] = "在另一台电脑导入配置时，输入此备份密码即可恢复 API Key"
        return result


    @router.post("/api/storage/import")
    async def import_storage(request: Request, includeConfig: bool = True, includeProject: bool = True, includeLibrary: bool = True):
        if not includeConfig and not includeProject and not includeLibrary:
            raise HTTPException(status_code=400, detail="至少选择一项导入数据")
        source = config.data_dir / f".import-{uuid.uuid4().hex}.zip"
        staging = None
        library_staging = None
        backup = None
        # intent 标记：在**真正改动线上数据之前**置位。旧实现把标记置在写操作之后，
        # 写操作自己抛异常（如 TypeError）时标记仍为 False → 跳过回滚留下半损坏状态。
        # 同时它也让「还没动过任何数据就失败」的路径跳过整段回滚，避免无谓的 IO 放大。
        applied_config = False
        applied_project = False
        applied_library = False
        undecryptable = []
        config_notices = []
        inspiration = None
        try:
            # [R-34] 各阶段已拆成具名函数（见上方），本函数只保留**编排与失败语义**：
            # 哪个阶段会写盘、哪个阶段失败会留下半成品，这些都被封装进各自的实现了。
            # 返回值是包的实际字节数：接口承诺了它，调用方就用起来 —— 导入体积是排查
            # 「导入很慢 / 包是不是超大」这类反馈时唯一现成的线索，丢掉太可惜。
            written = await storage_service._stream_import_to_temp(request, source)
            logger.info("导入包已接收 %d 字节", written)
            with zipfile.ZipFile(source) as archive:
                root, names, budget, manifest = storage_service._validate_import_archive(archive)
                portable_member = f"{root}{PORTABLE_SETTINGS_NAME}"
                has_config_in_zip = portable_member in names or f"{root}settings.json" in names
                has_project_in_zip = f"{root}projects.json" in names
                has_library_snapshot = bool(manifest.get("includeLibrary"))
                has_library_in_zip = (
                    has_library_snapshot
                    or f"{root}templates/prompt-templates.json" in names
                    or f"{root}inspiration-preferences.json" in names
                    or any(name.startswith(f"{root}skills/") for name in names)
                )
                will_import_config = includeConfig and has_config_in_zip
                will_import_project = includeProject and has_project_in_zip
                will_import_library = includeLibrary and has_library_in_zip
                if not will_import_config and not will_import_project and not will_import_library:
                    missing = []
                    if includeConfig and not has_config_in_zip:
                        missing.append("配置")
                    if includeLibrary and not has_library_in_zip:
                        missing.append("Skill、收藏与模板库")
                    if includeProject and not has_project_in_zip:
                        missing.append("画布数据")
                    raise HTTPException(status_code=400, detail=f"ZIP 不包含所选的{missing[0] if len(missing) == 1 else '、'.join(missing)}")

                includeConfig = will_import_config
                includeProject = will_import_project
                includeLibrary = will_import_library
                storage_service._check_import_disk_space(archive, includeConfig, includeProject, includeLibrary)
                index_bytes = b""
                if includeProject:
                    index_bytes = storage_service._read_import_project_index(archive, root, budget)
                if includeConfig and not includeLibrary and (name := f"{root}inspiration-preferences.json") in names:
                    raw = storage_service._read_zip_member(archive, name, budget)
                    try:
                        inspiration = InspirationPreferences.model_validate_json(raw).model_dump(exclude_unset=True)
                    except ValueError:
                        raise HTTPException(status_code=400, detail="数据包内灵感页偏好格式无效") from None
                if includeConfig:
                    portable_settings = (_decrypt_portable_settings(request, storage_service, archive, portable_member, budget)
                                         if portable_member in names else None)
                    restored, undecryptable, config_notices = storage_service._prepare_import_config(
                        archive, root, budget, portable_settings=portable_settings,
                    )
                if includeLibrary:
                    library_staging = storage_service._stage_import_library(archive, names, root, budget)
                    staged_prefs = library_staging / "inspiration-preferences.json"
                    if staged_prefs.is_file():
                        inspiration = InspirationPreferences.model_validate_json(
                            staged_prefs.read_text(encoding="utf-8")
                        ).model_dump(exclude_unset=True)
                    elif has_library_snapshot:
                        inspiration = {"favorites": {"builtin": [], "skills": []}, "sources": []}
                if includeProject:
                    staging = storage_service._stage_import_projects(archive, names, root, budget, index_bytes)
                backup = storage_service.create_backup(includeConfig, includeProject, includeLibrary)
                if includeConfig:
                    applied_config = True
                    storage_service.settings._write_settings(restored)
                if includeLibrary:
                    applied_library = True
                    storage_service._swap_imported_library(library_staging, has_library_snapshot=has_library_snapshot)
                if includeProject:
                    applied_project = True
                    storage_service._swap_imported_project_dirs(staging)
        except HTTPException as error:
            # 最常见的失败出口（校验不通过、包结构不对、路径逃逸…）。回滚失败必须体现在
            # 响应里，否则用户只看到「数据包无效」，不知道线上数据可能已被部分替换。
            if not storage_service._rollback_import(backup, applied_config, applied_project, applied_library):
                error.detail = f"{error.detail}{ROLLBACK_FAILED_SUFFIX}"
            raise
        except (zipfile.BadZipFile, UnicodeDecodeError, ValueError, OSError) as error:
            rollback_ok = storage_service._rollback_import(backup, applied_config, applied_project, applied_library)
            # [P0-9] 异常原文可能含本机路径/内部结构，只写日志；响应仅回错误类型
            logger.warning("[P0-9] 导入数据包无效: %s", error)
            detail = f"数据包无效或已损坏（{type(error).__name__}）"
            if not rollback_ok:
                detail += ROLLBACK_FAILED_SUFFIX
            raise HTTPException(status_code=400, detail=detail) from error
        except asyncio.CancelledError:
            # 请求被取消（客户端断开 / 服务关闭）属于协作式信号，回滚后原样向上传递，不能当作失败吞掉。
            # 这条没有响应可写，所以失败只能进日志（运维据此排查）。
            if not storage_service._rollback_import(backup, applied_config, applied_project, applied_library):
                logger.error("导入请求被取消且自动回滚未成功，数据可能处于不完整状态（导入前的备份仍在备份目录）")
            raise
        except Exception as error:
            # 兜底回滚：此前 KeyError / TypeError / AttributeError / RuntimeError 一类异常
            # 完全不走回滚，直接冒泡成 500，而此时目录/索引可能已被部分替换 —— 数据半损坏。
            rollback_ok = storage_service._rollback_import(backup, applied_config, applied_project, applied_library)
            logger.exception("导入过程发生未预期错误")
            # 只有确认回滚成功才敢说「已回滚」：回滚失败时数据确实可能不完整，
            # 此时必须如实告知并指向可用的恢复途径（备份包仍在 BACKUP_DIR）。
            detail = "导入失败，已回滚到导入前的状态" if rollback_ok else f"导入失败{ROLLBACK_FAILED_SUFFIX}"
            raise HTTPException(status_code=500, detail=detail) from error
        finally:
            source.unlink(missing_ok=True)
            if staging:
                shutil.rmtree(staging, ignore_errors=True)
            if library_staging:
                shutil.rmtree(library_staging, ignore_errors=True)
        result = await storage_service._build_import_result(
            includeConfig, includeProject, undecryptable, config_notices, include_library=includeLibrary,
        )
        if inspiration is not None:
            result["inspiration"] = inspiration
        return result

    return router
