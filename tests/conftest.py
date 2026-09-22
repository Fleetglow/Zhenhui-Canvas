"""pytest 全局引导（R10：测试环境隔离）

必须在任何 ``test_*.py`` 被 import 之前，把后端配置重定向到一个临时目录，
否则 ``backend/main.py:49`` 的 ``AppConfig.load()`` → ``initialize_storage()``
会真实创建并写入：

    %APPDATA%\\ZhenHui Canvas          （app_config_dir，可由环境变量重定向）
    <文档>\\ZhenHui Canvas              （default_data_dir，走 Win32 SHGetKnownFolderPath，环境变量重定向不了）

因此只设 ``APPDATA`` 环境变量是不够的——必须直接 patch ``AppConfig.load``，
强制把 ``custom_data_dir`` 指到临时目录，并且**默认数据目录也不能落在真实文档目录**。
"""

from __future__ import annotations

import atexit
import os
import shutil
import sys
import tempfile
from pathlib import Path

# ---------------------------------------------------------------------------
# 1) sys.path 注入 <repo>/backend（必须在 import backend.* 之前完成）
# ---------------------------------------------------------------------------
_REPO_ROOT = Path(__file__).resolve().parents[1]
_BACKEND_DIR = _REPO_ROOT / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))


# ---------------------------------------------------------------------------
# 2) 顶层重定向 APPDATA 到临时目录（app_config_dir / location_file 由其派生）
# ---------------------------------------------------------------------------
_TMP_ROOT = Path(tempfile.mkdtemp(prefix="zhenhui-tests-"))
_TMP_APPDATA = _TMP_ROOT / "appdata"
_TMP_DATA = _TMP_ROOT / "data"
_TMP_APPDATA.mkdir(parents=True, exist_ok=True)
_TMP_DATA.mkdir(parents=True, exist_ok=True)

os.environ["APPDATA"] = str(_TMP_APPDATA)

# 注册清理：会话结束时整体删除临时根，避免残留
atexit.register(lambda: shutil.rmtree(_TMP_ROOT, ignore_errors=True))


# ---------------------------------------------------------------------------
# 3) patch AppConfig.load，强制 custom_data_dir=<tmp>/data
#    （模块级执行：晚于 import 该模块的测试文件都会走这条影子路径）
# ---------------------------------------------------------------------------
from utils.config import AppConfig  # noqa: E402  (sys.path 已在上面就绪)

_ORIGINAL_LOAD = AppConfig.load


def _isolated_load(cls, custom_data_dir=None):  # type: ignore[no-untyped-def]
    """忽略调用方传参，始终注入临时数据目录。"""
    return _ORIGINAL_LOAD(custom_data_dir=_TMP_DATA)


AppConfig.load = classmethod(_isolated_load)


# ---------------------------------------------------------------------------
# 4) fail-fast 自检：patch 未生效时在收集期立即炸，绝不静默污染真实目录
# ---------------------------------------------------------------------------
_probe = AppConfig.load()


def _is_within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


assert _is_within(_probe.data_dir, _TMP_ROOT), (
    f"R10 patch 未生效：data_dir={_probe.data_dir} 未落在临时目录 {_TMP_ROOT} 下，"
    "测试会污染真实用户数据，已中止收集。"
)
assert _is_within(_probe.app_config_dir, _TMP_ROOT), (
    f"R10 patch 未生效：app_config_dir={_probe.app_config_dir} 未落在临时目录 {_TMP_ROOT} 下，"
    "测试会污染真实 %APPDATA%，已中止收集。"
)
# default_data_dir 仍会由 _get_documents_dir() 指向真实文档目录，但只要没有代码
# 走到「读 location_file 的默认分支」就不会被创建/写入；这里仅记录用于排查。
assert not _probe.location_file.exists(), (
    f"自检异常：location_file={_probe.location_file} 不应在隔离环境初始化前存在。"
)


# ---------------------------------------------------------------------------
# 5) 每个测试结束后清掉「按事件循环分组」的 job 写锁
#    _JOB_STORE_LOCKS 是模块级全局，以 event loop 为键。测试各自 asyncio.run 会不断
#    新建循环，残留条目既无意义，也会让后续断言读到上一轮的状态。
#    这里不 import backend.main（测试是以自定义模块名加载它的，再 import 一次会重复
#    初始化整个应用），改为扫 sys.modules 就地清理。
# ---------------------------------------------------------------------------
import pytest  # noqa: E402
import weakref  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_job_store_locks():
    yield
    for module in list(sys.modules.values()):
        locks = getattr(module, "_JOB_STORE_LOCKS", None)
        if isinstance(locks, weakref.WeakKeyDictionary):
            locks.clear()
