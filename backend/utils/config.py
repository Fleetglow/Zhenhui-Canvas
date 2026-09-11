"""应用配置管理"""
import ctypes
import json
import os
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional


@dataclass
class AppConfig:
    """应用配置类"""
    # 基础路径
    root_dir: Path
    app_config_dir: Path

    # 数据目录
    data_dir: Path
    default_data_dir: Path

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

        if custom_data_dir:
            data_dir = custom_data_dir
        else:
            data_dir = cls._load_configured_data_dir(location_file, default_data_dir)

        return cls(
            root_dir=root_dir,
            app_config_dir=app_config_dir,
            data_dir=data_dir,
            default_data_dir=default_data_dir,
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
        if not location_file.exists():
            return default_dir
        try:
            raw = json.loads(location_file.read_text(encoding="utf-8")).get("dataDir") or ""
        except (OSError, ValueError, TypeError) as error:
            raise RuntimeError(f"数据目录配置损坏: {location_file}") from error
        if not raw:
            return default_dir
        configured = Path(raw).expanduser()
        if not configured.is_dir():
            raise RuntimeError(f"配置的数据目录不可用: {configured}")
        return configured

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
            temporary = self.location_file.with_suffix(".tmp")
            temporary.write_text(
                json.dumps({"dataDir": str(self.data_dir)}, ensure_ascii=False, indent=2),
                encoding="utf-8"
            )
            temporary.replace(self.location_file)

        return self.data_dir

    def initialize_storage(self):
        self.app_config_dir.mkdir(parents=True, exist_ok=True)
        self.data_dir.mkdir(parents=True, exist_ok=True)
