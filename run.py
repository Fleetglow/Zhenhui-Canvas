from pathlib import Path
import csv
import shutil
import socket
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "frontend"
NPM = shutil.which("npm.cmd") or shutil.which("npm")
PYTHON = Path(sys.executable)

if not NPM:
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

def stop_old_server(port, allowed_names):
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
    print(f"Stopping old {name} on port {port} (PID {pid})...")
    subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], check=False, stdout=subprocess.DEVNULL)
    for _ in range(30):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) != 0:
                return
        time.sleep(0.1)

stop_old_server(3004, {"node.exe"})
stop_old_server(8000, {"python.exe", "python3.exe"})

print("Starting ZhenHui Canvas...")
print(f"Using Python: {PYTHON}")
print("Visit: http://127.0.0.1:3004/")
print("Press Ctrl+C to stop.\n")

backend = subprocess.Popen([str(PYTHON), str(ROOT / "backend" / "main.py")])
frontend = subprocess.Popen(
    [NPM, "run", "dev", "--", "--host", "127.0.0.1", "--port", "3004"],
    cwd=FRONTEND,
)

backend_failed = False
try:
    while backend.poll() is None and frontend.poll() is None:
        time.sleep(0.2)
    # [P0-7] 循环因后端退出而结束时记录退出码；此前只静默继续，用户只看到页面连不上。
    backend_failed = backend.poll() not in (0, None)
except KeyboardInterrupt:
    pass
finally:
    for process in (frontend, backend):
        if process.poll() is None:
            process.terminate()
    for process in (frontend, backend):
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.kill()

if backend_failed:
    raise SystemExit(
        f"[ERROR] 后端进程异常退出（退出码 {backend.returncode}），应用无法使用。\n"
        "        请查看上方日志，或 %APPDATA%\\ZhenHui Canvas\\zhenhui-canvas.log。"
    )
