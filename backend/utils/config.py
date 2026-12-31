"""应用配置管理"""
import ctypes
import json
import logging
import os
import sys
import tempfile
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
    skills_dir: Path
    inspiration_preferences_file: Path
    trash_dir: Path

    # 常量
    asset_types: set = field(default_factory=lambda: {"input", "output"})

    # [P0-7] 数据目录降级标志：配置的数据目录不可达/损坏时回退到默认目录，
    # 由 /api/storage 暴露给前端提示用户，而不是在 import 期抛异常导致应用起不来。
    degraded: bool = False
    degraded_reason: str = ""
    desktop: bool = False
    saved_data_dir: Path | None = None
    pending_data_dir: Path | None = None

    @classmethod
    def load(cls, custom_data_dir: Optional[Path] = None) -> "AppConfig":
        """加载配置"""
        root_dir = Path(__file__).resolve().parents[2]
        home = Path.home()
        legacy_config_dir = Path(os.environ.get("APPDATA", home / "AppData" / "Roaming")) / "ZhenHui Canvas"
        app_config_dir = legacy_config_dir
        if sys.platform == "darwin":
            app_config_dir = home / "Library" / "Application Support" / "ZhenHui Canvas"
            # An empty directory or a log from a previous launch does not replace legacy settings.
            config_entries = ("data-location.json", ".key", "skills")
            if (not any((app_config_dir / name).exists() for name in config_entries)
                    and any((legacy_config_dir / name).exists() for name in config_entries)):
                app_config_dir = legacy_config_dir
        location_file = app_config_dir / "data-location.json"

        desktop = os.environ.get("ZHENHUI_DESKTOP") == "1"
        documents_data_dir = cls._get_documents_dir() / "ZhenHui Canvas"
        default_data_dir = documents_data_dir
        if desktop and sys.platform == "win32":
            windows_default = Path(r"D:\ZH-Canvas data")
            if Path(windows_default.anchor).is_dir():
                default_data_dir = windows_default

        saved_data_dir = pending_data_dir = None
        if custom_data_dir:
            data_dir = custom_data_dir
            degraded_reason = ""
        else:
            # A new skills directory must not hide the old data directory choice.
            legacy_location = legacy_config_dir / "data-location.json"
            configured_location = legacy_location if sys.platform == "darwin" and not location_file.exists() else location_file
            saved_data_dir, pending_data_dir, degraded_reason = cls._read_data_location(configured_location, default_data_dir)
            data_dir = default_data_dir
            if saved_data_dir:
                if saved_data_dir.is_dir():
                    data_dir = saved_data_dir
                else:
                    logger.error("[P0-7] 配置的数据目录不可用（%s），回退默认目录", saved_data_dir)
                    degraded_reason = f"配置的数据目录不可用（{saved_data_dir}），已回退到默认目录"
            # 老版本未显式选目录时，原有画布和设置仍在文档目录。
            if (default_data_dir != documents_data_dir and not configured_location.exists()
                    and not (default_data_dir / "projects.json").exists()
                    and any((documents_data_dir / name).is_file()
                            for name in ("projects.json", "project.json", "settings.json"))):
                data_dir = documents_data_dir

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
            skills_dir=data_dir / "skills",
            inspiration_preferences_file=data_dir / "inspiration-preferences.json",
            trash_dir=data_dir / "trash" / "projects",
            degraded=bool(degraded_reason),
            degraded_reason=degraded_reason,
            desktop=desktop,
            saved_data_dir=saved_data_dir,
            pending_data_dir=pending_data_dir,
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
    def _read_data_location(location_file: Path, default_dir: Path) -> tuple[Path | None, Path | None, str]:
        """读取上次生效的目录与待切换目录，损坏时允许应用用默认目录启动。"""
        if not location_file.exists():
            return None, None, ""
        try:
            payload = json.loads(location_file.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                return None, None, ""
            active = payload.get("dataDir")
            pending = payload.get("pendingDataDir")
            return (Path(active).expanduser() if active else None,
                    Path(pending).expanduser() if pending else None, "")
        except (OSError, ValueError, TypeError, RuntimeError) as error:
            logger.error("[P0-7] 数据目录配置损坏（%s），回退默认目录：%s", location_file.name, error)
            return None, None, f"数据目录配置损坏，已回退到默认目录（{default_dir}）"

    def apply_data_dir(self, path: Path) -> None:
        """重算派生路径，供目录已加锁或启动降级的调用方使用。"""
        self.data_dir = path
        self.project_file = self.data_dir / "project.json"
        self.settings_file = self.data_dir / "settings.json"
        self.asset_dir = self.data_dir / "assets"
        self.backup_dir = self.data_dir / "backups"
        self.projects_dir = self.data_dir / "projects"
        self.project_index_file = self.data_dir / "projects.json"
        self.templates_dir = self.data_dir / "templates"
        self.prompt_templates_file = self.templates_dir / "prompt-templates.json"
        self.template_asset_dir = self.templates_dir / "assets"
        self.skills_dir = self.data_dir / "skills"
        self.inspiration_preferences_file = self.data_dir / "inspiration-preferences.json"
        self.trash_dir = self.data_dir / "trash" / "projects"

    def set_data_dir(self, new_path: Path, persist: bool = True) -> Path:
        """更改数据目录
        
        Returns:
            规范化后的数据目录路径
        """
        path = new_path.expanduser().resolve()
        path.mkdir(parents=True, exist_ok=True)

        if persist:
            self.save_data_location(path)
        self.apply_data_dir(path)
        return path

    def save_data_location(self, path: Path, *, pending: Path | None = None) -> None:
        """原子保存已生效的目录，以及等待下次启动的切换请求。"""
        self.app_config_dir.mkdir(parents=True, exist_ok=True)
        payload = {"dataDir": str(path)}
        if pending is not None:
            payload["pendingDataDir"] = str(pending)
        # [P0-4] 唯一 tmp 名（pid+uuid），避免与其他写者共用固定 .tmp 互相踩踏
        temporary = self.location_file.with_name(
            f".{self.location_file.name}.{os.getpid()}-{uuid.uuid4().hex}.tmp"
        )
        try:
            temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            temporary.replace(self.location_file)
        finally:
            temporary.unlink(missing_ok=True)
        self.saved_data_dir = path
        self.pending_data_dir = pending

    def initialize_storage(self):
        """[P0-7] 启动期初始化存储：**任何情况下都不抛异常**。

        诉求是「应用绝不能起不来」——即使配置目录与数据目录（含回退后的默认目录）同时
        不可写，也要用一个临时目录兜住并置 degraded，让服务能起来、UI 有机会提示用户。
        此前这两行 mkdir 会在 import 期直接抛 OSError，用户只看到进程闪退、无任何出口。
        """
        try:
            self.app_config_dir.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            logger.error("[P0-7] 配置目录不可写（%s）：%s", self.app_config_dir, error)
            self.degraded = True
            self.degraded_reason = self.degraded_reason or f"配置目录不可写（{self.app_config_dir}）"
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            return
        except OSError as error:
            logger.error("[P0-7] 数据目录不可用（%s）：%s", self.data_dir, error)
        unavailable = self.data_dir
        fallback = Path(tempfile.mkdtemp(prefix="zhenhui-canvas-fallback-"))
        self.apply_data_dir(fallback)
        self.degraded = True
        self.degraded_reason = (
            f"数据目录不可用（{unavailable}），已临时降级到 {fallback}；"
            "本次数据不会写入原目录，请尽快在「存储」中重新选择数据目录"
        )
        logger.warning("[P0-7] 已降级到临时数据目录: %s", fallback)
