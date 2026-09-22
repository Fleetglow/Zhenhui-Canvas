# -*- coding: utf-8 -*-
"""R-30 第一步：上游适配层纯函数搬迁后的「调用点零改动」契约。

**为什么要有这个文件**：R-30 要把 main.py 的上游 API 适配层（约 625 行）迁进
`backend/upstream/`。这类搬迁的风险不是"搬不动"，而是**搬完悄悄分叉**：main 里留了个
同名但不同实现的壳、或者函数体在搬迁中被顺手改了一行。两者都不会报错，只在特定数据下
暴露。

本文件沿用 R-29 留下的 `TestExtractedHelpers` 模式（`tests/test_batch4_structure.py`），
锁两件事：

1. **main 模块仍以同名暴露这些可调用对象** —— 现有单测直呼 `backend.xxx`
   （`test_batch2_security_fixes.py` / `test_api_settings.py` / `test_agent_upstream_contract.py`），
   一旦断掉它们 import 期就炸。
2. **暴露的是 upstream 里的同一个对象，不是包装壳** —— 用 `is` 断言同一性，
   防止有人在 main 里留一层 wrapper（那正是分叉的起点）。

刻意**不断言具体行为**：行为由既有的 328 条用例覆盖（搬完它们全绿即证明是纯搬迁）。
这里只锁「装配关系」。
"""

from __future__ import annotations

import asyncio
import importlib.util
import inspect
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
BACKEND = BACKEND_DIR / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_upstream_extraction_backend", BACKEND)
backend = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(backend)

import upstream.adapt as adapt  # noqa: E402  (sys.path 已由 conftest 注入 backend/)


# R-30 第一步搬进 upstream/ 的纯函数
MOVED_TO_UPSTREAM = (
    "_ensure_key_decryptable",
    "extract_chat_content",
    "convert_size_to_apimart",
    "normalize_image_url",
    "classify_upstream_model",
)

# R-30 第二步再处理的两项，暂时**留在 main.py**（原因见 upstream/adapt.py 模块 docstring）：
# - parse_agent_payload        读模块全局 AGENT_TOOLS，而 frontend/scripts/check-agent-tools.mjs
#                              用正则把 `AGENT_TOOLS = {` 钉在了 main.py
# - convert_reference_to_data_url  是 async 协程，且依赖全局 asset_path（存储层）
#
# 第二步搬走这两个时，请把名字从本元组挪到 `MOVED_TO_UPSTREAM` —— 下面的用例会红，
# 那是**预期行为**，照着改即可。
STILL_IN_MAIN = (
    "parse_agent_payload",
    "convert_reference_to_data_url",
)

# 随 normalize_image_url 一起搬走的常量（R-29 的手法：常量跟着函数走）
MOVED_CONSTANTS = ("MAX_ASSET_BYTES",)


class TestMovedHelpersStillExposedFromMain:
    """R-29 `TestExtractedHelpers` 的同款断言：函数体搬走了，但调用点零改动。"""

    @pytest.mark.parametrize("name", MOVED_TO_UPSTREAM)
    def test_main_still_exposes_the_name(self, name):
        assert hasattr(backend, name), f"main 模块不再暴露 {name}，调用点会全部炸掉"
        assert callable(getattr(backend, name))

    @pytest.mark.parametrize("name", MOVED_TO_UPSTREAM)
    def test_main_exposes_the_very_same_object(self, name):
        """锁：main 上是 upstream 里的**同一个对象**，不是包装壳 / 重新定义的一份。"""
        assert getattr(backend, name) is getattr(adapt, name), (
            f"main.{name} 不是 upstream.adapt.{name} 本身 —— 搬迁后留了包装壳，是行为分叉的起点"
        )

    @pytest.mark.parametrize("name", MOVED_CONSTANTS)
    def test_constants_followed_the_function(self, name):
        assert getattr(backend, name, None) == getattr(adapt, name), (
            f"main.{name} 与 upstream.adapt.{name} 取值不一致"
        )

    def test_max_asset_mb_is_still_derived_in_main(self):
        """锁：`MAX_ASSET_MB` 仍由 `MAX_ASSET_BYTES` 派生（test_asset_routes_contract 用它拼文案）。"""
        assert backend.MAX_ASSET_MB == 50
        assert backend.MAX_ASSET_MB == backend.MAX_ASSET_BYTES // (1024 * 1024)


