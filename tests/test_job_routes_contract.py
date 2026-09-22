# -*- coding: utf-8 -*-
"""两套 job 路由（图片生成 / Agent 对话）的端到端契约测试。

**为什么要先写这个**：计划 R-36 要把 `api/generation.py` 与 `api/agent.py` 里同构的
create/get/cancel 三件套抽成工厂，但此前这两条链路几乎**没有测试覆盖** —— 此时重构
等于无保护网（我已在第三、四批连续引入回归，代价都转嫁给了外部审查）。
本文件先把现有行为钉住，再谈重构。

风格沿用仓库既有约定：加载真实 `backend.app`、用 `TestClient`（回环 base_url，
否则会被 TrustedHostMiddleware 拒）。唯一"假"的是**任务执行器** —— 路由层的正确性
不依赖真实上游，而真实调用会带来网络依赖与时序不确定，属于典型的把单元测试写成
集成测试。

覆盖的行为（两套路由各一遍）：
- job_id 格式非法 → 400
- 查询不存在的任务 → 404
- 创建成功 → 200，状态为 generating，返回脱敏后的 job
- 重复创建同一 job_id → 幂等，不会重建任务
- 取消成功 → 200，状态为 cancelled
- 取消不存在的任务 → 202（预约取消：建任务时立即取消，闭合停止竞态窗口）
- 返回的 job 不含 request / projectId 等内部字段
"""

from __future__ import annotations

import importlib.util
import time
from pathlib import Path

import pytest

import warnings  # noqa: E402

# 与 test_image_generation_contract.py 保持一致，屏蔽 httpx 弃用告警噪音
warnings.filterwarnings(
    "ignore",
    message="Using `httpx` with `starlette.testclient` is deprecated.*",
    category=Warning,
)

from fastapi.testclient import TestClient  # noqa: E402

BACKEND = Path(__file__).resolve().parents[1] / "backend" / "main.py"
_spec = importlib.util.spec_from_file_location("zhenhui_canvas_job_routes_backend", BACKEND)
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)


backend = main.application


# MAX_PROMPT_LENGTH 定义在 models/schemas.py（main.py 只是使用者）
from models.schemas import MAX_PROMPT_LENGTH  # noqa: E402

VALID_JOB_ID = "job-test-0001"
GENERATION_PAYLOAD = {"platformId": "p1", "model": "m1", "prompt": "hello"}
AGENT_PAYLOAD = {
    "projectId": "a" * 32,
    "platformId": "p1",
    "model": "m1",
    "message": "hi",
}


async def _idle_generation_runner(job_id, request):  # pragma: no cover - 不应被真正依赖
    """占位执行器：保持任务为 generating，不触网、不改状态。"""
    return None


async def _idle_agent_runner(job_id, request):  # pragma: no cover - 同上
    return None


_JOB_STATE_NAMES = (
    "generation_jobs",
    "generation_tasks",
    "generation_job_cancels",
    "agent_chat_jobs",
    "agent_chat_tasks",
    "agent_chat_job_cancels",
    "generation_job_projects",
    "agent_chat_job_projects",
    "generation_job_index",
    "agent_chat_job_index",
)


def _clear_job_state() -> None:
    """清空 job 相关的模块级全局：内存字典 + job_id→project 索引 + project→job 索引。

    只清 `*_jobs` / `*_tasks` 不够：`load_job` 还会顺着索引把磁盘上的任务灌回内存
    （`load_persisted_job` 会写 `cache[job_id]`），索引残留同样会让下一个用例读到旧 job。
    磁盘那一半由 fixture 的**每用例独立数据目录**隔离。
    """
    for task in list(backend.runtime.generation_tasks.values()) + list(backend.runtime.agent_chat_tasks.values()):
        try:
            task.cancel()
        except RuntimeError:
            # 事件循环已随上一个 TestClient 关闭时 cancel 会抛，属于正常收尾
            pass
    for name in _JOB_STATE_NAMES:
        state = getattr(backend.runtime, name)
        assert isinstance(state, dict)
        state.clear()


