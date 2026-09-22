# -*- coding: utf-8 -*-
"""`app.state` 依赖装配的契约测试（R-33 硬前置）。

**为什么要先写这个**：R-33 要把 `app.state` 上散落的依赖收进一个 `Deps` dataclass。
它改的是**机制**、影响面是**每一个请求**，而当前 `app.state` 的 5 个消费面里有 3 个
没有任何测试（`api/asset.py` 12 处取值 0 用例、`api/agent.py` 的 `POST /api/agent/chat`
0 用例）。此时动机制就是盲改 —— 装配错了不会报错，只会让某些路由在运行时 500 或返回 404。

本文件**不依赖被测路由有没有业务测试**，它只断言「装配」这一层，正好覆盖 R-33 的三个
真实失败模式：

1. **漏挂 key** —— `Deps` 少搬一个字段，对应路由才会炸（测试没覆盖到的路由就静默了）。
2. **装配错类型** —— 把函数赋成了 None、把 dict 赋成了函数；单纯判非空抓不到后者。
3. **装配成拷贝 / 快照** —— 写进 A 读自 B，或把路径固化成构造期的值。

刻意**只读运行时真实生效的东西**：依赖名从 `app.state` 枚举，要取用的 key 从路由闭包里
的 `JobRouteSpec` 实例读（不是复制粘贴一份 key 列表），将来改 spec 测试自动跟着变。
"""

from __future__ import annotations

import contextlib
import importlib.util
import re
import warnings
from dataclasses import fields
from pathlib import Path

import pytest

warnings.filterwarnings(
    "ignore",
    message="Using `httpx` with `starlette.testclient` is deprecated.*",
    category=Warning,
)

from fastapi.testclient import TestClient  # noqa: E402

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
BACKEND = BACKEND_DIR / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_deps_wiring_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)


backend = main.application

from api.job_routes import JobRouteSpec  # noqa: E402  (sys.path 已由 conftest 注入 backend/)


# ---------------------------------------------------------------------------
# 探测工具
# ---------------------------------------------------------------------------
def _registered_names(state):
    """枚举 `app.state` 上真实挂载的依赖名。

    Starlette 的 `State` 各版本内部容器不同（`_state` dict / 实例 `__dict__`），
    两种都试；拿不到就**大声失败**而不是返回空集合 —— 空集合会让下面所有
    「key 必须存在」的断言恒真，那是比失败更难发现的假绿。
    """
    internal = getattr(state, "_state", None)
    if isinstance(internal, dict) and internal:
        return set(internal)
    own = getattr(state, "__dict__", None)
    if isinstance(own, dict) and own:
        return set(own)
    raise AssertionError("无法枚举 app.state 上的依赖，装配断言已失焦（Starlette 内部实现变了？）")


def _iter_route_endpoints(routes):
    """递归展开所有路由的 endpoint。

    必须递归：`include_router` 在新版 FastAPI 里不再把子路由摊平进 `app.routes`，
    而是包成一个 `_IncludedRouter`（真路由藏在 `original_router.routes` 里）。只扫
    顶层会一个 job 路由都拿不到 —— 而那会让下面的 key 断言**空转变假绿**，所以这里
    连同旧版（直接摊平 / 嵌套 `.routes`）一起覆盖，并由调用方的守卫兜底。
    """
    for route in routes:
        endpoint = getattr(route, "endpoint", None)
        if callable(endpoint):
            yield endpoint
        for attr in ("original_router", "router"):
            inner = getattr(route, attr, None)
            if inner is not None and inner is not route:
                yield from _iter_route_endpoints(getattr(inner, "routes", []) or [])
        nested = getattr(route, "routes", None)
        if isinstance(nested, list):
            yield from _iter_route_endpoints(nested)


def _collect_job_route_specs():
    """从已注册路由的闭包里取出**运行时真正生效**的 JobRouteSpec。

    两个 spec 是在 `router.include_router(create_job_routes(JobRouteSpec(...)))` 里
    就地构造的，没有模块级名字可 import。改从闭包里取，好处是：给 spec 加字段、改
    key 名、新增第三套 job 路由，本文件都自动跟上，不需要同步改测试。
    """
    found: list = []
    for endpoint in _iter_route_endpoints(getattr(backend.app, "routes", [])):
        for cell in getattr(endpoint, "__closure__", None) or ():
            try:
                value = cell.cell_contents
            except ValueError:  # pragma: no cover - 空闭包单元
                continue
            if isinstance(value, JobRouteSpec) and value not in found:
                found.append(value)
    return found


# spec 里所有「指向 app.state 属性名」的字段（`*_key`）。同样不硬编码：
# 用 dataclass 字段推导，将来加 `foo_key` 会自动纳入断言。
_SPEC_KEY_FIELDS = tuple(field.name for field in fields(JobRouteSpec) if field.name.endswith("_key"))

