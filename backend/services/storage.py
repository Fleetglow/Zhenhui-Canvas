import json
import logging
import os
import re
import shutil
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

from constants import (
    AGENT_CHAT_STORE_NAME,
    GENERATION_STORE_NAME,
    LEGACY_GENERATION_STORE_NAME,
    IMPORT_CHUNK_SIZE,
    MAX_IMPORT_BYTES,
    MAX_IMPORT_MEMBERS,
    MAX_IMPORT_META_BYTES,
    MAX_IMPORT_RATIO,
)
from fastapi import HTTPException, Request
from migrations import upgrade_prompt_templates
from models import InspirationPreferences, ProjectLoadModel, ProjectModel, PromptTemplatesPayloadModel
from upstream.adapt import group_platform, model_connection, model_group, valid_connection_address
from utils import IMAGE_EXT_MIME, atomic_write_text, is_encrypted, sniff_image_mime, zip_member_path

from services.agent_skills import MAX_SKILLS, SkillError, _checked as check_skill_path, _parse as parse_skill_md, _valid_path as valid_skill_rel_path, valid_skill_id
from services.assets import RETAINED_ASSETS_FILE, parse_retained_assets, read_retained_assets
from services.common import _paths_overlap, project_dict
from services.disk_assets import legacy_retained_project_assets
from utils.backup_encryption import PORTABLE_SETTINGS_NAME, encrypt_backup_settings
from utils.data_lock import DATA_LOCK_NAME, DataDirectoryBusy, lock_data_directory
from utils.file_utils import is_safe_basename
from services.conversations import ConversationService

logger = logging.getLogger(__name__)

