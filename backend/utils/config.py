"""应用配置管理"""
import ctypes
import json
import logging
import os
import shutil
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional


logger = logging.getLogger(__name__)


@dataclass
class AppConfig:
    """应用配置类"""
    # 基础路径
    root_dir: Path
    app_config_dir: Path

    # 数据目录
    data_dir: Path
    default_data_dir: Path
    legacy_data_dir: Path

    # 文件路径
    location_file: Path
    project_file: Path
    settings_file: Path
    asset_dir: Path
    backup_dir: Path
    projects_dir: Path
    project_index_file: Path
    templates_dir: Path
    prompt_templates_file: Path
    template_asset_dir: Path
    trash_dir: Path

    # 常量
    asset_types: set = field(default_factory=lambda: {"input", "output"})

    @classmethod
    def load(cls, custom_data_dir: Optional[Path] = None) -> "AppConfig":
        """加载配置"""
        root_dir = Path(__file__).resolve().parents[2]
        app_config_dir = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) / "ZhenHui Canvas"
        location_file = app_config_dir / "data-location.json"

        # 获取文档目录
        default_data_dir = cls._get_documents_dir() / "ZhenHui Canvas"
        legacy_data_dir = root_dir / ".mace"

        # 确定数据目录
        if custom_data_dir:
            data_dir = custom_data_dir
        else:
            data_dir = cls._load_configured_data_dir(location_file, default_data_dir)

        # 初始化所有路径
        return cls(
            root_dir=root_dir,
            app_config_dir=app_config_dir,
            data_dir=data_dir,
            default_data_dir=default_data_dir,
            legacy_data_dir=legacy_data_dir,
            location_file=location_file,
            project_file=data_dir / "project.json",
            settings_file=data_dir / "settings.json",
            asset_dir=data_dir / "assets",
            backup_dir=data_dir / "backups",
            projects_dir=data_dir / "projects",
            project_index_file=data_dir / "projects.json",
            templates_dir=data_dir / "templates",
            prompt_templates_file=data_dir / "templates" / "prompt-templates.json",
            template_asset_dir=data_dir / "templates" / "assets",
            trash_dir=data_dir / "trash" / "projects",
        )

    @staticmethod
    def _get_documents_dir() -> Path:
        """获取系统文档目录"""
        try:
            guid = (ctypes.c_byte * 16).from_buffer_copy(
                uuid.UUID("{FDD39AD0-238F-46AF-ADB4-6C85480369C7}").bytes_le
            )
            value = ctypes.c_wchar_p()
            ctypes.windll.shell32.SHGetKnownFolderPath(
                ctypes.byref(guid), 0, None, ctypes.byref(value)
            )
            path = Path(value.value)
            ctypes.windll.ole32.CoTaskMemFree(value)
            return path
        except Exception:
            return Path.home() / "Documents"

    @staticmethod
    def _load_configured_data_dir(location_file: Path, default_dir: Path) -> Path:
        """加载已配置的数据目录"""
        if location_file.exists():
            try:
                configured = Path(json.loads(location_file.read_text(encoding="utf-8")).get("dataDir", ""))
                if configured and configured.is_dir():
                    return configured
            except (OSError, ValueError, TypeError):
                pass
        return default_dir

    def set_data_dir(self, new_path: Path, persist: bool = True) -> Path:
        """更改数据目录
        
        Returns:
            规范化后的数据目录路径
        """
        self.data_dir = new_path.expanduser().resolve()
        self.project_file = self.data_dir / "project.json"
        self.settings_file = self.data_dir / "settings.json"
        self.asset_dir = self.data_dir / "assets"
        self.backup_dir = self.data_dir / "backups"
        self.projects_dir = self.data_dir / "projects"
        self.project_index_file = self.data_dir / "projects.json"
        self.templates_dir = self.data_dir / "templates"
        self.prompt_templates_file = self.templates_dir / "prompt-templates.json"
        self.template_asset_dir = self.templates_dir / "assets"
        self.trash_dir = self.data_dir / "trash" / "projects"

        self.data_dir.mkdir(parents=True, exist_ok=True)

        if persist:
            self.app_config_dir.mkdir(parents=True, exist_ok=True)
            self.location_file.write_text(
                json.dumps({"dataDir": str(self.data_dir)}, ensure_ascii=False, indent=2),
                encoding="utf-8"
            )
        
        return self.data_dir

    def initialize_storage(self):
        """初始化存储目录"""
        self.app_config_dir.mkdir(parents=True, exist_ok=True)

        # 迁移旧数据
        if (self.data_dir.resolve() == self.default_data_dir.resolve() and
            self.legacy_data_dir.is_dir() and not self.data_dir.exists()):
            self.data_dir.mkdir(parents=True)
            for item in self.legacy_data_dir.iterdir():
                target = self.data_dir / item.name
                if target.exists():
                    logger.warning(f"迁移跳过已存在项: {target}")
                    continue
                try:
                    if item.is_dir():
                        shutil.copytree(item, target)
                    else:
                        shutil.copy2(item, target)
                    logger.info(f"已迁移: {item} → {target}")
                except Exception as error:
                    logger.error(f"迁移失败: {item}, error={error}")