# job_routes.py 里**不走 spec**、直接 `req.app.state.xxx` 取用的依赖。
_DIRECT_JOB_ROUTE_DEPS = ("ensure_job_slot",)

# 不是 runtime 同名容器、也不是 callable 的常量/客户端。
_NON_CALLABLE_EXCEPTIONS = frozenset({"http_client", "ASSET_TYPES", "IMAGE_MIME_EXTENSIONS"})

# ---------------------------------------------------------------------------
# [R-33 待办] 已确认「注册到 app.state 但没有任何 app.state 消费者」的死依赖。
#
# 两者都在 main.py 内部被直呼（`running_job_count()` / `_write_index(...)`），注册只是
# 历史遗留。这里是**白名单而不是断言失败**：写「每个字段都必须有消费者」现在就红，
# 那是阻碍而非保护。下面的用例只拦「新增死依赖」，R-33 收进 Deps 时若仍未清理，
# 请连同本白名单一并删掉。
_KNOWN_DEAD_WIRING = frozenset({"running_job_count", "_write_index"})


def _state_consumer_names():
    """扫描源码里所有 `xxx.app.state.NAME` 的**读取**（排除 `_app.state.NAME = ...` 赋值）。

    扫 `backend/main.py`、`backend/api/*.py`、`backend/routes/*.py`、`backend/services/*.py`：
    拆分后 app.state 消费面在路由与服务里，不再只在 main。
    动态取值（`getattr(req.app.state, spec.xxx_key)`）由 spec 的 `*_key` 字段补齐。
    """
    names = set()
    sources = [
        BACKEND_DIR / "main.py",
        *sorted((BACKEND_DIR / "api").glob("*.py")),
        *sorted((BACKEND_DIR / "routes").glob("*.py")),
        *sorted((BACKEND_DIR / "services").glob("*.py")),
    ]
    for path in sources:
        text = path.read_text(encoding="utf-8")
        # [T-01] 末尾的 `\b` 是必需的：`(\w+)(?!\s*=)` 遇到 `_app.state.ASSET_TYPES = ...`
        # 时负向前瞻会失败，正则随即**回溯**成 `ASSET_TYPE`（少一个字符）并匹配成功 ——
        # 于是赋值语句不但没被排除，还往集合里塞了一个**截断名**。截断名在 app.state 里
        # 并不存在，却会被当成"有人消费"，让真正的死依赖检测假绿（恒真守卫）。
        # 加 `\b` 后回溯到非单词边界处无法成立，赋值语句被正确整体排除。
        for match in re.finditer(r"\.state\.(\w+)\b(?!\s*=)", text):
            names.add(match.group(1))
    return names


@pytest.fixture(scope="module")
def app_state(tmp_path_factory):
    """进入真实 lifespan 后的 `app.state`。

    必须以 `with` 进入 TestClient：`app.state` 的依赖全在 lifespan 里注册。

    另外**必须先切到一份空数据目录**：lifespan 会跑 `restore_generation_jobs()` /
    `restore_agent_chat_jobs()`，conftest 的隔离目录是**整个会话共享**的，别的测试模块
    若在那里留下过 `status=generating` 的任务，恢复循环会把它灌进内存表甚至续接成真实
    任务，污染别的用例。
    """
    original = backend.config.data_dir
    backend.storage.set_data_dir(tmp_path_factory.mktemp("deps-wiring"), persist=False)
    try:
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            yield client.app.state
    finally:
        backend.storage.set_data_dir(original, persist=False)


@contextlib.contextmanager
def _isolated_client(directory):
    """在**指定的空数据目录**下运行一次真实 lifespan。"""
    original = backend.config.data_dir
    backend.storage.set_data_dir(directory, persist=False)
    try:
        with TestClient(backend.app, base_url="http://127.0.0.1") as client:
            yield client.app.state
    finally:
        backend.storage.set_data_dir(original, persist=False)


@pytest.fixture(scope="module")
def specs():
    found = _collect_job_route_specs()
    # 守卫：一个都找不到说明探测方式失效了，下面所有 key 断言会空转变假绿
    assert len(found) >= 2, f"未从路由闭包里取到 JobRouteSpec（找到 {len(found)} 个），装配断言已失焦"
    return found


