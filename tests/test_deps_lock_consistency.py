# -*- coding: utf-8 -*-
"""[§6.5] 依赖锁定一致性检查（scripts/check_deps_lock.py）的回归测试。

覆盖四类判定：
  ① 仓库真实文件必须一致（当前状态守护）；
  ② requirements.txt 的依赖在 lock 中缺失 → 报错；
  ③ lock 中版本不满足 requirements.txt 约束 → 报错（这就是 §6.5 的漂移形态）；
  ④ lock 中存在多余条目 → 报错。
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parents[1]
_SCRIPT = _ROOT / "scripts" / "check_deps_lock.py"

_spec = importlib.util.spec_from_file_location("zhc_check_deps_lock", _SCRIPT)
deps_lock = importlib.util.module_from_spec(_spec)
sys.modules["zhc_check_deps_lock"] = deps_lock
_spec.loader.exec_module(deps_lock)


def _write(tmp_path: Path, txt: str, lock: str) -> tuple[Path, Path]:
    req = tmp_path / "requirements.txt"
    lck = tmp_path / "requirements.lock"
    req.write_text(txt, encoding="utf-8")
    lck.write_text(lock, encoding="utf-8")
    return req, lck


@pytest.fixture
def point_at_tmp_files(monkeypatch):
    """把 check_deps_lock 的模块级路径常量指向临时文件，使 main() 走临时数据。

    `main()` 读的是模块常量 `REQUIREMENTS_TXT` / `REQUIREMENTS_LOCK`（而非参数），
    所以要让「端到端」用例真正跑 main()，必须 monkeypatch 这两个常量。
    """
    def _apply(req: Path, lck: Path) -> None:
        monkeypatch.setattr(deps_lock, "REQUIREMENTS_TXT", req)
        monkeypatch.setattr(deps_lock, "REQUIREMENTS_LOCK", lck)

    return _apply


# ---------------------------------------------------------------------------
# ① 仓库真实文件一致（守护当前状态）
# ---------------------------------------------------------------------------
def test_repo_lock_is_consistent_with_requirements():
    """仓库里真实的 requirements.lock 必须与 requirements.txt 兼容。"""
    requirements = deps_lock._parse_requirements_txt(deps_lock.REQUIREMENTS_TXT)
    lock = deps_lock._parse_requirements_lock(deps_lock.REQUIREMENTS_LOCK)

    assert requirements, "requirements.txt 不应为空"
    assert lock, "requirements.lock 不应为空"
    assert set(requirements) == set(lock), (
        "requirements.txt 与 requirements.lock 的包集合必须一致；"
        f"仅 txt 有: {set(requirements) - set(lock)}，仅 lock 有: {set(lock) - set(requirements)}"
    )
    for name, specifier in requirements.items():
        assert deps_lock._satisfies(lock[name], specifier), (
            f"{name} 漂移：lock 钉 {lock[name]}，不满足 {specifier}"
        )


def test_main_returns_zero_on_repo_files():
    """端到端：对仓库真实文件运行 main() 应返回 0。"""
    assert deps_lock.main() == 0


# ---------------------------------------------------------------------------
# ② 缺失条目
# ---------------------------------------------------------------------------
def test_missing_lock_entry_is_detected(tmp_path, capsys, point_at_tmp_files):
    """端到端：lock 缺少 requirements.txt 声明的依赖 → main() 必须返回 1 并报出缺失项。

    注意断言的是 **main() 的返回值与 stderr**，而不是 `set` 差集 —— 后者在
    `main()` 里负责报错的那段代码被删掉后依然成立，属"假绿"。
    """
    req, lck = _write(
        tmp_path,
        "fastapi>=0.104.0\nuvicorn>=0.24.0\n",
        "fastapi==0.141.1\n",  # 缺 uvicorn
    )
    point_at_tmp_files(req, lck)

    exit_code = deps_lock.main()
    captured = capsys.readouterr()

    assert exit_code == 1, "lock 缺条目时 main() 必须返回 1"
    assert "uvicorn" in captured.err
    assert "没有对应条目" in captured.err
    assert "❌" in captured.err


def test_missing_lock_entry_helper_semantics(tmp_path):
    """辅助单元断言：解析结果的差集确实能定位缺失项（覆盖 _parse_* 的正确性）。"""
    req, lck = _write(
        tmp_path,
        "fastapi>=0.104.0\nuvicorn>=0.24.0\n",
        "fastapi==0.141.1\n",
    )
    requirements = deps_lock._parse_requirements_txt(req)
    lock = deps_lock._parse_requirements_lock(lck)

    assert set(requirements) - set(lock) == {"uvicorn"}


# ---------------------------------------------------------------------------
# ③ 版本不满足约束（§6.5 的漂移形态）
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("locked,specifier,expected", [
    ("0.100.0", ">=0.104.0", False),   # 低于下限 —— 真实漂移形态
    ("0.104.0", ">=0.104.0", True),    # 恰好等于下限 —— 合法
    ("0.141.1", ">=0.104.0", True),    # 高于下限 —— 合法
    ("1.0.0", "<1.0.0", False),        # 违反上界
    ("2.13.5", ">=2.5.0,<3.0.0", True),  # 多约束组合，满足
    ("3.0.0", ">=2.5.0,<3.0.0", False),  # 多约束组合，违反上界
    ("1.2.3", "", True),               # 无约束恒真
])
def test_satisfies_matrix(locked, specifier, expected):
    """`_satisfies` 是纯函数，直接测其真值表（这条是**辅助单测**，不冒充端到端）。"""
    assert deps_lock._satisfies(locked, specifier) is expected


def test_drifted_lock_version_is_reported(tmp_path, capsys, point_at_tmp_files):
    """端到端：把 fastapi 钉到低于下限的版本 → main() 必须返回 1 且 stderr 报出漂移。

    这条正是 §6.5 要防的真实形态（lock 落后于 requirements.txt 的下限）。
    """
    req, lck = _write(
        tmp_path,
        "fastapi>=0.104.0\n",
        "fastapi==0.100.0\n",
    )
    point_at_tmp_files(req, lck)

    exit_code = deps_lock.main()
    captured = capsys.readouterr()

    assert exit_code == 1, "版本漂移时 main() 必须返回 1"
    assert "fastapi" in captured.err
    assert "版本漂移" in captured.err
    assert "0.100.0" in captured.err
    assert ">=0.104.0" in captured.err


# ---------------------------------------------------------------------------
# ④ 多余条目
# ---------------------------------------------------------------------------
def test_extra_lock_entry_is_detected(tmp_path, capsys, point_at_tmp_files):
    """端到端：lock 里有多余条目 → main() 必须返回 1 并报出该条目。"""
    req, lck = _write(
        tmp_path,
        "fastapi>=0.104.0\n",
        "fastapi==0.141.1\nrequests==2.32.0\n",  # requests 是多余的
    )
    point_at_tmp_files(req, lck)

    exit_code = deps_lock.main()
    captured = capsys.readouterr()

    assert exit_code == 1, "lock 有多余条目时 main() 必须返回 1"
    assert "requests" in captured.err
    assert "多余条目" in captured.err


def test_happy_path_reports_success(tmp_path, capsys, point_at_tmp_files):
    """端到端对照：一致时必须返回 0 且输出 ✅（防止 main() 恒返回 1 也能过上面的用例）。"""
    req, lck = _write(
        tmp_path,
        "fastapi>=0.104.0\n",
        "fastapi==0.141.1\n",
    )
    point_at_tmp_files(req, lck)

    exit_code = deps_lock.main()
    captured = capsys.readouterr()

    assert exit_code == 0
    assert "✅" in captured.out


# ---------------------------------------------------------------------------
# 解析健壮性
# ---------------------------------------------------------------------------
def test_name_normalization_is_pep503():
    assert deps_lock._normalize("Pillow") == "pillow"
    assert deps_lock._normalize("python_multipart") == "python-multipart"
    assert deps_lock._normalize("zope.interface") == "zope-interface"


def test_comments_and_blank_lines_are_ignored(tmp_path):
    req, lck = _write(
        tmp_path,
        "# 注释\n\nfastapi>=0.104.0  # 行内注释\n",
        "# 头部注释\n\nfastapi==0.141.1\n",
    )
    assert deps_lock._parse_requirements_txt(req) == {"fastapi": ">=0.104.0"}
    assert deps_lock._parse_requirements_lock(lck) == {"fastapi": "0.141.1"}


def test_lock_rejects_unpinned_entry(tmp_path):
    """lock 里出现非 `==` 形态（如 `>=`）应直接报错，而不是被静默忽略。"""
    _, lck = _write(tmp_path, "fastapi>=0.104.0\n", "fastapi>=0.104.0\n")
    with pytest.raises(SystemExit):
        deps_lock._parse_requirements_lock(lck)


def test_lock_rejects_duplicate_entry(tmp_path):
    _, lck = _write(tmp_path, "fastapi>=0.104.0\n", "fastapi==0.141.1\nfastapi==0.140.0\n")
    with pytest.raises(SystemExit):
        deps_lock._parse_requirements_lock(lck)