class StorageService:
    _TASK_FILES = (GENERATION_STORE_NAME, LEGACY_GENERATION_STORE_NAME, AGENT_CHAT_STORE_NAME)

    def __init__(self, config, index, jobs, settings, sse, templates):
        self.config = config
        self.index = index
        self.jobs = jobs
        self.settings = settings
        self.sse = sse
        self.templates = templates
        self._data_lock = None
        self._directory_switch_error = ""

    @contextmanager
    def lock_current_directory(self):
        self._data_lock = self._activate_pending_directory()
        if self._data_lock is None:
            self._data_lock = lock_data_directory(self.config.data_dir)
        try:
            yield
        finally:
            self._data_lock.close()
            self._data_lock = None

    def _activate_pending_directory(self):
        """启动时先锁定待切换目录，保存成功后才启用。"""
        target = self.config.pending_data_dir
        if target is None:
            return None

        try:
            new_lock = lock_data_directory(target)
            try:
                self.config.save_data_location(target)
            except BaseException:
                new_lock.close()
                raise
        except DataDirectoryBusy:
            self._directory_switch_error = "待切换目录正在使用，仍使用当前目录。关闭占用该目录的应用后重启即可重试。"
        except FileNotFoundError:
            self._directory_switch_error = "待切换目录不可用，仍使用当前目录。恢复该目录后重启即可重试。"
        except (OSError, ValueError):
            logger.exception("无法切换数据目录：%s", target)
            self._directory_switch_error = "待切换目录或目录设置无法写入，仍使用当前目录。请检查后重启重试。"
        else:
            self.config.apply_data_dir(target)
            self.config.degraded = False
            self.config.degraded_reason = ""
            self._directory_switch_error = ""
            return new_lock
        return None

    def choose_startup_directory(self, target: Path) -> bool:
        """保存桌面启动时的选择，返回是否需要重启以加载已有数据。"""
        source = self.config.data_dir.resolve()
        if target == source:
            self.config.save_data_location(source)
            self.config.degraded = False
            self.config.degraded_reason = ""
            return False
        if (not any((target / name).is_file() for name in ("projects.json", "project.json", "settings.json", "inspiration-preferences.json"))
                and not (target / "templates" / "prompt-templates.json").is_file()
                and not (target / "skills").is_dir()):
            self.move_data_directory(target)
            return False
        if _paths_overlap(source, target):
            raise HTTPException(status_code=400, detail="目标目录不能是当前数据目录的子目录或父目录")
        if self.jobs.running_job_count():
            raise HTTPException(status_code=409, detail="请等正在运行的任务结束后再更换数据目录")
        try:
            with lock_data_directory(target):
                self.config.save_data_location(target)
        except DataDirectoryBusy as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        return True

    def select_data_directory(self, target: Path) -> None:
        """保存下次启动的选择，或在重新选择当前目录时取消切换。"""
        source = self.config.data_dir.resolve()
        if target == source:
            if self.config.pending_data_dir is not None:
                self.config.save_data_location(self.config.saved_data_dir or source)
                self._directory_switch_error = ""
            return
        if _paths_overlap(source, target):
            raise HTTPException(status_code=400, detail="目标目录不能是当前数据目录的子目录或父目录")
        if self.jobs.running_job_count():
            raise HTTPException(status_code=409, detail="请等正在运行的任务结束后再更换数据目录")
        try:
            target.mkdir(parents=True, exist_ok=True)
            with lock_data_directory(target):
                self.config.save_data_location(self.config.saved_data_dir or source, pending=target)
        except DataDirectoryBusy as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        self._directory_switch_error = ""

    def move_data_directory(self, target: Path):
        """Reserve the empty destination before copying, then transfer the active lock."""
        source = self.config.data_dir.resolve()
        if target == source:
            raise HTTPException(status_code=400, detail="选择的目录已经是当前数据目录")
        if _paths_overlap(source, target):
            raise HTTPException(status_code=400, detail="目标目录不能是当前数据目录的子目录或父目录")
        if self.jobs.running_job_count():
            raise HTTPException(status_code=409, detail="请等正在运行的任务结束后再更换数据目录")
        try:
            target.mkdir(parents=True, exist_ok=True)
            new_lock = lock_data_directory(target)
        except DataDirectoryBusy as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        copied = []
        try:
            if any(item.name != DATA_LOCK_NAME for item in target.iterdir()):
                raise HTTPException(status_code=400, detail="目标目录必须为空")
            for item in source.iterdir():
                if item.name in (DATA_LOCK_NAME, "thumbnail-cache"):
                    continue
                destination = target / item.name
                copied.append(destination)
                shutil.copytree(item, destination) if item.is_dir() else shutil.copy2(item, destination)
            self.config.set_data_dir(target)
        except Exception:
            try:
                for item in copied:
                    if item.is_dir():
                        shutil.rmtree(item, ignore_errors=True)
                    else:
                        item.unlink(missing_ok=True)
            finally:
                new_lock.close()
            raise
        self._data_lock, old_lock = new_lock, self._data_lock
        if old_lock is not None:
            old_lock.close()
        self.config.degraded = False
        self.config.degraded_reason = ""
        self.jobs.reindex_job_stores()


    def storage_layout(self):
        # 当前目录与重启后的选择分别返回，刷新设置页时也能显示待切换状态。
        pending = self.config.pending_data_dir
        return {
            "dataDir": str(self.config.data_dir),
            "defaultDataDir": str(self.config.default_data_dir),
            "hasSavedDataDir": self.config.location_file.is_file(),
            "degraded": self.config.degraded,
            "degradedReason": self.config.degraded_reason,
            "pendingDataDir": str(pending) if pending is not None else None,
            "restartRequired": pending is not None,
            "directorySwitchError": self._directory_switch_error if pending is not None else "",
        }


    def portable_settings(self, password: bytes) -> bytes:
        settings = self.settings.load_settings()
        if any(is_encrypted(str(item.get("apiKey") or "")) for item in self.settings._api_key_holders(settings)):
            raise HTTPException(400, "部分 API Key 无法在本机读取，请在原电脑导出，或重新填写密钥后再导出")
        raw = json.dumps(settings, ensure_ascii=False).encode("utf-8")
        if len(raw) > MAX_IMPORT_META_BYTES:
            raise HTTPException(400, "配置过大，无法导出")
        return encrypt_backup_settings(raw, password)


    def _archive_skills(self, destination, root: str):
        skills_dir = self.config.skills_dir
        try:
            check_skill_path(skills_dir, directory=True)
        except (FileNotFoundError, OSError, SkillError):
            return
        try:
            entries = sorted(os.scandir(skills_dir), key=lambda entry: entry.name)
        except OSError:
            return
        for entry in entries:
            if not valid_skill_id(entry.name):
                continue
            skill_root = Path(entry.path)
            try:
                check_skill_path(skill_root, directory=True)
            except (OSError, SkillError):
                continue
            for current_root, dirs, files in os.walk(skill_root, followlinks=False):
                current = Path(current_root)
                rel_dir = current.relative_to(skill_root)
                safe_dirs = []
                for dirname in sorted(dirs):
                    child = current / dirname
                    rel_posix = (rel_dir / dirname).as_posix()
                    try:
                        check_skill_path(child, directory=True)
                    except (OSError, SkillError):
                        continue
                    if valid_skill_rel_path(rel_posix):
                        safe_dirs.append(dirname)
                dirs[:] = safe_dirs
                for filename in sorted(files):
                    child = current / filename
                    rel_posix = (rel_dir / filename).as_posix()
                    try:
                        check_skill_path(child, directory=False)
                    except (OSError, SkillError):
                        continue
                    if valid_skill_rel_path(rel_posix):
                        destination.write(child, f"{root}/skills/{entry.name}/{rel_posix}")

    def archive_paths(self, include_config: bool, include_project: bool, destination, *, include_library: bool = False, inspiration=None, portable_settings=None):
        root = "zhenhui-canvas-backup"
        version = 3 if portable_settings is not None else 2
        manifest = {
            "version": version,
            "createdAt": datetime.now().isoformat(timespec="seconds"),
            "includeConfig": include_config,
            "includeProject": include_project,
            "includeLibrary": include_library,
        }
        destination.writestr(f"{root}/manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        wrote_inspiration = False
        if include_config:
            if portable_settings is not None:
                destination.writestr(f"{root}/{PORTABLE_SETTINGS_NAME}", portable_settings, compress_type=zipfile.ZIP_STORED)
            else:
                # 自动回滚备份只在本机使用，保留原来的本机加密格式。
                settings = self.settings.load_settings(decrypt=False)
                self.settings._encrypt_in_place(settings)
                destination.writestr(f"{root}/settings.json", json.dumps(settings, ensure_ascii=False, indent=2))
            if not include_library and inspiration is not None:
                destination.writestr(f"{root}/inspiration-preferences.json", inspiration, compress_type=zipfile.ZIP_STORED)
                wrote_inspiration = True
        if include_library:
            templates = self.templates._read_prompt_templates()
            if self.config.prompt_templates_file.is_file():
                destination.write(self.config.prompt_templates_file, f"{root}/templates/prompt-templates.json")
            else:
                destination.writestr(f"{root}/templates/prompt-templates.json", json.dumps(templates or {}, ensure_ascii=False, indent=2))
            if self.config.template_asset_dir.is_dir():
                for file in self.config.template_asset_dir.iterdir():
                    if file.is_file():
                        destination.write(file, f"{root}/templates/assets/{file.name}", compress_type=zipfile.ZIP_STORED)
            if not wrote_inspiration:
                if self.config.inspiration_preferences_file.is_file():
                    destination.write(self.config.inspiration_preferences_file, f"{root}/inspiration-preferences.json", compress_type=zipfile.ZIP_STORED)
                elif inspiration is not None:
                    destination.writestr(f"{root}/inspiration-preferences.json", inspiration, compress_type=zipfile.ZIP_STORED)
            self._archive_skills(destination, root)
        if include_project:
            index = self.index._read_index()
            destination.write(self.config.project_index_file, f"{root}/projects.json")
            for project in index.get("projects", []):
                directory = self.index._project_path(project["id"])
                for filename in ("project.json", *self._TASK_FILES):
                    source = directory / filename
                    if source.is_file():
                        destination.write(source, f"{root}/projects/{project['id']}/{filename}")
            for kind in self.config.asset_types:
                directory = self.config.asset_dir / kind
                if directory.is_dir():
                    for file in directory.iterdir():
                        if file.is_file():
                            destination.write(file, f"{root}/assets/{kind}/{file.name}", compress_type=zipfile.ZIP_STORED)
            # Older versions left the retention record only in the deleted canvas snapshot.
            retained = read_retained_assets(self.config.asset_dir)
            retained.update(ref for ref in legacy_retained_project_assets(self.config.data_dir)
                            if is_safe_basename(ref[1]) and (self.config.asset_dir / ref[0] / ref[1]).is_file())
            if retained:
                destination.writestr(f"{root}/assets/{RETAINED_ASSETS_FILE}", json.dumps(sorted(retained), ensure_ascii=False),
                                     compress_type=zipfile.ZIP_STORED)
            conversations = Path(self.config.data_dir) / "conversations"
            # 空索引也作显式快照标记，让回滚能还原「原来没有会话」。
            index_file = conversations / "index.json"
            if index_file.is_file():
                destination.write(index_file, f"{root}/conversations/index.json")
            else:
                destination.writestr(f"{root}/conversations/index.json", '{"items": []}')
            if conversations.is_dir():
                for directory in conversations.iterdir():
                    if not directory.is_dir() or not re.fullmatch(r"[a-f0-9]{32}", directory.name):
                        continue
                    for filename in ("conversation.json", *self._TASK_FILES):
                        source = directory / filename
                        if source.is_file():
                            destination.write(source, f"{root}/conversations/{directory.name}/{filename}")
                    for kind in self.config.asset_types:
                        assets = directory / "assets" / kind
                        if assets.is_dir():
                            for file in assets.iterdir():
                                if file.is_file():
                                    destination.write(file, f"{root}/conversations/{directory.name}/assets/{kind}/{file.name}",
                                                      compress_type=zipfile.ZIP_STORED)
            history = self._history_service()
            if history is not None:
                for name, ids in history.export_state().items():
                    destination.writestr(f"{root}/history/{name}.json", json.dumps(self._validate_history_ids(ids)))


    def _history_service(self):
        return getattr(getattr(self.jobs, "conversations", None), "history", None)


    @staticmethod
    def _validate_history_ids(ids):
        if (not isinstance(ids, list)
                or any(not isinstance(item, str) or not re.fullmatch(r"[a-f0-9]{64}", item) for item in ids)
                or len(set(ids)) != len(ids)):
            raise HTTPException(status_code=400, detail="历史备份数据格式无效")
        return ids


    def create_backup(self, include_config: bool, include_project: bool, include_library: bool = False):
        self.config.backup_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        target = self.config.backup_dir / f"backup-{stamp}.zip"
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            self.archive_paths(include_config, include_project, archive, include_library=include_library)
        backups = sorted(self.config.backup_dir.glob("backup-*.zip"), key=lambda item: item.stat().st_mtime, reverse=True)
        for old in backups[3:]:
            old.unlink(missing_ok=True)
        return target


    def _replace_directory(self, live: Path, staged: Path):
        live.parent.mkdir(parents=True, exist_ok=True)
        old = None
        if live.exists():
            old = live.with_name(f"{live.name}.old-{uuid.uuid4().hex[:8]}")
            live.rename(old)
        try:
            staged.rename(live)
        except Exception:
            if old and old.exists() and not live.exists():
                old.rename(live)
            raise
        if old:
            shutil.rmtree(old, ignore_errors=True)


    @staticmethod
    def _tree_size(path: Path) -> int:
        if not path.exists():
            return 0
        if path.is_file():
            return path.stat().st_size
        return sum(item.stat().st_size for item in path.rglob("*") if item.is_file())


    def _check_import_disk_space(self, archive, include_config: bool, include_project: bool, include_library: bool = False):
        """导入前确认解压目录和回滚备份有足够空间。"""
        declared_size = sum(info.file_size for info in archive.infolist() if not info.is_dir())
        live_paths = []
        if include_config:
            live_paths.append(self.config.settings_file)
        if include_library:
            live_paths.extend((
                self.config.template_asset_dir,
                self.config.prompt_templates_file,
                self.config.skills_dir,
                self.config.inspiration_preferences_file,
            ))
        if include_project:
            live_paths.extend((
                self.config.project_index_file,
                self.config.projects_dir,
                self.config.asset_dir,
                Path(self.config.data_dir) / "conversations",
                Path(self.config.data_dir) / "history.sqlite3",
            ))
        live_size = sum(self._tree_size(path) for path in live_paths)
        # 上传临时包已存在；此处只预留解压目录与最坏情况下未压缩的回滚备份。
        required = declared_size + live_size
        if shutil.disk_usage(self.config.data_dir).free < required:
            raise HTTPException(status_code=400, detail="磁盘空间不足，无法安全导入数据包")


    def _check_import_zip_budget(self, archive):
        """ZIP 预算的**前置粗筛**，只看中央目录里声明的 file_size / compress_size。

        [R-11] 这些字段由打包方写入、攻击者可控，所以它只能当粗筛。实测补充：`zipfile`
        在 `read()` 时按**声明的** file_size 截断读取并在 CRC 不符时抛 BadZipFile，所以
        「少报 file_size」不会造成超额内存分配；真正的残余面是「声明值本身很大（但仍在
        MAX_IMPORT_BYTES 以内）＋压缩比恰好不超过 100」，即约 100 倍的内存放大。
        硬上限仍由 _copy_zip_member / _read_zip_member 按**实际**字节数累计。
        成员数量另设上限：0 字节成员不计入字节预算，海量成员可刷出无数空文件。
        """
        total = 0
        count = 0
        for info in archive.infolist():
            if info.is_dir():
                continue
            count += 1
            if count > MAX_IMPORT_MEMBERS:
                raise HTTPException(status_code=400, detail="导入数据包文件数量过多")
            if info.file_size < 0 or info.file_size > MAX_IMPORT_BYTES:
                raise HTTPException(status_code=400, detail="导入数据包过大")
            if info.compress_size and info.file_size / max(info.compress_size, 1) > MAX_IMPORT_RATIO:
                raise HTTPException(status_code=400, detail="导入数据包压缩比异常")
            total += info.file_size
            if total > MAX_IMPORT_BYTES:
                raise HTTPException(status_code=400, detail="导入数据包过大")


    def _copy_zip_member(self, archive, name: str, target: Path, budget: dict):
        """流式解压单个成员，并按**实际**解压字节数累计硬上限。

        [R-11] 原实现用 archive.read(name) 把成员整块读进内存：声明值虚高/少报都能绕过中央
        目录预算，且会在 read() 时一次性分配内存。改为分块读写 + 全局累计，两个问题一起解决。
        失败时删掉写了一半的目标文件：staging 目录虽会在 finally 里整体 rmtree，但那只在
        导入流程走完时才发生，且 rmtree 自身也可能失败（磁盘占用 / 权限）。
        """
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            with archive.open(name) as source, target.open("wb") as destination:
                while True:
                    chunk = source.read(IMPORT_CHUNK_SIZE)
                    if not chunk:
                        break
                    budget["extracted"] += len(chunk)
                    if budget["extracted"] > MAX_IMPORT_BYTES:
                        raise HTTPException(status_code=400, detail="导入数据包解压后过大")
                    destination.write(chunk)
        except BaseException:
            target.unlink(missing_ok=True)
            raise


    def _read_zip_member(self, archive, name: str, budget: dict, limit: int = MAX_IMPORT_META_BYTES) -> bytes:
        """把元数据成员流式读进内存，同样受预算约束。

        [R-11] manifest.json / settings.json / projects.json 此前仍走 archive.read()：整块分配
        内存，且完全不计入预算。改为分块读取 + 计入同一 budget + 专属更紧的 limit。
        """
        chunks, total = [], 0
        try:
            with archive.open(name) as source:
                while True:
                    chunk = source.read(IMPORT_CHUNK_SIZE)
                    if not chunk:
                        break
                    total += len(chunk)
                    budget["extracted"] += len(chunk)
                    if total > limit or budget["extracted"] > MAX_IMPORT_BYTES:
                        raise HTTPException(status_code=400, detail="导入数据包解压后过大")
                    chunks.append(chunk)
        except BaseException:
            chunks.clear()
            raise
        return b"".join(chunks)


    def _normalize_base_url(self, url) -> str:
        if not valid_connection_address(url):
            return ""
        parsed = urlsplit(str(url).strip())
        userinfo, separator, host = parsed.netloc.rpartition("@")
        host = host.lower()
        default_port = ":443" if parsed.scheme == "https" else ":80"
        if host.endswith(default_port):
            host = host[:-len(default_port)]
        return parsed._replace(netloc=userinfo + separator + host, path=parsed.path.rstrip("/")).geturl()


    def _merge_imported_settings(self, imported: dict, *, has_preferences: bool = True, legacy_platforms=()) -> tuple[dict, list[str]]:
        """保留本机已配置的连接地址，并按来源地址选择对应密钥。"""
        local = self.settings.load_settings()
        local_platforms = {item["id"]: item for item in local["platforms"]}
        notices: list[str] = []
        retained_models = set()
        address = self._normalize_base_url
        merged = []
        for item in imported.get("platforms", []):
            if not isinstance(item, dict):
                continue
            label = item.get("name") or item.get("id")
            local_item = local_platforms.get(str(item.get("id")))
            local_base = self._normalize_base_url((local_item or {}).get("baseURL"))
            incoming_base = self._normalize_base_url(item.get("baseURL"))
            if local_item is None:
                if incoming_base:
                    notices.append(f"新增平台「{label}」的接口地址来自数据包，请确认此地址可信")
                for group in item.get("groups", []):
                    if self._normalize_base_url(group.get("baseURL")):
                        notices.append(f"新增平台「{label}」的分组「{group['name']}」接口地址来自数据包，请确认此地址可信")
                for model_id, model in (item.get("modelSettings") or {}).items():
                    model_base = self._normalize_base_url(model.get("baseURL"))
                    if model_base and model_base != incoming_base:
                        notices.append(f"新增平台「{label}」的模型「{model_id}」接口地址来自数据包，请确认此地址可信")
                merged.append(item)
                continue
            # 保持备份与本机两份原始连接独立，最终地址确定后再处理下层凭据。
            source = item
            item = {**source, "groups": [], "modelSettings": {}}
            if local_base and local_base != incoming_base:
                item.update({field: local_item[field] for field in ("baseURL", "protocol", "connectionMode", "apiKey")})
                notices.append(f"平台「{label}」的接口地址与数据包内不一致，已保留本机地址、协议、连接方式和 API Key")
            local_groups = {group["id"]: group for group in local_item["groups"]}
            archived_groups = {group["id"]: group for group in source["groups"]}
            retained_groups = {
                group_id: group for group_id, group in local_groups.items()
                if source["id"] in legacy_platforms and group_id not in archived_groups
            }
            retained_ids = {model_id for group in retained_groups.values()
                            for model_id in group["imageModels"] + group["textModels"]}
            retained_models.update((item["id"], model_id) for model_id in retained_ids)
            for group_id, original in {**archived_groups, **retained_groups}.items():
                is_retained = group_id in retained_groups
                group = dict(original)
                if not is_retained:
                    for kind in ("imageModels", "textModels"):
                        group[kind] = [model_id for model_id in group[kind] if model_id not in retained_ids]
                local_group = local_groups.get(group_id)
                old = group_platform(local_item, local_group or {})
                incoming = group_platform(local_item if is_retained else source, original)
                final = group_platform(item, group)
                trusted = address(old["baseURL"]) if local_group is not None else ""
                if trusted and (trusted != address(incoming["baseURL"]) or trusted != address(final["baseURL"])):
                    base = local_group["baseURL"] or (old["baseURL"] if trusted != address(item["baseURL"]) else "")
                    key = local_group["apiKey"] or (old["apiKey"] if base and trusted != address(item["baseURL"]) else "")
                    group.update(baseURL=base, apiKey=key)
                    notices.append(f"平台「{label}」的分组「{group['name']}」接口地址与本机不一致，已保留本机地址")
                elif address(incoming["baseURL"]) != address(final["baseURL"]):
                    group["apiKey"] = ""
                if local_group is None and address(group["baseURL"]):
                    notices.append(f"平台「{label}」新增分组「{group['name']}」的接口地址来自数据包，请确认此地址可信")
                item["groups"].append(group)

            for kind in ("imageModels", "textModels"):
                item[kind] = [model_id for group in item["groups"] for model_id in group[kind]]
            for model_id in dict.fromkeys(item["imageModels"] + item["textModels"]):
                old_group = model_group(local_item, model_id)
                old_model = local_item["modelSettings"].get(model_id, {})
                model_source = local_item if model_id in retained_ids else source
                original = model_source["modelSettings"].get(model_id, {})
                incoming = model_connection(model_source, original, model_group(model_source, model_id))
                group = model_group(item, model_id)
                final = model_connection(item, original, group)
                old = model_connection(local_item, old_model, old_group)
                trusted = address(old["baseURL"]) if old_group else ""
                model = dict(original)
                if trusted and (trusted != address(incoming["baseURL"]) or trusted != address(final["baseURL"])):
                    parent = group_platform(item, group)
                    base = old_model.get("baseURL") or (old["baseURL"] if trusted != address(parent["baseURL"]) else "")
                    key = old_model.get("apiKey") or old["apiKey"]
                    inherited = model_connection(item, {**old_model, "baseURL": base, "apiKey": ""}, group)["apiKey"]
                    if not old_model.get("apiKey") and inherited == key:
                        key = ""
                    model.update(baseURL=base, apiKey=key)
                    if old_model.get("inheritPlatformKey") is False:
                        model["inheritPlatformKey"] = False
                    chosen = old
                    notices.append(f"平台「{label}」的模型「{model_id}」接口地址与本机不一致，已保留本机地址")
                else:
                    chosen = incoming
                    if address(incoming["baseURL"]) != address(final["baseURL"]) and model.get("apiKey"):
                        model["apiKey"] = ""
                if model.get("baseURL") and not model.get("apiKey"):
                    resolved = model_connection(item, model, group)
                    scoped = model_connection(item, {**model, "inheritPlatformKey": False}, group)
                    if resolved["apiKey"] != scoped["apiKey"] and resolved["apiKey"] != chosen["apiKey"]:
                        # 旧式跨地址继承只保留原本已经配对的密钥。
                        model["inheritPlatformKey"] = False
                        if address(resolved["baseURL"]) == address(chosen["baseURL"]):
                            model["apiKey"] = chosen["apiKey"]
                if not old_group and address(model.get("baseURL")) not in {"", address(group_platform(item, group)["baseURL"])}:
                    notices.append(f"平台「{label}」新增模型「{model_id}」的接口地址来自数据包，请确认此地址可信")
                if model:
                    item["modelSettings"][model_id] = {"name": model_id, **model}
            merged.append(item)
        imported = {**imported, "platforms": merged}
        preferences = imported["modelPreferences"] if has_preferences else local["modelPreferences"]
        if has_preferences and retained_models:
            retained_priority = [entry for entry in local["modelPreferences"]["priority"] or []
                                 if (entry["platformId"], entry["modelId"]) in retained_models]
            if retained_priority:
                preferences = {**preferences, "priority": (preferences["priority"] or []) + retained_priority}
        imported["modelPreferences"] = self.settings.normalize_model_preferences(preferences, merged)

        active = str(imported.get("activePlatformId") or "")
        if active and active not in local_platforms:
            local_active = str(local.get("activePlatformId") or "").strip()
            if local_active:
                imported["activePlatformId"] = local_active
            notices.append(f"数据包指定的默认平台「{active}」在本机不存在，已保留本机当前平台")

        return imported, notices


    def _extract_import_projects(self, archive, names, root: str, staging: Path, budget: dict, index_bytes: bytes):
        (staging / "projects").mkdir(parents=True, exist_ok=True)
        (staging / "assets").mkdir(parents=True, exist_ok=True)
        # [R-11] 全包共享一个「实际解压字节数」预算：声明值可伪造，实际写入量不可伪造。
        # 预算由调用方持有 —— manifest / settings / projects.json 走 _read_zip_member 时已计入。
        for name in names:
            relative = Path(name).relative_to(root)
            if relative == Path("assets") / RETAINED_ASSETS_FILE:
                content = self._read_zip_member(archive, name, budget)
                parse_retained_assets(content.decode("utf-8"))
                (staging / relative).write_bytes(content)
                continue
            if len(relative.parts) == 3 and relative.parts[0] == "projects" and relative.parts[2] in ("project.json", *self._TASK_FILES) and re.fullmatch(r"[a-f0-9]{32}", relative.parts[1]):
                target = staging / "projects" / relative.relative_to("projects")
            elif relative == Path("conversations/index.json"):
                target = staging / relative
            elif (len(relative.parts) in (3, 5) and relative.parts[0] == "conversations"
                  and re.fullmatch(r"[a-f0-9]{32}", relative.parts[1])
                  and ((len(relative.parts) == 3 and relative.parts[2] in ("conversation.json", *self._TASK_FILES))
                       or (len(relative.parts) == 5 and relative.parts[2] == "assets"
                           and relative.parts[3] in self.config.asset_types))):
                target = staging / relative
            elif relative in (Path("history/favorites.json"), Path("history/deleted_items.json")):
                target = staging / relative
            elif len(relative.parts) == 3 and relative.parts[0] == "assets" and relative.parts[1] in self.config.asset_types and relative.parts[2] == Path(relative.parts[2]).name:
                target = staging / "assets" / relative.relative_to("assets")
            else:
                continue
            if relative.parent == Path("history"):
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(self._read_zip_member(archive, name, budget))
            else:
                self._copy_zip_member(archive, name, target, budget)
        # 索引已在 import_storage 里流式读过一次，这里直接落盘，避免重复解压（也不重复计预算）
        (staging / "projects.json").write_bytes(index_bytes)

    def _extract_import_library(self, archive, names, root: str, staging: Path, budget: dict):
        for name in names:
            relative = Path(name).relative_to(root)
            if relative == Path("templates/prompt-templates.json") or (len(relative.parts) == 3 and relative.parts[:2] == ("templates", "assets") and relative.parts[2] == Path(relative.parts[2]).name):
                self._copy_zip_member(archive, name, staging / relative, budget)
            elif relative == Path("inspiration-preferences.json"):
                target = staging / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(self._read_zip_member(archive, name, budget))
            elif len(relative.parts) >= 3 and relative.parts[0] == "skills":
                skill_id = relative.parts[1]
                rel_posix = "/".join(relative.parts[2:])
                if not valid_skill_id(skill_id) or not valid_skill_rel_path(rel_posix):
                    raise HTTPException(status_code=400, detail="数据包内 Skill 路径不安全，已拒绝导入")
                self._copy_zip_member(archive, name, staging / "skills" / skill_id / Path(*relative.parts[2:]), budget)

    def _validate_staged_library(self, staging: Path):
        templates_file = staging / "templates" / "prompt-templates.json"
        if templates_file.is_file():
            try:
                payload = json.loads(templates_file.read_text(encoding="utf-8"))
            except (OSError, ValueError) as error:
                raise HTTPException(status_code=400, detail=f"数据包内模板库无法解析（{type(error).__name__}）") from error
            if not isinstance(payload, dict):
                raise HTTPException(status_code=400, detail="数据包内模板库格式无效")
            if payload:
                try:
                    upgraded = upgrade_prompt_templates(json.loads(json.dumps(payload)))
                    PromptTemplatesPayloadModel(**upgraded)
                except (ValueError, TypeError) as error:
                    raise HTTPException(status_code=400, detail="数据包内模板库校验失败，已拒绝导入") from error
        self._validate_staged_assets(staging)
        prefs_file = staging / "inspiration-preferences.json"
        if prefs_file.is_file():
            try:
                InspirationPreferences.model_validate_json(prefs_file.read_text(encoding="utf-8"))
            except (OSError, ValueError) as error:
                raise HTTPException(status_code=400, detail="数据包内灵感页偏好格式无效") from error
        skills_dir = staging / "skills"
        if skills_dir.is_dir():
            skill_dirs = [child for child in sorted(skills_dir.iterdir()) if child.is_dir()]
            if len(skill_dirs) > MAX_SKILLS:
                raise HTTPException(status_code=400, detail=f"数据包内 Skill 数量超过 {MAX_SKILLS} 项上限")
            for skill_dir in skill_dirs:
                skill_md = skill_dir / "SKILL.md"
                if not skill_md.is_file():
                    raise HTTPException(status_code=400, detail=f"数据包内 Skill「{skill_dir.name}」缺少 SKILL.md")
                try:
                    parse_skill_md(skill_md.read_bytes())
                except (OSError, SkillError) as error:
                    detail = error.detail if isinstance(error, SkillError) else "Skill 文件无法读取"
                    raise HTTPException(status_code=400, detail=f"数据包内 Skill「{skill_dir.name}」无效：{detail}") from error

    def _stage_import_library(self, archive, names, root: str, budget: dict) -> Path:
        staging = self.config.data_dir / f".import-library-staging-{uuid.uuid4().hex}"
        staging.mkdir(parents=True, exist_ok=True)
        try:
            self._extract_import_library(archive, names, root, staging, budget)
            self._validate_staged_library(staging)
        except Exception:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        return staging

    def _swap_imported_library(self, staging: Path, *, has_library_snapshot: bool):
        templates_file = staging / "templates" / "prompt-templates.json"
        if templates_file.is_file():
            template_assets = staging / "templates" / "assets"
            template_assets.mkdir(parents=True, exist_ok=True)
            self.config.templates_dir.mkdir(parents=True, exist_ok=True)
            # Only the active library is in the archive. Leave the local template trash in place.
            self._replace_directory(self.config.template_asset_dir, template_assets)
            templates_file.replace(self.config.prompt_templates_file)
        prefs_file = staging / "inspiration-preferences.json"
        if prefs_file.is_file():
            atomic_write_text(self.config.inspiration_preferences_file, prefs_file.read_text(encoding="utf-8"))
        elif has_library_snapshot and self.config.inspiration_preferences_file.exists():
            self.config.inspiration_preferences_file.unlink(missing_ok=True)
        skills_dir = staging / "skills"
        if skills_dir.is_dir():
            self._replace_directory(self.config.skills_dir, skills_dir)
        elif has_library_snapshot and self.config.skills_dir.exists():
            shutil.rmtree(self.config.skills_dir, ignore_errors=True)


    def _validate_staged_assets(self, staging: Path):
        """[R-10] 导入资源补内容校验。

        上传路径（api/asset.py）会用魔数嗅探并**由嗅探结果决定扩展名**；导入路径此前只校验
        成员名与路径，任意字节都能落进 assets/ 并被当作图片提供出去。

        这里按魔数复核：**认不出是图片的一律整包拒绝**（这才是「往资源目录塞任意字节」的攻击面）。
        对「认得是图片、但扩展名与嗅探结果不一致」只记警告不改写 —— 老版本或第三方工具
        导出的合法资源包可能存在扩展名不一致，直接拒绝会把用户自己的历史数据挡在门外。

        覆盖两个目录：`assets/<kind>/`（画布资源）与 `templates/assets/`（提示词模板图片）。
        两者来自同一个不可信数据包、经同一个响应函数对外提供，不能只保护其中一个。
        扩展名比较用 IMAGE_EXT_MIME（含 jpeg→jpg 别名），否则内容确为 JPEG 的 `x.jpeg`
        会永远命中「不一致」分支，把日志刷成噪音。
        """
        for root, pattern in ((staging / "assets", "*/*"), (staging / "templates" / "assets", "*"),
                              (staging / "conversations", "*/assets/*/*")):
            if not root.is_dir():
                continue
            for path in sorted(root.glob(pattern)):
                if not path.is_file():
                    continue
                try:
                    with path.open("rb") as handle:
                        head = handle.read(64)  # 所有魔数判定都在前 12 字节内
                except OSError as error:
                    raise HTTPException(status_code=400, detail=f"数据包内资源无法读取（{type(error).__name__}）") from error
                mime = sniff_image_mime(head)
                if not mime:
                    logger.warning("[R-10] 导入资源内容不是可识别的图片，已拒绝: %s", path.name)
                    raise HTTPException(status_code=400, detail="数据包内资源内容不是可识别的图片，已拒绝导入")
                if IMAGE_EXT_MIME.get(path.suffix.lstrip(".").lower()) != mime:
                    # 响应侧 asset_file_response 按**扩展名**决定 MIME，所以这里不能说「按 octet-stream 提供」。
                    logger.warning("[R-10] 导入资源扩展名与内容不一致（保留原名，将按扩展名提供）: %s", path.name)


    def _validate_staged_projects(self, staging: Path):
        """[P0-3] 导入落盘前先做内层 schema 校验。

        含恶意 payload（如 promptHeight 字符串注入）的数据包必须在写入项目目录**之前**被拒绝，
        否则会先落盘再在广播时才发现，恶意数据已经就位。
        """
        for project_file in (staging / "projects").glob("*/project.json"):
            try:
                payload = json.loads(project_file.read_text(encoding="utf-8"))
            except (OSError, ValueError) as error:
                raise HTTPException(status_code=400, detail=f"数据包内画布数据无法解析（{type(error).__name__}）") from error
            if not isinstance(payload, dict):
                raise HTTPException(status_code=400, detail="数据包内画布数据格式无效")
            try:
                ProjectModel(**payload)
            except (ValueError, TypeError) as error:
                logger.warning("[P0-3] 导入项目未通过 schema 校验，已拒绝: %s", error)
                raise HTTPException(status_code=400, detail="数据包内画布数据校验失败，已拒绝导入") from error


    def _validate_staged_conversations(self, staging: Path):
        directory = staging / "conversations"
        if directory.is_dir():
            service = ConversationService(SimpleNamespace(data_dir=staging))
            items = []
            for child in directory.iterdir():
                if not child.is_dir():
                    continue
                # 仅删除对话后，目录只保留原地址仍可访问的素材。
                if re.fullmatch(r"[a-f0-9]{32}", child.name) and {path.name for path in child.iterdir()} == {"assets"} and (child / "assets").is_dir():
                    continue
                try:
                    payload = service.require(child.name)
                except HTTPException as error:
                    raise HTTPException(status_code=400, detail="数据包内会话数据校验失败") from error
                items.append(service._summary(payload))
            # 轻索引可重建，不信任包内可能过期的索引条目。
            (directory / "index.json").write_text(json.dumps({"items": items}, ensure_ascii=False, allow_nan=False), encoding="utf-8")
        for collection in ("projects", "conversations"):
            for filename in self._TASK_FILES:
                for path in (staging / collection).glob(f"*/{filename}"):
                    jobs = json.loads(path.read_text(encoding="utf-8"))
                    if not isinstance(jobs, dict) or any(not isinstance(job, dict) for job in jobs.values()):
                        raise HTTPException(status_code=400, detail="数据包内任务数据格式无效")
        for name in ("favorites", "deleted_items"):
            path = staging / "history" / f"{name}.json"
            if path.is_file():
                self._validate_history_ids(json.loads(path.read_text(encoding="utf-8")))
                if self._history_service() is None:
                    raise HTTPException(status_code=400, detail="历史服务不可用，无法导入历史状态")


    def _swap_imported_project_dirs(self, staging: Path):
        history = self._history_service()
        favorites_file = staging / "history" / "favorites.json"
        deleted_file = staging / "history" / "deleted_items.json"
        if history is not None:
            # 旧包保留此前的收藏兼容行为。缺少删除清单表示备份中没有隐藏记录。
            favorites = (json.loads(favorites_file.read_text(encoding="utf-8")) if favorites_file.is_file()
                         else history.export_state()["favorites"])
            deleted_items = json.loads(deleted_file.read_text(encoding="utf-8")) if deleted_file.is_file() else []
        self._replace_directory(self.config.projects_dir, staging / "projects")
        self._replace_directory(self.config.asset_dir, staging / "assets")
        self.index._write_index(json.loads((staging / "projects.json").read_text(encoding="utf-8")))
        # 旧 v2 包没有会话快照时保留现有独立会话。
        if (staging / "conversations").is_dir():
            self._replace_directory(Path(self.config.data_dir) / "conversations", staging / "conversations")
        self.jobs.reindex_job_stores()
        if history is not None:
            history.restore_state(favorites, deleted_items)


    def _rollback_import(self, backup: Path | None, include_config: bool, include_project: bool, include_library: bool = False) -> bool:
        """导入失败时回滚到备份状态，返回是否**确认回滚成功**。

        判定条件用「本次导入是否已经动过该类数据」（intent 标记，在写操作**之前**置位），
        而不是「写操作是否已成功返回」：旧实现把标记置在写操作**之后**，写操作自己抛异常时
        标记仍为 False，于是跳过回滚留下半损坏状态。

        返回值的意义：调用方据此决定对用户说什么 —— **每一条**会产生响应的失败出口都要用上，
        而不是只在某一条里说真话。回滚失败却回答「已回滚」（或只说「数据包无效」）等于向用户
        承诺一件没发生的事，所以这里必须把成败如实传出去，见 ROLLBACK_FAILED_SUFFIX。
        """
        if not backup:
            return True  # 还没建备份说明还没动过任何数据，无需回滚
        if not include_config and not include_project and not include_library:
            return True
        try:
            self._restore_backup(backup, include_config, include_project, include_library)
            return True
        except Exception:
            logger.exception("导入失败后回滚备份失败，数据可能处于不完整状态")
            return False


    def _restore_backup(self, backup: Path, includeConfig: bool, includeProject: bool, includeLibrary: bool = False):
        with zipfile.ZipFile(backup) as archive:
            names = {zip_member_path(name, self.config.data_dir).as_posix() for name in archive.namelist()}
            root = "zhenhui-canvas-backup/"
            if includeConfig and f"{root}settings.json" in names:
                imported = json.loads(archive.read(f"{root}settings.json").decode("utf-8"))
                self.settings._decrypt_api_keys(imported)
                self.settings._write_settings(self.settings.normalize_settings(imported))
            if includeLibrary:
                if f"{root}templates/prompt-templates.json" not in names:
                    raise ValueError("备份包缺少模板库数据成员，拒绝回滚")
                staging = self.config.data_dir / f".restore-library-{uuid.uuid4().hex}"
                staging.mkdir(parents=True, exist_ok=True)
                budget = {"extracted": 0}
                try:
                    self._extract_import_library(archive, names, root, staging, budget)
                    self._swap_imported_library(staging, has_library_snapshot=True)
                finally:
                    shutil.rmtree(staging, ignore_errors=True)
            if includeProject:
                # 与导入主路径（main.py 中 has_project_in_zip 的判定）保持对称的成员校验：
                # 备份包若因磁盘写满等原因缺成员，_extract_import_projects 仍会先建出空目录，
                # 直接交换会把线上目录换成空目录 —— 回滚反而造成数据丢失。宁可不回滚并上报失败。
                if f"{root}projects.json" not in names:
                    raise ValueError("备份包缺少项目数据成员，拒绝回滚")
                staging = self.config.data_dir / f".restore-{uuid.uuid4().hex}"
                budget = {"extracted": 0}
                index_bytes = self._read_zip_member(archive, f"{root}projects.json", budget)
                try:
                    self._extract_import_projects(archive, names, root, staging, budget, index_bytes)
                    self._validate_staged_conversations(staging)
                    self._swap_imported_project_dirs(staging)
                finally:
                    shutil.rmtree(staging, ignore_errors=True)


    async def _stream_import_to_temp(self, request: Request, source: Path) -> int:
        """[R-34] 上传流 → 临时文件，边写边检查容量和磁盘余量。"""
        content_length = request.headers.get("content-length")
        if content_length and int(content_length) > shutil.disk_usage(self.config.data_dir).free:
            raise HTTPException(status_code=400, detail="磁盘空间不足，无法接收数据包")
        written = 0
        with source.open("wb") as target:
            async for chunk in request.stream():
                written += len(chunk)
                if written > MAX_IMPORT_BYTES:
                    raise HTTPException(status_code=400, detail="导入数据包过大")
                if len(chunk) > shutil.disk_usage(self.config.data_dir).free:
                    raise HTTPException(status_code=400, detail="磁盘空间不足，无法接收数据包")
                target.write(chunk)
        return written


    def _validate_import_archive(self, archive) -> tuple[str, set[str], dict[str, int], dict]:
        """[R-34] 校验包结构与 manifest，返回 (root, 成员名集合, 字节预算, manifest)。"""
        self._check_import_zip_budget(archive)
        names = {zip_member_path(name, self.config.data_dir).as_posix() for name in archive.namelist()}
        root = "zhenhui-canvas-backup/"
        manifest_name = f"{root}manifest.json"
        if manifest_name not in names:
            raise HTTPException(status_code=400, detail="不是有效的 ZhenHui Canvas 数据包")
        # [R-11] 元数据成员与项目成员共享同一个「实际解压字节数」预算：此前它们走
        # archive.read() 整块入内存且完全不计数，是预算里唯一的敞口。
        budget = {"extracted": 0}
        manifest = json.loads(self._read_zip_member(archive, manifest_name, budget).decode("utf-8"))
        # [R-34] version 可能是字符串、null 等任意 JSON 标量，int() 会抛 TypeError/ValueError
        # 冒泡成 500；损坏或恶意数据包应当按 400 拒绝，与其它拒绝路径保持一致。
        try:
            version = int(manifest.get("version", 0))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="只支持多画布数据包")
        if version not in (2, 3):
            raise HTTPException(status_code=400, detail="只支持多画布数据包")
        if version == 3 and f"{root}{PORTABLE_SETTINGS_NAME}" not in names:
            raise HTTPException(status_code=400, detail="数据包缺少加密配置")
        return root, names, budget, manifest


    def _read_import_project_index(self, archive, root: str, budget: dict) -> bytes:
        """[R-34] 读取并校验项目索引；返回原始字节，供后续解压阶段复用而不必二次读取。"""
        index_bytes = self._read_zip_member(archive, f"{root}projects.json", budget)
        imported_index = json.loads(index_bytes.decode("utf-8"))
        projects = imported_index.get("projects") if isinstance(imported_index, dict) else None
        if not isinstance(projects, list) or "activeProjectId" not in imported_index or (projects and not imported_index["activeProjectId"]):
            raise HTTPException(status_code=400, detail="画布索引无效")
        return index_bytes


    def _prepare_import_config(self, archive, root: str, budget: dict, *, portable_settings: bytes | None = None) -> tuple[dict, list[str], list[str]]:
        """读取并合并导入配置，供创建回滚备份后写盘。"""
        invalid = "数据包内的配置格式无效"
        try:
            raw = (self._read_zip_member(archive, f"{root}settings.json", budget)
                   if portable_settings is None else portable_settings)
            imported = json.loads(raw.decode("utf-8"))
            if not isinstance(imported, dict) or not isinstance(imported.get("platforms"), list):
                raise HTTPException(400, invalid)
            if portable_settings is None:
                self.settings._decrypt_api_keys(imported)
            legacy_platforms = {str(item.get("id")) for item in imported["platforms"]
                                if not isinstance(item.get("groups"), list)}
            restored = self.settings.normalize_settings(imported)
            for holder in self.settings._api_key_holders(restored):
                key = holder.get("apiKey")
                if key is not None and not isinstance(key, str):
                    raise HTTPException(400, invalid)
            # 确认归一化结果能按设置文件的格式写入，再创建回滚备份。
            json.dumps(restored, ensure_ascii=False).encode("utf-8")
        except (AttributeError, TypeError, ValueError, RecursionError):
            raise HTTPException(400, invalid) from None
        restored, notices = self._merge_imported_settings(
            restored, has_preferences=isinstance(imported.get("modelPreferences"), dict), legacy_platforms=legacy_platforms,
        )
        undecryptable = []
        for platform in restored.get("platforms", []):
            label = platform.get("name") or platform.get("id") or "平台"
            if is_encrypted(str(platform.get("apiKey", ""))):
                undecryptable.append(label)
            for group in platform.get("groups", []):
                if is_encrypted(str(group.get("apiKey") or "")):
                    undecryptable.append(f"{label} / {group['name']}")
            for model_id, model in (platform.get("modelSettings") or {}).items():
                if is_encrypted(str(model.get("apiKey", ""))):
                    undecryptable.append(f"{label} / {model_id}")
        if undecryptable:
            logger.warning("旧备份中的 API Key 无法在本机解密：%s", undecryptable)
        return restored, undecryptable, notices


    def _stage_import_projects(self, archive, names, root: str, budget: dict, index_bytes: bytes) -> Path:
        """[R-34] 解压到 staging 并校验（**不碰线上数据**），成功返回 staging 路径。

        失败时自行清理 staging：调用方只有在成功返回后才会把路径交给 finally 清理，
        若这里抛异常，staging 变量根本不会被赋值，残留就只能靠本函数的自清理兜住。
        """
        staging = self.config.data_dir / f".import-staging-{uuid.uuid4().hex}"
        try:
            self._extract_import_projects(archive, names, root, staging, budget, index_bytes)
            self._validate_staged_projects(staging)  # [P0-3] 落盘前先校验，恶意 payload 直接拒绝
            self._validate_staged_assets(staging)    # [R-10] 资源内容按魔数复核
            self._validate_staged_conversations(staging)
        except Exception:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        return staging


    async def _build_import_result(self, include_config: bool, include_project: bool, undecryptable: list, config_notices: list, *, include_library: bool = False) -> dict:
        """[R-34] 构造导入结果，并对导入后的项目各广播一次，让已连接的客户端刷新。"""
        result = {"success": True, "imported": {}, **self.storage_layout()}
        if include_config:
            result["imported"]["config"] = True
            notices = []
            if undecryptable:
                notices.append(f"旧数据包中以下 API Key 无法在本机恢复：{'、'.join(undecryptable)}。请在原电脑用新版重新导出，或在设置中重新填写")
                result["undecryptable"] = undecryptable
            # [R-07] 把「接口地址被保留为本机值」这类差异如实告诉用户，而不是静默处理
            notices.extend(config_notices)
            if notices:
                result["notice"] = "；".join(notices)
        if include_library:
            result["imported"]["library"] = True
        if include_project:
            index = self.index._read_index()
            result["imported"]["project"] = True
            result["imported"]["projectCount"] = len(index.get("projects", []))
            for project in index.get("projects", []):
                # [P0-1] 索引项缺 id 时不要 KeyError（会让已成功的导入以 500 收场）
                project_id = project.get("id") if isinstance(project, dict) else None
                if not project_id:
                    continue
                path = self.index._project_path(project_id) / "project.json"
                if path.is_file():
                    try:
                        payload = project_dict(ProjectLoadModel(**json.loads(path.read_text(encoding="utf-8"))))
                    except (OSError, ValueError):
                        logger.error("[P0-1] 导入后广播读取项目失败，跳过: %s", project_id)
                        continue
                    await self.sse.broadcast_project(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), project_id=project_id)
        return result