# ---------------------------------------------------------------------------
# 1) key 齐全
# ---------------------------------------------------------------------------
class TestDeclaredKeysAreRegistered:
    def test_spec_key_fields_are_discoverable(self):
        """守卫：spec 的 `*_key` 字段推导必须有结果，否则本类所有用例会空转。"""
        assert _SPEC_KEY_FIELDS, "JobRouteSpec 里没有 `*_key` 字段，key 齐全性断言已失焦"

    @pytest.mark.parametrize("field_name", _SPEC_KEY_FIELDS or ("jobs_key",))
    def test_every_spec_key_is_registered(self, app_state, specs, field_name):
        """锁：两套 job 路由声明要取的每个 key 都必须真的挂在 `app.state` 上。

        R-33 把依赖搬进 `Deps` 时漏搬一个字段，只有**打到那条路由**才会暴露；
        而 `api/asset.py` 与 agent chat 目前没有业务测试 —— 这条用例替它们兜底。
        """
        for spec in specs:
            key = getattr(spec, field_name)
            assert key, f"{spec.label} 的 {field_name} 不能为空"
            assert hasattr(app_state, key), (
                f"{spec.label} 的 {field_name}='{key}' 未挂到 app.state —— "
                "R-33 搬迁时漏搬了依赖名"
            )

    def test_direct_job_route_deps_are_registered(self, app_state):
        """锁：job_routes.py 里不走 spec、直接按名取用的依赖也必须挂上。"""
        for name in _DIRECT_JOB_ROUTE_DEPS:
            assert hasattr(app_state, name), f"app.state 缺少被直接取用的依赖 {name}"

    def test_job_route_specs_cover_both_job_families(self, specs):
        """守卫：必须同时覆盖生成与 Agent 两套 spec，少一套等于半边没测。"""
        job_keys = {getattr(spec, "jobs_key") for spec in specs}
        assert "generation_jobs" in job_keys
        assert "agent_chat_jobs" in job_keys


# ---------------------------------------------------------------------------
# 2) 非 None + 形状正确
# ---------------------------------------------------------------------------
class TestDependencyShapes:
    def test_every_dependency_is_not_none(self, app_state):
        """锁：装配成 None 不会报错，只会在真正调用时 500（且只有被消费时才可见）。"""
        names = _registered_names(app_state)
        assert len(names) >= 20, f"app.state 上只有 {len(names)} 个依赖，lifespan 可能没跑起来"
        empty = sorted(name for name in names if getattr(app_state, name) is None)
        assert not empty, f"这些依赖被装配成了 None: {empty}"

    def test_dependency_types_match_module_globals(self, app_state):
        """锁：dict 没被换成函数、函数没被换成 dict。

        不写死一整张 key->类型 表（新增/改名就失效），而是按规则推导：
        与 backend 模块全局同名 -> 类型必须与那个全局一致；其余 -> 必须 callable。
        """
        problems = []
        for name in sorted(_registered_names(app_state)):
            value = getattr(app_state, name)
            module_attr = getattr(backend.runtime, name, None)
            if module_attr is not None:
                if type(value) is not type(module_attr):
                    problems.append(f"{name}: app.state 上是 {type(value).__name__}，模块全局是 {type(module_attr).__name__}")
            elif name not in _NON_CALLABLE_EXCEPTIONS and not callable(value):
                problems.append(f"{name}: 装配成了不可调用的 {type(value).__name__}")
        assert not problems, "依赖形状不对:\n  " + "\n  ".join(problems)

    def test_job_route_dependencies_are_callable(self, app_state, specs):
        """锁：job 路由取走的 load/persist/run/public 四件套必须可调用。

        R-31 之后这四个是 `JobStore` 的 bound method（不再是模块级函数）——
        若哪天被换成 dict 或 None，路由会在 create 的第一步就崩。
        """
        for spec in specs:
            for field_name in ("load_key", "persist_key", "run_key", "public_key"):
                key = getattr(spec, field_name)
                assert callable(getattr(app_state, key)), f"{spec.label} 的 {key} 必须可调用"


# ---------------------------------------------------------------------------
# 3) 对象同一性
# ---------------------------------------------------------------------------
class TestObjectIdentity:
    """防「写进 A 读自 B」。

    装配时顺手写了 `dict(...)` 拷贝，或把构造提前到全局定义之前，都会让
    job 创建成功（写进 A）但 GET 返回 404（读自 B）—— 不报错、不改状态码。
    """

    def test_memory_containers_are_the_same_object(self, app_state):
        for name in ("generation_jobs", "generation_tasks", "agent_chat_jobs", "agent_chat_tasks"):
            assert getattr(app_state, name) is getattr(backend.runtime, name), (
                f"app.state.{name} 必须是 backend.runtime.{name} 同一个对象，不能是拷贝"
            )

    def test_store_facades_track_the_live_stores(self, app_state):
        """锁：load / public 出口绑的是当前生效的 JobStore 实例（R-31 后是 bound method）。"""
        assert app_state.load_generation_job == backend.jobs.generation_store.load
        assert app_state.public_generation_job == backend.jobs.generation_store.public
        assert app_state.load_agent_chat_job == backend.jobs.agent_chat_store.load
        assert app_state.public_agent_chat_job == backend.jobs.agent_chat_store.public

    def test_writing_through_state_is_visible_to_the_module(self, app_state):
        """端到端地钉住同一性：经 app.state 写入的 job，模块侧必须立刻能看见。"""
        job_id = "deps-wiring-probe"
        try:
            app_state.generation_jobs[job_id] = {"status": "generating"}
            assert backend.runtime.generation_jobs.get(job_id) == {"status": "generating"}
        finally:
            backend.runtime.generation_jobs.pop(job_id, None)


