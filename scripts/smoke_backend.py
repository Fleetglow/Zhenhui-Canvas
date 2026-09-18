#!/usr/bin/env python
"""[P0-10] 发布前后端冒烟脚本（CI 一键执行）。

流程：真启动后端 → GET /api/health（非 200 即失败）→ GET /api/projects →
GET /api/settings → 保存项目并读回校验 → 关闭后端。

    python scripts/smoke_backend.py

退出码：0 全部通过 / 1 断言失败 / 2 启动或就绪超时。

隔离：脚本把 APPDATA 与数据目录都指到临时目录（子进程内 patch AppConfig.load，
与 tests/conftest.py 同一手法），**绝不读写真实用户数据目录**；结束后清理临时目录。
超时：每个等待步骤都有显式上限，超时报出「哪一步 + 等待秒数 + 子进程输出尾部」。
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from collections import deque
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"

STARTUP_TIMEOUT = 60.0  # 等 /api/health 就绪
REQUEST_TIMEOUT = 15.0  # 单次 HTTP 请求
SHUTDOWN_TIMEOUT = 10.0  # 等子进程退出


class SmokeFailure(Exception):
    """冒烟断言失败（含超时）。"""


def log(message: str) -> None:
    # Windows runner 默认 stdout 是 cp1252，print 中文字符会抛 UnicodeEncodeError；
    # PYTHONIOENCODING 只影响子进程环境，父进程在这里也要显式 reconfigure。
    # reconfigure 是 Python 3.7+ 的 API，本仓库基线 Python 3.10 满足。
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    print(message, flush=True)


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def wait_port_closed(port: int, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) != 0:
                return True
        time.sleep(0.1)
    return False


# ---------------------------------------------------------------------------
# 子进程模式：真启动 uvicorn（配置目录/数据目录全部落在临时目录）
# ---------------------------------------------------------------------------
def run_child(tmp_root: Path, port: int) -> None:
    os.environ["APPDATA"] = str(tmp_root / "appdata")
    (tmp_root / "appdata").mkdir(parents=True, exist_ok=True)
    data_dir = tmp_root / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    sys.path.insert(0, str(BACKEND_DIR))
    from utils.config import AppConfig  # noqa: PLC0415

    original_load = AppConfig.load

    def isolated_load(cls, custom_data_dir=None):  # type: ignore[no-untyped-def]
        return original_load(custom_data_dir=data_dir)

    AppConfig.load = classmethod(isolated_load)

    import uvicorn  # noqa: PLC0415

    import main as backend  # noqa: PLC0415

    log(f"[child] 数据目录: {backend.config.data_dir}")
    uvicorn.run(backend.app, host="127.0.0.1", port=port, log_level="warning")


# ---------------------------------------------------------------------------
# 父进程模式：启动 → 校验 → 关闭
# ---------------------------------------------------------------------------
def spawn_child(tmp_root: Path, port: int) -> tuple[subprocess.Popen, deque]:
    environment = dict(os.environ)
    environment["APPDATA"] = str(tmp_root / "appdata")
    environment["NO_PROXY"] = "127.0.0.1,localhost"
    environment["no_proxy"] = "127.0.0.1,localhost"
    environment["PYTHONIOENCODING"] = "utf-8"

    process = subprocess.Popen(
        [sys.executable, str(Path(__file__).resolve()), "--child", "--port", str(port), "--tmp", str(tmp_root)],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=environment,
        cwd=str(REPO_ROOT),
    )
    output: deque = deque(maxlen=200)

    def pump() -> None:
        assert process.stdout is not None
        for line in process.stdout:
            output.append(line.rstrip("\n"))

    threading.Thread(target=pump, daemon=True).start()
    return process, output


def output_tail(output: deque, lines: int = 25) -> str:
    return "\n".join(list(output)[-lines:]) or "(子进程无输出)"


def wait_ready(client, process: subprocess.Popen, output: deque, timeout: float) -> dict:
    deadline = time.monotonic() + timeout
    last_error = ""
    while True:
        # 每次探测都按「剩余额度」限时：否则单次 TCP connect 会因 Windows 的 SYN 重传
        # 阻塞到 ~1s，把整个 deadline 拖过去（实测过），超时就不再是硬上限。
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        if process.poll() is not None:
            raise SmokeFailure(
                f"后端进程在就绪前退出（退出码 {process.returncode}）。子进程输出：\n{output_tail(output)}"
            )
        try:
            response = client.get("/api/health", timeout=max(0.1, min(REQUEST_TIMEOUT, remaining)))
        except Exception as error:  # noqa: BLE001 - 连接未就绪属预期
            last_error = f"{type(error).__name__}: {error}"
            time.sleep(0.3)
            continue
        # 健康检查非 200 即失败（含降级：说明数据目录不可用，冒烟不允许带病通过）
        if response.status_code != 200:
            raise SmokeFailure(
                f"[超时/失败] GET /api/health 返回 {response.status_code}（期望 200）：{response.text[:400]}\n"
                f"子进程输出：\n{output_tail(output)}"
            )
        return response.json()
    raise SmokeFailure(
        f"[超时] 等待后端就绪超过 {timeout:.0f}s：GET /api/health 始终未返回 200。\n"
        f"最后一次错误：{last_error}\n子进程输出：\n{output_tail(output)}"
    )


def expect(condition: bool, message: str) -> None:
    if not condition:
        raise SmokeFailure(message)


def run_checks(client) -> None:
    # 1) /api/projects：索引可读，含活跃项目
    response = client.get("/api/projects", timeout=REQUEST_TIMEOUT)
    expect(response.status_code == 200, f"GET /api/projects 返回 {response.status_code}：{response.text[:300]}")
    index = response.json()
    project_id = index.get("activeProjectId")
    expect(bool(project_id), f"GET /api/projects 缺少 activeProjectId：{json.dumps(index, ensure_ascii=False)[:300]}")
    log(f"  PASS  GET /api/projects（activeProjectId={project_id}）")

    # 2) /api/settings：设置可读
    response = client.get("/api/settings", timeout=REQUEST_TIMEOUT)
    expect(response.status_code == 200, f"GET /api/settings 返回 {response.status_code}：{response.text[:300]}")
    expect(isinstance(response.json(), dict), "GET /api/settings 返回值不是对象")
    log("  PASS  GET /api/settings")

    # 3) 保存项目 → 读回校验（含 P0-3 内层字段与未知字段保留）
    node = {
        "id": 1,
        "type": "prompt",
        "x": 10,
        "y": 20,
        "data": {"promptHeight": 116.5, "text": "冒烟测试", "smokeUnknownField": "keep-me"},
    }
    payload = {
        "version": 1,
        "revision": 0,
        "nodes": [node],
        "connections": [{"fromNodeId": 1, "toNodeId": 1}],
        "viewport": {"x": 0, "y": 0, "scale": 1},
    }
    response = client.put(f"/api/projects/{project_id}", json=payload, timeout=REQUEST_TIMEOUT)
    expect(response.status_code == 200, f"PUT /api/projects/{project_id} 返回 {response.status_code}：{response.text[:300]}")
    revision = response.json().get("revision")
    expect(isinstance(revision, int) and revision >= 1, f"保存返回的 revision 非法：{response.text[:200]}")
    log(f"  PASS  PUT /api/projects/{project_id}（revision={revision}）")

    response = client.get(f"/api/projects/{project_id}", timeout=REQUEST_TIMEOUT)
    expect(response.status_code == 200, f"GET /api/projects/{project_id} 返回 {response.status_code}：{response.text[:300]}")
    saved = response.json()
    expect(len(saved.get("nodes") or []) == 1, f"读回节点数不对：{json.dumps(saved, ensure_ascii=False)[:300]}")
    saved_node = saved["nodes"][0]
    expect(saved_node.get("data", {}).get("promptHeight") == 116.5,
           f"promptHeight 未按 float 往返：{saved_node.get('data')!r}")
    expect(saved_node.get("data", {}).get("smokeUnknownField") == "keep-me",
           f"未知字段被丢弃：{saved_node.get('data')!r}")
    expect(len(saved.get("connections") or []) == 1, "连线未往返")
    expect(saved.get("revision") == revision, f"读回 revision={saved.get('revision')} 与保存返回 {revision} 不一致")
    log("  PASS  GET /api/projects/{id}（节点/连线/未知字段/revision 往返一致）")

    # 4) 活跃项目入口 /api/project 同样可用
    response = client.get("/api/project", timeout=REQUEST_TIMEOUT)
    expect(response.status_code == 200, f"GET /api/project 返回 {response.status_code}：{response.text[:300]}")
    log("  PASS  GET /api/project")


def main() -> int:
    parser = argparse.ArgumentParser(description="甄绘画布后端冒烟测试")
    parser.add_argument("--child", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--tmp", type=str, default="")
    parser.add_argument("--startup-timeout", type=float, default=STARTUP_TIMEOUT)
    args = parser.parse_args()

    if args.child:
        run_child(Path(args.tmp), args.port)
        return 0

    try:
        import httpx
    except ImportError:
        log("[FAIL] 缺少 httpx，请先 pip install -r backend/requirements.lock")
        return 1

    port = args.port or free_port()
    tmp_root = Path(tempfile.mkdtemp(prefix="zhenhui-smoke-"))
    process = None
    log(f"冒烟开始：port={port} tmp={tmp_root}")
    try:
        process, output = spawn_child(tmp_root, port)
        client = httpx.Client(base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=REQUEST_TIMEOUT)
        with client:
            log(f"  等待后端就绪（上限 {args.startup_timeout:.0f}s）…")
            started_at = time.monotonic()
            health = wait_ready(client, process, output, args.startup_timeout)
            expect(health.get("status") == "ok", f"/api/health 状态非 ok：{json.dumps(health, ensure_ascii=False)[:300]}")
            log(f"  PASS  GET /api/health -> {json.dumps(health, ensure_ascii=False)}"
                f"（就绪耗时 {time.monotonic() - started_at:.2f}s）")
            run_checks(client)
        log("冒烟通过 ✅")
        return 0
    except SmokeFailure as failure:
        log(f"[FAIL] {failure}")
        return 1
    except Exception as error:  # noqa: BLE001
        log(f"[FAIL] 未预期错误 {type(error).__name__}: {error}")
        return 1
    finally:
        if process is not None and process.poll() is None:
            log("  关闭后端进程…")
            process.terminate()
            try:
                process.wait(timeout=SHUTDOWN_TIMEOUT)
            except subprocess.TimeoutExpired:
                log(f"[WARN] 后端 {SHUTDOWN_TIMEOUT:.0f}s 内未退出，强制结束")
                process.kill()
                process.wait(timeout=SHUTDOWN_TIMEOUT)
        wait_port_closed(port, 5.0)
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
