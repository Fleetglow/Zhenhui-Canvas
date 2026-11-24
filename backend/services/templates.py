import json
import logging
import re
import shutil
from pathlib import Path

from fastapi import HTTPException
from migrations import migrate_prompt_template_assets, upgrade_prompt_templates
from utils import atomic_write_text

logger = logging.getLogger(__name__)

class TemplateService:
    def __init__(self, config, index):
        self.config = config
        self.index = index

    @staticmethod
    def _normalize_templates(payload):
        if not isinstance(payload, dict):
            return payload
        templates = payload.get("templates")
        if isinstance(templates, list):
            for item in templates:
                if isinstance(item, dict):
                    item.setdefault("favorite", False)
                    item.setdefault("source", "")
        return payload

    def _read_prompt_templates(self):
        for path in (self.config.prompt_templates_file, self.config.data_dir / "prompt-templates.json"):
            if not path.is_file():
                continue
            try:
                candidate = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(candidate, dict):
                return self._normalize_templates(upgrade_prompt_templates(candidate))  # [R5] 模板走独立迁移入口，防项目迁移误伤
        try:
            index = self.index._read_index()
        except (OSError, ValueError):
            return None
        source_id = index.get("activeProjectId")
        projects = sorted(index.get("projects", []), key=lambda item: item["id"] != source_id)
        for project in projects:
            path = self.index._project_path(project["id"]) / "project.json"
            if not path.is_file():
                continue
            try:
                project_payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            templates = project_payload.get("promptTemplates")
            if isinstance(templates, dict):
                return self._normalize_templates(upgrade_prompt_templates(templates))  # [R5] 模板走独立迁移入口
        return None


    def _write_prompt_templates(self, payload):
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="模板库数据无效")
        migrate_prompt_template_assets(payload, self.config.asset_dir, self.config.template_asset_dir)  # [R5]
        self.config.templates_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_text(self.config.prompt_templates_file, json.dumps(payload, ensure_ascii=False, indent=2))  # [P0-4] 唯一 tmp 原子写
        refs = {
            match.group(1) for template in payload.get("templates", []) if isinstance(template, dict)
            if (match := re.match(r"^/api/templates/assets/([^/?#]+)", str(template.get("image") or "")))
            and match.group(1) == Path(match.group(1)).name
        }
        for asset_file in self.config.template_asset_dir.glob("*"):
            if asset_file.is_file() and asset_file.name not in refs:
                target = self.config.templates_dir / "trash" / "assets" / asset_file.name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(asset_file), str(target))