@pytest.fixture
def client(monkeypatch, tmp_path):
    """真实 app + 假执行器 + **用例级**数据目录隔离。

    `app.state` 的依赖在 lifespan 中注册，所以必须以 `with` 进入 TestClient。
    """
    # 路由层不关心任务怎么跑，换掉执行器即可避免网络与真实生成逻辑
    monkeypatch.setattr(backend.jobs, "run_generation_job", _idle_generation_runner)
    monkeypatch.setattr(backend.jobs, "run_agent_chat_job", _idle_agent_runner)

    # 任务会**落盘**（agent 任务按 projectId 持久化到 <project>/agent-chat-tasks.json）。
    # conftest 只把数据目录隔离到「整个会话共享」的一个临时目录，用例之间仍会互相看见：
    # 上一个用例写下的 generating 任务，会在下一个用例的 lifespan 里被 restore_*_jobs
    # 标成 interrupted，使取消类断言读到脏状态（实测 TestAgentChatJobRoutes::test_cancel_then_get
    # 整文件跑失败、单独跑通过）。这里再给每个用例一份**独立数据目录**，从根上切断磁盘污染；
    # 内存侧（含各种索引）由 _clear_job_state 在前后各清一次。
    original_data_dir = backend.config.data_dir
    backend.storage.set_data_dir(tmp_path, persist=False)
    _clear_job_state()
    try:
        with TestClient(backend.app, base_url="http://127.0.0.1") as test_client:
            # app.state 缓存的是启动时绑定的函数对象，这里显式覆盖，确保走假执行器
            test_client.app.state.run_generation_job = _idle_generation_runner
            test_client.app.state.run_agent_chat_job = _idle_agent_runner
            yield test_client
    finally:
        _clear_job_state()
        backend.storage.set_data_dir(original_data_dir, persist=False)


def _assert_public_job(body: dict, job_id: str, *, extra_hidden=()):
    assert body["jobId"] == job_id
    for hidden in ("request", "projectId", *extra_hidden):
        assert hidden not in body, f"公开的任务对象不应包含内部字段 {hidden}"


class TestGenerationJobRoutes:
    BASE = "/api/generate/image/jobs"

    def test_invalid_job_id_rejected(self, client):
        response = client.post(f"{self.BASE}/bad_id!", json=GENERATION_PAYLOAD)
        assert response.status_code == 400

    def test_too_short_job_id_rejected(self, client):
        response = client.post(f"{self.BASE}/abc", json=GENERATION_PAYLOAD)
        assert response.status_code == 400

    def test_get_missing_job_returns_404(self, client):
        response = client.get(f"{self.BASE}/no-such-job")
        assert response.status_code == 404

    def test_create_then_get(self, client):
        created = client.post(f"{self.BASE}/{VALID_JOB_ID}", json=GENERATION_PAYLOAD)
        assert created.status_code == 200
        _assert_public_job(created.json(), VALID_JOB_ID, extra_hidden=("upstreamTasks",))
        assert created.json()["status"] == "generating"

        fetched = client.get(f"{self.BASE}/{VALID_JOB_ID}")
        assert fetched.status_code == 200
        assert fetched.json()["status"] == "generating"

    def test_create_is_idempotent(self, client):
        first = client.post(f"{self.BASE}/{VALID_JOB_ID}", json=GENERATION_PAYLOAD)
        assert first.status_code == 200
        started_at = backend.runtime.generation_jobs[VALID_JOB_ID]["startedAt"]
        keys_before = set(backend.runtime.generation_jobs)

        second = client.post(f"{self.BASE}/{VALID_JOB_ID}", json=GENERATION_PAYLOAD)
        assert second.status_code == 200
        # 已有任务时不重建：startedAt 保持不变，且第二次创建没有新增任何条目
        assert backend.runtime.generation_jobs[VALID_JOB_ID]["startedAt"] == started_at
        assert set(backend.runtime.generation_jobs) == keys_before

    def test_cancel_then_get(self, client):
        client.post(f"{self.BASE}/{VALID_JOB_ID}", json=GENERATION_PAYLOAD)
        cancelled = client.delete(f"{self.BASE}/{VALID_JOB_ID}")
        assert cancelled.status_code == 200
        assert cancelled.json()["status"] == "cancelled"

        fetched = client.get(f"{self.BASE}/{VALID_JOB_ID}")
        assert fetched.json()["status"] == "cancelled"

    def test_cancel_missing_job_reserves_cancellation(self, client):
        """[independent-review-High] 取消一个尚未创建的任务：返回 202 预约，而非 404。

        这是「停止语义不完整」竞态窗口的闭合点 —— 前端在 POST 还在途中时点的停止，
        现在会被后端记下，等任务创建时立即取消。
        """
        response = client.delete(f"{self.BASE}/no-such-job")
        assert response.status_code == 202
        assert response.json()["status"] == "cancel_reserved"

        # 预约后创建同一 jobId：任务应被立即标记 cancelled，且不启动执行器
        created = client.post(f"{self.BASE}/no-such-job", json=GENERATION_PAYLOAD)
        assert created.status_code == 200
        body = created.json()
        assert body["status"] == "cancelled", "有取消预约时，建任务应立刻取消，不应进入 generating"
        # 预约被消费后不应残留，且不应启动后台任务
        assert "no-such-job" not in backend.runtime.generation_job_cancels
        assert "no-such-job" not in backend.runtime.generation_tasks


