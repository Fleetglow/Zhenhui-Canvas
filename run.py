from contextlib import nullcontext
from pathlib import Path
import argparse
import csv
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "frontend"
NPM = shutil.which("npm.cmd") or shutil.which("npm")
NODE = shutil.which("node")
PYTHON = Path(sys.executable)

parser = argparse.ArgumentParser(description="启动甄绘画布")
parser.add_argument("--production", action="store_true", help="构建并使用前端构建版启动")
args = parser.parse_args()

if not NPM or not NODE:
    raise SystemExit("[ERROR] 未找到 npm，请先安装 Node.js。")

def listener_pid(port, *, loopback_only=False):
    try:
        output = subprocess.check_output(
            ["netstat", "-ano", "-p", "tcp"],
            text=True,
            encoding="utf-8",
            errors="ignore",
            timeout=3,
        )
    except subprocess.TimeoutExpired:
        raise SystemExit("[ERROR] 检查服务端口超时，请重新运行启动命令。") from None
    for line in output.splitlines():
        parts = line.split()
        if len(parts) < 5 or parts[0] != "TCP" or parts[3] != "LISTENING":
            continue
        host, _, address_port = parts[1].rpartition(":")
        if address_port == str(port) and (not loopback_only or host in ("127.0.0.1", "0.0.0.0")):
            return int(parts[4])
    return None

def process_name(pid):
    output = subprocess.check_output(
        ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    row = next(csv.reader(output.splitlines()), [])
    return row[0].lower() if row else ""

def confirm_old_server(port, allowed_names):
    pid = listener_pid(port)
    if not pid:
        return
    name = process_name(pid)
    if name not in allowed_names:
        raise SystemExit(f"[ERROR] 端口 {port} 被 {name or '未知进程'}（PID {pid}）占用，请手动关闭。")
    prompt = f"端口 {port} 被旧进程 {name}（PID {pid}）占用。结束该进程并继续启动? [y/N] "
    if not sys.stdin or not sys.stdin.isatty():
        raise SystemExit(f"[ERROR] {prompt.strip()}非交互环境无法确认，请手动关闭后重试。")
    if input(prompt).strip().lower() != "y":
        raise SystemExit("[ERROR] 已取消：请手动关闭占用端口的进程后重试。")
    return pid


def stop_old_server(port, expected_pid):
    pid = listener_pid(port)
    if not pid:
        return
    if pid != expected_pid:
        raise SystemExit(f"[ERROR] 端口 {port} 的占用进程已变化，请重新运行启动命令。")
    print(f"Stopping old server on port {port} (PID {pid})...")
    subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], check=False, stdout=subprocess.DEVNULL)
    for _ in range(30):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) != 0:
                return
        time.sleep(0.1)
    raise SystemExit(f"[ERROR] 端口 {port} 未释放，无法启动新服务。")


def wait_for_backend(backend, started_at):
    # Uvicorn 完成启动恢复后才监听端口；不能把期间抢占端口的进程当成本次后端。
    warned = False
    while backend.poll() is None:
        pid = listener_pid(8000, loopback_only=True)
        if pid == backend.pid:
            return backend.poll() is None
        if pid is not None:
            raise SystemExit(f"[ERROR] 端口 8000 被其他进程（PID {pid}）占用，前端未启动。")
        elapsed = time.monotonic() - started_at
        if elapsed >= 120:
            raise SystemExit("[ERROR] 后端启动超时（120 秒），前端未启动。请查看上方日志。")
        if not warned and elapsed >= 10:
            print("后端仍在启动，正在等待服务就绪；可按 Ctrl+C 退出。", flush=True)
            warned = True
        time.sleep(0.2)
    return False


def stop_backend(backend):
    if backend.poll() is None:
        try:
            backend.send_signal(signal.CTRL_BREAK_EVENT if sys.platform == "win32" else signal.SIGINT)
        except OSError:
            # 进程可能已经退出；没有控制台时也只等待有限时间。
            pass
    try:
        backend.wait(timeout=15)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        backend.kill()
        backend.wait()


# 先确认所有端口。构建使用本次启动独占的目录，成功后再切换服务。
old_servers = {
    3004: confirm_old_server(3004, {"node.exe"}),
    8000: confirm_old_server(8000, {"python.exe", "python3.exe"}),
}
with (tempfile.TemporaryDirectory(prefix="zhenhui-preview-") if args.production else nullcontext()) as output_dir:
    output_args = ["--outDir", output_dir] if output_dir else []
    if output_dir and subprocess.run([NPM, "run", "build", "--", *output_args], cwd=FRONTEND).returncode:
        raise SystemExit("[ERROR] 前端构建失败，未启动服务。")
    for port, pid in old_servers.items():
        if listener_pid(port) not in (None, pid):
            raise SystemExit(f"[ERROR] 端口 {port} 的占用进程已变化，请重新运行启动命令。")
    for port, pid in old_servers.items():
        stop_old_server(port, pid)

    print("Starting ZhenHui Canvas...")
    print(f"Using Python: {PYTHON}")
    print("Press Ctrl+C to stop.\n", flush=True)

    started_at = time.monotonic()
    backend = subprocess.Popen(
        [str(PYTHON), str(ROOT / "backend" / "main.py")],
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if sys.platform == "win32" else 0,
        start_new_session=sys.platform != "win32",
    )
    frontend = None
    backend_failure = frontend_failure = None
    try:
        if wait_for_backend(backend, started_at):
            print(f"后端已就绪（{time.monotonic() - started_at:.1f} 秒），正在启动前端。", flush=True)
            # 直接管理 Vite，避免关闭 npm 外壳后仍留下前端进程。
            vite = str(FRONTEND / "node_modules" / "vite" / "bin" / "vite.js")
            frontend_command = [NODE, vite, "preview"] if args.production else [NODE, vite]
            frontend = subprocess.Popen(
                [*frontend_command, "--host", "127.0.0.1", "--port", "3004", *output_args], cwd=FRONTEND,
            )
            while (backend_failure := backend.poll()) is None and (frontend_failure := frontend.poll()) is None:
                time.sleep(0.2)
        elif (backend_failure := backend.poll()) == 0:
            raise SystemExit("[ERROR] 后端在就绪前已退出，请查看上方日志。")
    except KeyboardInterrupt:
        backend_failure = frontend_failure = None
    finally:
        try:
            if frontend is not None:
                if frontend.poll() is None:
                    frontend.terminate()
                try:
                    frontend.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    frontend.kill()
                    frontend.wait()
        finally:
            stop_backend(backend)

    if backend_failure not in (0, None):
        raise SystemExit(
            f"[ERROR] 后端进程异常退出（退出码 {backend_failure}），应用无法使用。\n"
            "        请查看上方日志，或 %APPDATA%\\ZhenHui Canvas\\zhenhui-canvas.log。"
        )
    if frontend_failure not in (0, None):
        raise SystemExit(f"[ERROR] 前端进程异常退出（退出码 {frontend_failure}），请查看上方日志。")