# ---------------------------------------------------------------------------
# 4) 换数据目录后路径依赖不能固化成快照
# ---------------------------------------------------------------------------
class TestDataDirSwitch:
    def test_asset_path_follows_data_dir_switch(self, tmp_path):
        """锁：切数据目录后 `asset_path` 必须指向新目录，不能是构造期的固化值。

        `asset_path` 读的是模块全局（`set_data_dir` 用 `global` 重新绑定），所以它天然
        跟随切换；**但 `app.state.ASSET_TYPES` 是值快照**（`_app.state.ASSET_TYPES =
        ASSET_TYPES` 捕获的是切换前那个 set）。目前这条分叉没人走到（两者恰好都不随目录
        变化，且 `asset_path` 只用 `ASSET_TYPES` 做集合成员判断），所以这里**只锁正确行为、
        不把现状写成断言** —— 否则等于把 bug 固化成契约。

        [R-33 注意] 一旦把值在构造期固化进 `Deps`，这个分叉就从「潜在」变成「永久」，
        影响面也从 asset 一处扩到所有路径类依赖。
        """
        base = tmp_path / "before"
        switched = tmp_path / "after"
        with _isolated_client(base) as state:
            before = state.asset_path("output", "probe.png")
            backend.storage.set_data_dir(switched, persist=False)
            try:
                after = state.asset_path("output", "probe.png")
            finally:
                backend.storage.set_data_dir(base, persist=False)

        assert after != before, "切目录后 asset_path 仍返回旧路径 —— 依赖被固化成了构造期快照"
        assert after.is_relative_to(Path(tmp_path).resolve()), (
            f"asset_path 应落在新数据目录下，实际: {after}"
        )

    def test_asset_path_shape_is_stable_within_one_data_dir(self, tmp_path):
        """锁：同一数据目录下重复调用结果一致（不写死具体目录名，避免锚定实现细节）。"""
        with _isolated_client(tmp_path) as state:
            first = state.asset_path("output", "probe.png")
            second = state.asset_path("output", "probe.png")
        assert first == second
        assert first.name == "probe.png"
        assert first.parent.name == "output"


# ---------------------------------------------------------------------------
# 死依赖：只拦「新增」，不拦「存量」
# ---------------------------------------------------------------------------
class TestDeadWiring:
    def test_no_new_dead_dependency_is_added(self, app_state, specs):
        """锁：不允许**新增**无人消费的依赖（存量的两条见 `_KNOWN_DEAD_WIRING` 白名单）。

        消费面 = 源码里 `app.state.NAME` 的读取 + 两套 spec 声明要取的 key。
        """
        consumers = _state_consumer_names()
        # 守卫：扫不到消费者说明正则/路径失效了，下面的差集会把全部依赖判成死依赖
        assert len(consumers) >= 10, f"只扫到 {len(consumers)} 个 app.state 消费者，扫描可能已失焦"

        for spec in specs:
            consumers |= {getattr(spec, field_name) for field_name in _SPEC_KEY_FIELDS}

        dead = _registered_names(app_state) - consumers
        unexpected = dead - _KNOWN_DEAD_WIRING
        assert not unexpected, (
            f"新出现了注册到 app.state 却无人消费的依赖: {sorted(unexpected)}。"
            "要么补上消费方，要么别挂 —— 别让 R-33 把它们一起搬进 Deps。"
        )

    def test_consumer_scan_produces_no_truncated_names(self, app_state):
        """[T-01] 守卫：扫描不得产出「截断名」，否则死依赖检测会假绿。

        正则若发生回溯（`_app.state.ASSET_TYPES = ...` 被匹配成 `ASSET_TYPE`），
        截断名不在 app.state 里却被计入 consumers —— 真正的死依赖因此看起来
        「有人消费」，这条锁就会长期带洞。
        """
        consumers = _state_consumer_names()
        registered = _registered_names(app_state)
        bogus = {name for name in consumers if name not in registered}
        assert not bogus, (
            f"扫描产生了 app.state 里不存在的名字，疑似正则回溯截断或拼写错误: {sorted(bogus)}"
        )



if __name__ == "__main__":
    pytest.main([__file__])
