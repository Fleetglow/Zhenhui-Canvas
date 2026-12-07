from contextlib import nullcontext
from pathlib import Path
import argparse
import csv
import shutil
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

def listener_pid(port):
    output = subprocess.check_output(
        ["netstat", "-ano", "-p", "tcp"],
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    for line in output.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[0] == "TCP" and parts[1].rsplit(":", 1)[-1] == str(port) and parts[3] == "LISTENING":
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
    print("Visit: http://127.0.0.1:3004/")
    print("Press Ctrl+C to stop.\n")

    backend = subprocess.Popen([str(PYTHON), str(ROOT / "backend" / "main.py")])
    frontend = None
    try:
        frontend_command = (
            [NODE, str(FRONTEND / "node_modules" / "vite" / "bin" / "vite.js"), "preview"]
            if args.production else [NPM, "run", "dev", "--"]
        )
        frontend = subprocess.Popen(
            [*frontend_command, "--host", "127.0.0.1", "--port", "3004", *output_args], cwd=FRONTEND,
        )
        while backend.poll() is None and frontend.poll() is None:
            time.sleep(0.2)
    except KeyboardInterrupt:
        pass
    finally:
        # [P0-7] 保留后端退出码，区分异常退出和正常关闭。
        backend_failure = backend.poll()
        processes = (frontend, backend) if frontend is not None else (backend,)
        for process in processes:
            if process.poll() is None:
                process.terminate()
        for process in processes:
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()

    if backend_failure not in (0, None):
        raise SystemExit(
            f"[ERROR] 后端进程异常退出（退出码 {backend_failure}），应用无法使用。\n"
            "        请查看上方日志，或 %APPDATA%\\ZhenHui Canvas\\zhenhui-canvas.log。"
        )
