# -*- coding: utf-8 -*-
"""[§6.5] 依赖锁定一致性检查：`requirements.lock` 必须与 `requirements.txt` 兼容。

背景：CI 安装 `requirements.lock`（pinned），本地按 `requirements.txt`（`>=` 下限）安装。
两者若漂移，CI 与本地跑的其实不是同一套依赖，"可复现"不成立 —— 这正是 §6.5 要防的问题
（当时 lock 落后：fastapi 0.139.0 vs 本机 0.141.1、uvicorn 0.49.0 vs 0.53.0、
pydantic 2.13.4 vs 2.13.5）。

本脚本断言三件事：
  1. `requirements.txt` 里的每个直接依赖，在 `requirements.lock` 中都有 pinned 条目；
  2. 该 pinned 版本满足 `requirements.txt` 里的版本约束（如 `>=0.104.0`）；
  3. `requirements.lock` 中不存在 `requirements.txt` 未声明的多余条目
     （防止有人把传递依赖或无关包塞进 lock）。

用法：python scripts/check_deps_lock.py
退出码：0 = 一致；1 = 存在不一致（CI 应据此失败）。
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
REQUIREMENTS_TXT = REPO_ROOT / "backend" / "requirements.txt"
REQUIREMENTS_LOCK = REPO_ROOT / "backend" / "requirements.lock"

# 允许在 lock 中登记但 requirements.txt 未声明的包（当前为空 —— 保持严格）。
LOCK_ONLY_ALLOWED: set[str] = set()


def _normalize(name: str) -> str:
    """PEP 503 归一化：小写 + 连续 [-_.] 折叠为单个 '-'。

    `Pillow` / `pillow`、`python_multipart` / `python-multipart` 视为同一个包。
    """
    return re.sub(r"[-_.]+", "-", name.strip().lower())


def _strip_comment(line: str) -> str:
    """去掉行内注释与首尾空白；返回空串表示该行应被忽略。"""
    text = line.split("#", 1)[0].strip()
    return text


def _parse_requirements_txt(path: Path) -> dict[str, str]:
    """解析 requirements.txt → {归一化包名: 原始约束字符串}。"""
    result: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = _strip_comment(raw)
        if not line:
            continue
        if line.startswith("-"):  # -r / -c / --index-url 等选项行，跳过
            continue
        match = re.match(r"^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(.*)$", line)
        if not match:
            raise SystemExit(f"[deps-lock] requirements.txt 无法解析的行: {raw!r}")
        name, specifier = match.group(1), match.group(2).strip()
        result[_normalize(name)] = specifier
    return result


def _parse_requirements_lock(path: Path) -> dict[str, str]:
    """解析 requirements.lock → {归一化包名: 版本号}。要求全部为 `name==version` 形态。"""
    result: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = _strip_comment(raw)
        if not line:
            continue
        match = re.match(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;]+)$", line)
        if not match:
            raise SystemExit(
                f"[deps-lock] requirements.lock 只接受 `name==version` 形态，无法解析: {raw!r}"
            )
        name, version = match.group(1), match.group(2)
        key = _normalize(name)
        if key in result:
            raise SystemExit(f"[deps-lock] requirements.lock 中 {name!r} 重复登记")
        result[key] = version
    return result


def _satisfies(version: str, specifier: str) -> bool:
    """判断 version 是否满足 specifier（如 '>=0.104.0'）。空 specifier 视为恒真。"""
    if not specifier:
        return True
    try:
        from packaging.requirements import Requirement
        from packaging.version import Version
    except ImportError:  # 兜底：CI 里 packaging 由 pytest 带入，此处仅防御性回退
        return _satisfies_without_packaging(version, specifier)

    requirement = Requirement(f"placeholder{specifier}")
    return Version(version) in requirement.specifier


def _satisfies_without_packaging(version: str, specifier: str) -> bool:
    """无 packaging 时的简化比较：只支持逗号分隔的 >= / > / <= / < / == 组合。"""
    def _key(value: str) -> tuple:
        parts = re.split(r"[.\-+]", value)
        out = []
        for part in parts:
            out.append((0, int(part)) if part.isdigit() else (1, part))
        return tuple(out)

    current = _key(version)
    for token in specifier.split(","):
        token = token.strip()
        if not token:
            continue
        match = re.match(r"^(==|>=|<=|>|<)\s*(.+)$", token)
        if not match:
            raise SystemExit(f"[deps-lock] 不支持的约束形态: {token!r}")
        op, target = match.group(1), _key(match.group(2))
        if op == "==" and current != target:
            return False
        if op == ">=" and current < target:
            return False
        if op == "<=" and current > target:
            return False
        if op == ">" and current <= target:
            return False
        if op == "<" and current >= target:
            return False
    return True


def main() -> int:
    for path in (REQUIREMENTS_TXT, REQUIREMENTS_LOCK):
        if not path.exists():
            print(f"[deps-lock] 缺少文件: {path}", file=sys.stderr)
            return 1

    requirements = _parse_requirements_txt(REQUIREMENTS_TXT)
    lock = _parse_requirements_lock(REQUIREMENTS_LOCK)

    problems: list[str] = []

    # ① 与 ②：requirements.txt 的每个直接依赖都必须在 lock 中，且版本满足约束
    for name, specifier in sorted(requirements.items()):
        if name not in lock:
            problems.append(
                f"requirements.txt 声明了 {name!r}{specifier}，但 requirements.lock 中没有对应条目"
            )
            continue
        version = lock[name]
        if not _satisfies(version, specifier):
            problems.append(
                f"{name!r} 版本漂移：requirements.lock 钉的是 {version}，"
                f"不满足 requirements.txt 的约束 {specifier or '(无约束)'}"
            )

    # ③：lock 中不应有多余条目
    for name in sorted(lock):
        if name not in requirements and name not in LOCK_ONLY_ALLOWED:
            problems.append(
                f"requirements.lock 中存在 requirements.txt 未声明的多余条目 {name!r}=={lock[name]}"
            )

    if problems:
        print("[deps-lock] ❌ 依赖锁定不一致：", file=sys.stderr)
        for item in problems:
            print(f"  - {item}", file=sys.stderr)
        print(
            "\n修复：在干净虚拟环境执行 `python -m pip freeze | "
            "grep -iE '^(fastapi|uvicorn|pydantic|httpx|pillow|python-multipart)=='` "
            "后更新 backend/requirements.lock。",
            file=sys.stderr,
        )
        return 1

    print(f"[deps-lock] ✅ 一致：{len(lock)} 个直接依赖均已锁定且满足 requirements.txt 约束")
    for name, version in sorted(lock.items()):
        print(f"  - {name}=={version}  (约束: {requirements.get(name) or '(无)'})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
