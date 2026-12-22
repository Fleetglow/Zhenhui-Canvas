"""[R5] 项目数据迁移集中入口。

leaf 模块：只依赖标准库；存储路径经参数注入（main.set_data_dir 运行时可变，
禁止在 import 时捕获路径）；绝不 import main 以免循环依赖。
"""
import json
import logging
import re
import shutil
from pathlib import Path
from urllib.parse import unquote

logger = logging.getLogger(__name__)

CURRENT_PROJECT_VERSION = 1

# 版本号 -> 迁移函数（payload 进、payload 出）。本期为空，仅建立"登记位"。
MIGRATIONS = {}


def _read_version(payload):
    """安全读取版本号：非数字/负数/缺省一律回退 1，不让损坏的 version 字段炸掉读取链路。"""
    try:
        version = int(payload.get("version") or 1)
    except (TypeError, ValueError):
        logger.warning("payload.version 非数字（%r），按版本 1 处理", payload.get("version"))
        return 1
    return version if version >= 1 else 1


def upgrade_project(payload):
    """把项目 payload 逐级升级到 CURRENT_PROJECT_VERSION；幂等，无迁移时原样返回。

    仅用于**项目**数据（含 nodes/connections）。模板文件请走 upgrade_prompt_templates，
    避免将来登记项目结构迁移时误伤模板 JSON。
    """
    if not isinstance(payload, dict):
        return payload
    version = _read_version(payload)
    while version < CURRENT_PROJECT_VERSION:
        migrate = MIGRATIONS.get(version)
        if migrate is None:
            break
        payload = migrate(payload)
        version = _read_version(payload)
    return payload


def upgrade_prompt_templates(payload):
    """模板文件的迁移入口。当前与项目迁移同样为恒等幂等，但独立登记，
    防止未来项目结构迁移（nodes/connections）被套用到模板数据上。"""
    if not isinstance(payload, dict):
        return payload
    return payload


def ensure_legacy_index(project_file, project_index_file, project_path, default_index, write_index):
    """初始化项目索引，并保留旧版单文件 project.json 的内容。"""
    if project_index_file.exists():
        return
    index = default_index()
    project_id = index["activeProjectId"]
    if project_id is None:
        write_index(index)
        return
    target = project_path(project_id)
    dest = target / "project.json"
    target.mkdir(parents=True, exist_ok=True)
    if project_file.exists():
        shutil.copy2(project_file, dest)
    elif not dest.exists():
        dest.write_text(json.dumps({"version": 1, "nodes": [], "connections": []}, ensure_ascii=False, indent=2), encoding="utf-8")
    write_index(index)
    project_file.unlink(missing_ok=True)


def move_project_assets(source, assets_dir, asset_types):
    """散落资产归位到 assets 目录（原 main._move_project_assets）。"""
    if not source.is_dir():
        return
    for kind in asset_types:
        old_kind = source / kind
        if not old_kind.is_dir():
            continue
        target = assets_dir / kind
        target.mkdir(parents=True, exist_ok=True)
        for asset in old_kind.iterdir():
            if not (target / asset.name).exists():
                shutil.move(str(asset), str(target / asset.name))
        try:
            old_kind.rmdir()
        except OSError:
            pass
    try:
        source.rmdir()
    except OSError:
        pass


def migrate_project_assets(index, projects_dir, project_path, assets_dir, asset_types):
    """项目目录与资产迁移（原 main._migrate_project_assets）。"""
    for project in index.get("projects", []):
        # [P0-1] 索引项缺 id / id 非 32 位十六进制时不要抛异常炸掉整条读取链路：
        # project_path() 对非法 id 会抛 HTTPException(404)，出现在 _read_index 里会让
        # 所有 GET 都变成 404/500。跳过脏项即可。
        project_id = project.get("id") if isinstance(project, dict) else None
        if not isinstance(project_id, str) or not re.fullmatch(r"[a-f0-9]{32}", project_id):
            logger.warning("索引中存在缺少或非法 id 的项目项，已跳过资产迁移：%r", project)
            continue
        nested = projects_dir / "projects" / project_id
        target = project_path(project_id)
        if (nested / "project.json").is_file() and not (target / "project.json").exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(nested), str(target))
        move_project_assets(target / "assets", assets_dir, asset_types)
        move_project_assets(assets_dir / project_id, assets_dir, asset_types)


def migrate_prompt_template_assets(payload, assets_dir, template_asset_dir):
    """模板图片资产迁移到模板目录（原 main._migrate_prompt_template_assets）。返回是否有改动。"""
    changed = False
    for template in payload.get("templates", []) if isinstance(payload, dict) else []:
        if not isinstance(template, dict):
            continue
        image = str(template.get("image") or "")
        match = re.match(r"^/api/(?:projects/[a-f0-9]{32}/)?assets/input/([^/?#]+)", image)
        if not match:
            continue
        filename = unquote(match.group(1))
        if filename != Path(filename).name:
            continue
        source = assets_dir / "input" / filename
        target = template_asset_dir / filename
        if source.is_file() and not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(source), str(target))
        if target.is_file():
            template["image"] = f"/api/templates/assets/{filename}"
            changed = True
    return changed
