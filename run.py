from contextlib import nullcontext
from pathlib import Path
from queue import Empty, Queue
import argparse
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "frontend"
NPM = shutil.which("npm.cmd") or shutil.which("npm")
NODE = shutil.which("node")
PYTHON = Path(sys.executable)

parser = argparse.ArgumentParser(description="启动甄绘画布")
parser.add_argument("--production", action="store_true", help="构建并使用前端构建版启动")
args = parser.parse_args()

# Redirected consoles may not support all characters in startup and backend logs.
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(errors='replace')

if not NPM or not NODE:
    raise SystemExit("[ERROR] 未找到 npm，请先安装 Node.js。")


def wait_for_backend(backend):
    ready = Queue()

    def relay_output():
        try:
            with backend.stdout:
                for line in backend.stdout:
                    marker, _, port = line.strip().partition(" ")
                    if marker == "ZHENHUI_READY" and port.isascii() and port.isdecimal() and len(port) <= 5 and 0 < int(port) <= 65535:
                        ready.put(int(port))
                    else:
                        print(line, end="", flush=True)
        finally:
            ready.put(None)

    threading.Thread(target=relay_output, daemon=True).start()
    try:
        return ready.get(timeout=10)
    except Empty:
        print("后端仍在启动，正在等待服务就绪；可按 Ctrl+C 退出。", flush=True)
    try:
        return ready.get(timeout=110)
    except Empty:
        raise SystemExit("[ERROR] 后端启动超时（120 秒），前端未启动。请查看上方日志。") from None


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


with (tempfile.TemporaryDirectory(prefix="zhenhui-preview-") if args.production else nullcontext()) as output_dir:
    output_args = ["--outDir", output_dir] if output_dir else []
    if output_dir and subprocess.run([NPM, "run", "build", "--", *output_args], cwd=FRONTEND).returncode:
        raise SystemExit("[ERROR] 前端构建失败，未启动服务。")

    print("Starting ZhenHui Canvas...")
    print(f"Using Python: {PYTHON}")
    print("Press Ctrl+C to stop.\n", flush=True)

    started_at = time.monotonic()
    backend = subprocess.Popen(
        [str(PYTHON), "-u", str(ROOT / "backend" / "main.py"), "--port", "0"],
        stdout=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if sys.platform == "win32" else 0,
        start_new_session=sys.platform != "win32",
    )
    frontend = None
    backend_failure = frontend_failure = None
    try:
        backend_port = wait_for_backend(backend)
        if backend_port is not None and backend.poll() is None:
            print(f"后端已就绪（{time.monotonic() - started_at:.1f} 秒），正在启动前端。", flush=True)
            # 直接管理 Vite，避免关闭 npm 外壳后仍留下前端进程。
            vite = str(FRONTEND / "node_modules" / "vite" / "bin" / "vite.js")
            frontend_command = [NODE, vite, "preview"] if args.production else [NODE, vite]
            frontend = subprocess.Popen(
                [*frontend_command, "--host", "127.0.0.1", *output_args], cwd=FRONTEND,
                env={**os.environ, "ZHENHUI_BACKEND_PORT": str(backend_port)},
            )
            while (backend_failure := backend.poll()) is None and (frontend_failure := frontend.poll()) is None:
                time.sleep(0.2)
        elif (backend_failure := backend.poll()) in (None, 0):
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
