# -*- coding: utf-8 -*-
"""R-30 第一步：上游适配层纯函数搬迁后的「调用点零改动」契约。

**为什么要有这个文件**：R-30 要把 main.py 的上游 API 适配层（约 625 行）迁进
`backend/upstream/`。这类搬迁的风险不是"搬不动"，而是**搬完悄悄分叉**：main 里留了个
同名但不同实现的壳、或者函数体在搬迁中被顺手改了一行。两者都不会报错，只在特定数据下
暴露。

§7.2 之后不再要求 main 再导出这些符号（那会把 main 变成兼容壳）。
锁的是真实归属：

1. 纯函数在 `upstream.adapt`。`MAX_ASSET_MB` 仍由 `MAX_ASSET_BYTES` 派生。
2. 依赖实例状态的 `parse_agent_payload` / `convert_reference_to_data_url`
   在 `UpstreamService`，不在 main。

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
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)
from upstream.adapt import MAX_ASSET_BYTES
from upstream.adapt import classify_upstream_model
from upstream.adapt import convert_size_to_apimart
from upstream.adapt import normalize_image_url
import constants

backend = main.application

import upstream.adapt as adapt  # noqa: E402  (sys.path 已由 conftest 注入 backend/)


# R-30 第一步搬进 upstream/ 的纯函数
MOVED_TO_UPSTREAM = (
    "_ensure_key_decryptable",
    "extract_chat_content",
    "convert_size_to_apimart",
    "normalize_image_url",
    "classify_upstream_model",
)

# 依赖实例状态，在 UpstreamService 上，不在 adapt，也不在 main。
STILL_IN_MAIN = (
    "parse_agent_payload",
    "convert_reference_to_data_url",
)


class TestMovedHelpersLiveInAdapt:
    """纯函数在 upstream.adapt，main 不再挂兼容导出。"""

    @pytest.mark.parametrize("name", MOVED_TO_UPSTREAM)
    def test_adapt_exposes_the_callable(self, name):
        assert callable(getattr(adapt, name)), f"upstream.adapt 缺少 {name}"
        assert not hasattr(backend, name), f"main 仍挂着 {name}，拆分后不该再做兼容导出"

    def test_max_asset_mb_is_still_derived_in_main(self):
        """锁：`MAX_ASSET_MB` 仍由 `MAX_ASSET_BYTES` 派生（test_asset_routes_contract 用它拼文案）。"""
        assert constants.MAX_ASSET_MB == 50
        assert constants.MAX_ASSET_MB == MAX_ASSET_BYTES // (1024 * 1024)


class TestStatefulHelpersLiveOnUpstreamService:
    """依赖实例状态的两项在 UpstreamService，不在 main。"""

    @pytest.mark.parametrize("name", STILL_IN_MAIN)
    def test_lives_on_upstream_service(self, name):
        target = getattr(backend.upstream, name)
        assert callable(target)
        assert target.__func__.__module__ == "services.upstream"
        assert not hasattr(backend, name)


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
        assert classify_upstream_model("sora-2") == "video"
        assert classify_upstream_model("gpt-image-2") == "image"
        assert classify_upstream_model("gpt-5.5") == "text"

    def test_normalize_image_url(self):
        assert normalize_image_url("https://x/y.png") == ""
        good = "data:image/png;base64," + "AAAA"
        assert normalize_image_url(good) == good

    def test_convert_size_to_apimart(self):
        assert convert_size_to_apimart(1024, 1024) == ("1:1", "1k")

class TestReferenceUrlDefenceInDepth:
    """[M-05] 非 image/* 的 data URL 必须在前置被拒，不得走到上游。

    注意这里锁的是**前置过滤**，不是 request_openai_image 内那段正则 —— 后者当前不可达
    （所有路径都先经 convert_reference_to_data_url），收紧它只是纵深防御。真正挡住攻击的
    是这一层，所以它必须有测试。
    """

    def test_non_image_data_url_is_rejected_before_reaching_upstream(self):
        from fastapi import HTTPException

        with pytest.raises(HTTPException) as excinfo:
            asyncio.run(backend.upstream.convert_reference_to_data_url("data:text/html;base64,PHNjcmlwdD4="))
        assert excinfo.value.status_code == 400, "非 image/* 的 data URL 必须被前置拒绝"

    def test_image_data_url_passes_and_returns_as_is(self):
        """对照：合法 image/* 应原样返回（确认上一条不是把正常路径一起挡了）。"""
        import base64

        payload = "data:image/png;base64," + base64.b64encode(b"\x89PNG").decode()
        assert asyncio.run(backend.upstream.convert_reference_to_data_url(payload)) == payload



if __name__ == "__main__":
    pytest.main([__file__])