class TestNotYetMovedHelpers:
    """第二步的「待办清单」：这两项现在仍定义在 main.py。"""

    @pytest.mark.parametrize("name", STILL_IN_MAIN)
    def test_still_exposed_from_main(self, name):
        assert hasattr(backend, name), f"main 模块不再暴露 {name}"
        assert callable(getattr(backend, name))

    @pytest.mark.parametrize("name", STILL_IN_MAIN)
    def test_implementation_still_lives_in_main(self, name):
        """锁：实现还没搬走（搬走时本条会红 —— 那是提醒你更新本文件的分桶，不是 bug）。"""
        target = getattr(backend, name)
        assert getattr(target, "__module__", None) == backend.__name__, (
            f"{name} 的实现已经不在 main.py 了，请把名字从 STILL_IN_MAIN 挪到 MOVED_TO_UPSTREAM"
        )


class TestPackageBoundaries:
    def test_upstream_does_not_depend_on_main(self):
        """锁：upstream 包不得反向 import main。

        第二步搬 `request_*` 协程时，一旦 upstream 依赖了 main 就会形成循环导入
        （main 顶部 import upstream）。这条在第一步就先把方向钉住。
        """
        for path in sorted((BACKEND_DIR / "upstream").glob("*.py")):
            source = path.read_text(encoding="utf-8")
            assert "import main" not in source, f"{path.name} 反向依赖了 main"
            assert "from main" not in source, f"{path.name} 反向依赖了 main"

    def test_upstream_only_holds_stateless_helpers(self):
        """锁：upstream/ 里现在**没有**协程 —— 与「第一步只搬纯函数」的边界一致。

        第二步搬 request_* 时这条会红，那时应该改成「协程只能出现在 upstream/request*.py」
        之类的分模块约束，而不是直接删掉。
        """
        offenders = [
            name for name, value in vars(adapt).items()
            if inspect.iscoroutinefunction(value)
        ]
        assert not offenders, f"upstream/adapt.py 里出现了协程 {offenders}，第一步的边界被打破了"


class TestBehaviourSmoke:
    """轻量行为冒烟：只防「搬错了函数体」这种装配检查抓不到的低级错误。

    详细行为由既有用例覆盖（`test_batch2_security_fixes.py` 的 normalize_image_url、
    `test_api_settings.py` 的 classify_upstream_model），这里不重复铺开。
    """

    def test_classify_upstream_model(self):
        assert backend.classify_upstream_model("sora-2") == "video"
        assert backend.classify_upstream_model("gpt-image-2") == "image"
        assert backend.classify_upstream_model("gpt-5.5") == "text"

    def test_normalize_image_url(self):
        assert backend.normalize_image_url("https://x/y.png") == ""
        good = "data:image/png;base64," + "AAAA"
        assert backend.normalize_image_url(good) == good

    def test_convert_size_to_apimart(self):
        assert backend.convert_size_to_apimart(1024, 1024) == ("1:1", "1k")

class TestReferenceUrlDefenceInDepth:
    """[M-05] 非 image/* 的 data URL 必须在前置被拒，不得走到上游。

    注意这里锁的是**前置过滤**，不是 request_openai_image 内那段正则 —— 后者当前不可达
    （所有路径都先经 convert_reference_to_data_url），收紧它只是纵深防御。真正挡住攻击的
    是这一层，所以它必须有测试。
    """

    def test_non_image_data_url_is_rejected_before_reaching_upstream(self):
        from fastapi import HTTPException

        with pytest.raises(HTTPException) as excinfo:
            asyncio.run(backend.convert_reference_to_data_url("data:text/html;base64,PHNjcmlwdD4="))
        assert excinfo.value.status_code == 400, "非 image/* 的 data URL 必须被前置拒绝"

    def test_image_data_url_passes_and_returns_as_is(self):
        """对照：合法 image/* 应原样返回（确认上一条不是把正常路径一起挡了）。"""
        import base64

        payload = "data:image/png;base64," + base64.b64encode(b"\x89PNG").decode()
        assert asyncio.run(backend.convert_reference_to_data_url(payload)) == payload



if __name__ == "__main__":
    pytest.main([__file__])
