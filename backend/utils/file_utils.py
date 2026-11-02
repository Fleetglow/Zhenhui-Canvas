"""文件和路径工具模块

R-29：从 ``main.py`` 搬入的无状态纯函数。搬移原则是**零行为变更** —— 函数体原样搬迁，
只在 main.py 里保留 import，调用点一个都不动，便于拆分后随时单独回滚。

两处已知例外：
1. 日志记录名由 ``main`` 变为 ``utils.file_utils``（模块级 ``logger`` 随模块走）。
   脱敏过滤器挂在 handler 上而非 logger 上，所以日志不会丢、仍会脱敏，只有输出里的
   ``%(name)s`` 字段变了。
2. ``_temp_path`` 去掉下划线成为模块公开的 ``temp_path``，隔离件时间戳补到微秒（见
   ``quarantine_corrupt_file``）。
"""

import logging
import os
import re
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import HTTPException

logger = logging.getLogger(__name__)


def is_safe_basename(value: str) -> bool:
    """Accept one portable filename component, without normalization or size caps."""
    if (not isinstance(value, str) or not value or value in {'.', '..'}
            or value.endswith(('.', ' '))
            or any(char in '/\\:<>"|?*' or ord(char) < 32 or 127 <= ord(char) <= 159 for char in value)):
        return False
    try:
        value.encode('utf-8')
    except UnicodeError:
        return False
    return not re.fullmatch(r'(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])',
                            value.split('.')[0].rstrip(' '), re.I)


def zip_member_path(name: str, base: Path):
    """校验 ZIP 成员路径，阻断路径遍历和符号链接逃逸

    Args:
        name: ZIP 成员路径
        base: 解压目标目录

    Returns:
        校验通过的相对路径
    """
    path = Path(name)
    if path.is_absolute() or path.drive or ".." in path.parts:
        raise HTTPException(status_code=400, detail="ZIP 包含无效路径")

    # 防符号链接逃逸
    resolved = (base / path).resolve()
    try:
        resolved.relative_to(base.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="ZIP 路径逃逸")

    return path


def temp_path(path: Path) -> Path:
    """生成唯一临时文件名（pid + uuid），避免并发写共用 .tmp 互相踩踏。"""
    return path.with_name(f".{path.name}.{os.getpid()}-{uuid.uuid4().hex}.tmp")


def atomic_write_text(path: Path, text: str) -> None:
    """[P0-4] 统一原子写文本：唯一 tmp 名 + replace，避免半写文件与并发踩踏。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = temp_path(path)
    try:
        temporary.write_text(text, encoding="utf-8")
        temporary.replace(path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def atomic_write_bytes(path: Path, content: bytes) -> None:
    """[R14] 先写临时文件再 replace，避免半写文件被读到。
    [P0-4] 临时名唯一（pid+uuid），不再与其他写者共用固定名互相踩踏。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = temp_path(path)
    try:
        temporary.write_bytes(content)
        temporary.replace(path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def quarantine_corrupt_file(path: Path) -> None:
    """[P0-1] 把损坏的数据文件改名保留现场，让应用能带着空数据启动，而不是全盘 500。"""
    # 精确到微秒：同一秒内连续隔离两个坏文件时，秒级时间戳会让后者 replace 掉前者的现场
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    target = path.with_name(f"{path.name}.corrupt-{stamp}")
    try:
        path.replace(target)
        logger.error("[P0-1] 数据文件损坏，已隔离保留现场: %s -> %s", path.name, target.name)
    except OSError:
        logger.exception("[P0-1] 隔离损坏文件失败（数据目录可能只读）: %s", path)
