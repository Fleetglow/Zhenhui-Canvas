import json
import logging
import re
import shutil
import stat
from contextlib import contextmanager
from pathlib import Path
from typing import Optional
from urllib.parse import unquote, urlsplit

from fastapi import HTTPException

from services.common import now_iso
from services.thumbnails import ThumbnailService
from utils.file_utils import atomic_write_text, is_safe_basename, temp_path

logger = logging.getLogger(__name__)

RETAINED_ASSETS_FILE = "retained.json"


def parse_retained_assets(text):
    pairs = json.loads(text)
    if not isinstance(pairs, list):
        raise ValueError("保留素材清单不是数组")
    refs = set()
    for pair in pairs:
        if (not isinstance(pair, list) or len(pair) != 2 or pair[0] not in ("input", "output")
                or not is_safe_basename(pair[1])):
            raise ValueError("保留素材清单包含无效路径")
        refs.add(tuple(pair))
    return refs


def read_retained_assets(directory):
    path = directory / RETAINED_ASSETS_FILE
    try:
        for entry in (directory, path):
            info = entry.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError("保留素材清单不可使用链接")
        return parse_retained_assets(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return set()


def retain_assets(directory, refs):
    if not refs:
        return
    existing = read_retained_assets(directory)
    retained = {ref for ref in existing | refs
                if is_safe_basename(ref[1]) and (directory / ref[0] / ref[1]).is_file()}
    if retained != existing:
        atomic_write_text(directory / RETAINED_ASSETS_FILE, json.dumps(sorted(retained), ensure_ascii=False))


class AssetService:
    def __init__(self, config, index, templates):
        self.config = config
        self.index = index
        self.templates = templates
        self.thumbnails = ThumbnailService(config)

    def project_assets(self, project_id):
        self.index._project_path(project_id)
        return self.config.asset_dir


    def conversation_assets(self, conversation_id, *, allow_retained=False):
        if not re.fullmatch(r"[a-f0-9]{32}", str(conversation_id)):
            raise HTTPException(status_code=400, detail="无效的会话 ID")
        directory = self.config.data_dir / "conversations" / conversation_id
        assets = directory / "assets"
        if not (directory / "conversation.json").is_file() and not (allow_retained and assets.is_dir()):
            raise HTTPException(status_code=404, detail="会话不存在")
        return assets

    def output_location(self, project_id=None, conversation_id=None):
        if conversation_id:
            return self.conversation_assets(conversation_id), f"/api/conversations/{conversation_id}/assets"
        if project_id:
            return self.project_assets(project_id), f"/api/projects/{project_id}/assets"
        return self.config.asset_dir, "/api/assets"

    @staticmethod
    def asset_ref(value, *, include_complete_urls=False):
        asset_path_pattern = r"/api/(?:projects/[a-f0-9]{32}/)?assets/(input|output)/([^/?#]+)(?:[?#].*)?"
        match = re.fullmatch(asset_path_pattern, value)
        # 完整地址只用于保护素材。多个域名可能指向同一套画布数据。
        if not match and include_complete_urls and "/api/" in value:
            try:
                url = urlsplit(value.strip())
                if url.netloc and url.scheme in ("", "http", "https"):
                    match = re.fullmatch(asset_path_pattern, url.path)
            except ValueError:
                return None
        if match:
            filename = unquote(match.group(2))
            if filename not in ("", ".", "..") and filename == Path(filename).name and not any(char in filename for char in "/\\\x00"):
                return match.group(1), filename
        return None

    @classmethod
    def asset_refs(cls, payload):
        refs = set()
        pending = [payload]
        while pending:
            value = pending.pop()
            if isinstance(value, dict):
                pending.extend(value.values())
            elif isinstance(value, list):
                pending.extend(value)
            elif isinstance(value, str) and (ref := cls.asset_ref(value, include_complete_urls=True)):
                refs.add(ref)
        return refs

    def project_asset_refs(self, project_id):
        return self._stored_asset_refs(self.index._project_path(project_id) / "project.json")

    def _stored_asset_refs(self, path):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("存储内容不是 JSON 对象")
        except FileNotFoundError:
            return set()
        except (OSError, ValueError):
            logger.warning("无法读取共享素材引用，保留素材: %s", path, exc_info=True)
            return None
        return self.asset_refs(payload)

    def retained_asset_refs(self, index, exclude_project=None):
        refs = self.asset_refs(self.templates._read_prompt_templates())
        try:
            refs.update(read_retained_assets(self.config.asset_dir))
        except (OSError, ValueError):
            logger.warning("无法读取保留素材清单，保留共享素材", exc_info=True)
            return None
        directory = self.config.data_dir / "conversations"
        paths = [*directory.glob("*/conversation.json"), *(
            self.index._project_path(project["id"]) / "project.json"
            for project in index.get("projects", []) if project["id"] != exclude_project
        )]
        for path in paths:
            stored = self._stored_asset_refs(path)
            if stored is None:
                return None
            refs.update(stored)
        return refs

    @contextmanager
    def stage_unreferenced_assets(self, urls, project_id, index, existing, payload):
        requested = {ref for url in urls if (ref := self.asset_ref(url))}
        candidates = (requested & self.asset_refs(existing)) - self.asset_refs(payload)
        if candidates:
            retained = self.retained_asset_refs(index, exclude_project=project_id)
            candidates = candidates - retained if retained is not None else set()
        with self.stage_asset_paths(self.asset_path(kind, filename) for kind, filename in sorted(candidates)) as staged:
            yield staged

    @staticmethod
    @contextmanager
    def stage_asset_paths(paths):
        staged = {}
        try:
            for path in paths:
                temporary = temp_path(path)
                try:
                    path.replace(temporary)
                except FileNotFoundError:
                    continue
                staged[path] = temporary
            yield staged
        except BaseException:
            for path, temporary in staged.items():
                temporary.replace(path)
            raise
        else:
            for temporary in staged.values():
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    logger.exception("无法清理已删除的素材暂存文件: %s", temporary)

    def trash_project(self, project_id, retained_assets, delete_assets=True):
        moved = []
        stamp = f"{now_iso().replace(':', '-')}-{project_id}"
        if not delete_assets:
            refs = self.project_asset_refs(project_id)
            if refs is None:
                raise HTTPException(409, "无法确认需要保留的画布素材，请修复画布数据后重试")
            retain_assets(self.config.asset_dir, refs)
        elif retained_assets is not None:
            for kind, filename in (self.project_asset_refs(project_id) or set()) - retained_assets:
                source = self.config.asset_dir / kind / filename
                if source.is_file():
                    target = self.config.data_dir / "trash" / "assets" / kind / filename
                    target.parent.mkdir(parents=True, exist_ok=True)
                    identity = source.resolve()
                    shutil.move(str(source), str(target))
                    moved.append(identity)
        source = self.index._project_path(project_id)
        if source.exists():
            self.config.trash_dir.mkdir(parents=True, exist_ok=True)
            shutil.move(str(source), str(self.config.trash_dir / stamp))
        return moved


    def asset_path(self, kind: str, filename: str, project_id: Optional[str] = None):
        if kind not in self.config.asset_types or filename != Path(filename).name:
            raise HTTPException(status_code=400, detail="无效的图片资源路径")
        return (self.project_assets(project_id) if project_id else self.config.asset_dir) / kind / filename
