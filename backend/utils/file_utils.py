"""文件和路径工具模块"""
from pathlib import Path

from fastapi import HTTPException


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