class TestAgentChatJobRoutes:
    BASE = "/api/agent/chat/jobs"

    def test_invalid_job_id_rejected(self, client):
        response = client.post(f"{self.BASE}/bad_id!", json=AGENT_PAYLOAD)
        assert response.status_code == 400

    def test_get_missing_job_returns_404(self, client):
        response = client.get(f"{self.BASE}/no-such-job")
        assert response.status_code == 404

    def test_create_then_get(self, client):
        created = client.post(f"{self.BASE}/{VALID_JOB_ID}", json=AGENT_PAYLOAD)
        assert created.status_code == 200
        _assert_public_job(created.json(), VALID_JOB_ID)
        assert created.json()["status"] == "generating"

        fetched = client.get(f"{self.BASE}/{VALID_JOB_ID}")
        assert fetched.status_code == 200
        assert fetched.json()["status"] == "generating"

    def test_create_is_idempotent(self, client):
        client.post(f"{self.BASE}/{VALID_JOB_ID}", json=AGENT_PAYLOAD)
        started_at = backend.runtime.agent_chat_jobs[VALID_JOB_ID]["startedAt"]
        keys_before = set(backend.runtime.agent_chat_jobs)

        second = client.post(f"{self.BASE}/{VALID_JOB_ID}", json=AGENT_PAYLOAD)
        assert second.status_code == 200
        assert backend.runtime.agent_chat_jobs[VALID_JOB_ID]["startedAt"] == started_at
        assert set(backend.runtime.agent_chat_jobs) == keys_before

    def test_cancel_then_get(self, client):
        client.post(f"{self.BASE}/{VALID_JOB_ID}", json=AGENT_PAYLOAD)
        cancelled = client.delete(f"{self.BASE}/{VALID_JOB_ID}")
        assert cancelled.status_code == 200
        assert cancelled.json()["status"] == "cancelled"

        fetched = client.get(f"{self.BASE}/{VALID_JOB_ID}")
        assert fetched.json()["status"] == "cancelled"

    def test_cancel_missing_job_reserves_cancellation(self, client):
        """[independent-review-High] 取消一个尚未创建的任务：返回 202 预约，而非 404（对话侧）。"""
        response = client.delete(f"{self.BASE}/no-such-job")
        assert response.status_code == 202
        assert response.json()["status"] == "cancel_reserved"

        created = client.post(f"{self.BASE}/no-such-job", json=AGENT_PAYLOAD)
        assert created.status_code == 200
        body = created.json()
        assert body["status"] == "cancelled", "有取消预约时，建任务应立刻取消，不应进入 generating"
        assert "no-such-job" not in backend.runtime.agent_chat_job_cancels
        assert "no-such-job" not in backend.runtime.agent_chat_tasks


