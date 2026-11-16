import json
import logging
import re
import shutil
from pathlib import Path
from typing import Optional
from urllib.parse import unquote

from fastapi import HTTPException

from services.common import now_iso
from services.thumbnails import ThumbnailService

logger = logging.getLogger(__name__)

class AssetService:
    def __init__(self, config, index, templates):
        self.config = config
        self.index = index
        self.templates = templates
        self.thumbnails = ThumbnailService(config)

    def project_assets(self, project_id):
        self.index._project_path(project_id)
        return self.config.asset_dir


    def conversation_assets(self, conversation_id):
        if not re.fullmatch(r"[a-f0-9]{32}", str(conversation_id)):
            raise HTTPException(status_code=400, detail="无效的会话 ID")
        directory = self.config.data_dir / "conversations" / conversation_id
        if not (directory / "conversation.json").is_file():
            raise HTTPException(status_code=404, detail="会话不存在")
        return directory / "assets"

    def output_location(self, project_id=None, conversation_id=None):
        if conversation_id:
            return self.conversation_assets(conversation_id), f"/api/conversations/{conversation_id}/assets"
        if project_id:
            return self.project_assets(project_id), f"/api/projects/{project_id}/assets"
        return self.config.asset_dir, "/api/assets"

    def project_asset_refs(self, project_id):
        path = self.index._project_path(project_id) / "project.json"
        if not path.is_file():
            return set()
        try:
            project = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return set()
        refs = set()

        def collect(value):
            if isinstance(value, dict):
                for item in value.values(): collect(item)
            elif isinstance(value, list):
                for item in value: collect(item)
            elif isinstance(value, str):
                match = re.match(r"^/api/(?:projects/[a-f0-9]{32}/)?assets/(input|output)/([^/?#]+)", value)
                if match:
                    filename = unquote(match.group(2))
                    if filename == Path(filename).name: refs.add((match.group(1), filename))

        collect(project)
        return refs


    def prompt_template_asset_refs(self):
        payload = self.templates._read_prompt_templates() or {}
        refs = set()
        for template in payload.get("templates", []):
            image = template.get("image") if isinstance(template, dict) else ""
            match = re.match(r"^/api/(?:projects/[a-f0-9]{32}/)?assets/(input|output)/([^/?#]+)", str(image))
            if match:
                filename = unquote(match.group(2))
                if filename == Path(filename).name:
                    refs.add((match.group(1), filename))
        return refs


    def retained_asset_refs(self, index):
        refs = self.prompt_template_asset_refs()
        directory = self.config.data_dir / "conversations"
        if directory.is_dir():
            for path in directory.glob("*/conversation.json"):
                try:
                    text = path.read_text(encoding="utf-8")
                    for match in re.finditer(r'/api/(?:projects/[a-f0-9]{32}/)?assets/(input|output)/([^/?#"\\\\]+)', text):
                        filename = unquote(match.group(2))
                        if filename == Path(filename).name:
                            refs.add((match.group(1), filename))
                except OSError:
                    logger.warning("无法读取会话资产引用: %s", path)
                    # 无法确认引用时，保留全部共享资源。
                    for kind in self.config.asset_types:
                        refs.update((kind, file.name) for file in (self.config.asset_dir / kind).glob("*") if file.is_file())
        for project in index.get("projects", []):
            refs.update(self.project_asset_refs(project["id"]))
        return refs


    def trash_project(self, project_id, retained_assets):
        moved = []
        stamp = f"{now_iso().replace(':', '-')}-{project_id}"
        for kind, filename in self.project_asset_refs(project_id) - retained_assets:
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