class TestJobPayloadValidation:
    """请求体本身的校验（两套路由共用 Pydantic 模型，这里各验一次入口）。"""

    def test_generation_rejects_oversized_prompt(self, client):
        payload = dict(GENERATION_PAYLOAD, prompt="x" * (MAX_PROMPT_LENGTH + 1))
        response = client.post(f"/api/generate/image/jobs/{VALID_JOB_ID}", json=payload)
        assert response.status_code == 422

    def test_agent_rejects_missing_message(self, client):
        payload = {key: value for key, value in AGENT_PAYLOAD.items() if key != "message"}
        response = client.post(f"/api/agent/chat/jobs/{VALID_JOB_ID}", json=payload)
        assert response.status_code == 422

    def test_generation_rejects_unknown_field(self, client):
        # extra="forbid"：拼写错误的字段应被拒绝，而不是静默忽略
        response = client.post(
            f"/api/generate/image/jobs/{VALID_JOB_ID}",
            json=dict(GENERATION_PAYLOAD, promptt="typo"),
        )
        assert response.status_code == 422


class TestCancelTerminalStateProtection:
    """[R-36] 已出结果的任务不能被 DELETE 抹成 cancelled。

    前端按 status 决定展示图片还是报错文案；把 success / error 改写成 cancelled
    等于让已经拿到的结果凭空消失，所以 `cancel_job` 对终态任务必须原样返回：
    不投递取消、不落盘、不刷新 completedAt。这条保护此前完全无用例覆盖。

    刻意**只钉 success / error**：`interrupted` 与 `cancelled` 是否也算终态
    （窄版 vs 宽版）是尚未拍板的语义选择，不把它锁死在测试里 —— 两种实现下
    本类都必须成立，将来无论往哪边收敛，用例都不需要跟着改。
    """

    def test_generation_success_job_is_not_rewritten(self, client):
        client.post(f"/api/generate/image/jobs/{VALID_JOB_ID}", json=GENERATION_PAYLOAD)
        backend.runtime.generation_jobs[VALID_JOB_ID].update({"status": "success", "completedAt": 1.0})

        body = client.delete(f"/api/generate/image/jobs/{VALID_JOB_ID}").json()
        assert body["status"] == "success", "已成功的任务不应被 DELETE 改写成 cancelled"
        assert body["completedAt"] == 1.0, "终态任务不应被刷新 completedAt"

    def test_agent_error_job_is_not_rewritten(self, client):
        client.post(f"/api/agent/chat/jobs/{VALID_JOB_ID}", json=AGENT_PAYLOAD)
        backend.runtime.agent_chat_jobs[VALID_JOB_ID].update({"status": "error", "completedAt": 2.0})

        body = client.delete(f"/api/agent/chat/jobs/{VALID_JOB_ID}").json()
        assert body["status"] == "error", "已失败的任务不应被 DELETE 改写成 cancelled"
        assert body["completedAt"] == 2.0, "终态任务不应被刷新 completedAt"

    def test_repeated_delete_is_idempotent(self, client):
        """重复 DELETE 一条已取消的任务：状态与 completedAt 都不再变动。

        `cancelled` 是否在终态集合里，是这次唯一「决定后才被钉住」的语义（此前
        窄版不含它，重复 DELETE 会重新走一遍取消并刷新 completedAt）。现在按
        team-lead 拍板的 `("success", "error", "cancelled")` 断言幂等 —— 若将来
        再改这个集合，这条会红，那是**预期行为**，请先确认语义变更再动它。
        """
        client.post(f"/api/generate/image/jobs/{VALID_JOB_ID}", json=GENERATION_PAYLOAD)
        first = client.delete(f"/api/generate/image/jobs/{VALID_JOB_ID}").json()
        assert first["status"] == "cancelled"

        second = client.delete(f"/api/generate/image/jobs/{VALID_JOB_ID}").json()
        assert second == first, "重复 DELETE 必须幂等：不得改写状态，也不得刷新 completedAt"


def test_public_job_hides_internal_fields_even_after_cancel(client):
    """脱敏对取消路径同样成立 —— 取消态的 job 里 request 仍在。"""
    client.post(f"/api/generate/image/jobs/{VALID_JOB_ID}", json=GENERATION_PAYLOAD)
    body = client.delete(f"/api/generate/image/jobs/{VALID_JOB_ID}").json()
    _assert_public_job(body, VALID_JOB_ID, extra_hidden=("upstreamTasks",))
    assert "error" in body
    assert time.time() >= body["completedAt"] - 1


if __name__ == "__main__":
    pytest.main([__file__])
