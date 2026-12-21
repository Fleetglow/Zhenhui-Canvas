"""Run the Electron desktop backend on the local loopback address."""

import asyncio
import mimetypes
import socket
import sys
import threading
from pathlib import Path


HOST = "127.0.0.1"
ROOT = Path(__file__).resolve().parents[1]
FRONTEND = Path(getattr(sys, "_MEIPASS", ROOT)) / "frontend" / "dist"


def main():
    # Electron reads both redirected streams as UTF-8 on Windows and macOS.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    with socket.socket() as listener:
        if sys.platform == "win32":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            # Let the OS assign a free port and keep the socket for Uvicorn.
            listener.bind((HOST, 0))
            listener.listen()
        except OSError as error:
            print(f"无法启动本地服务（{error}）。", file=sys.stderr)
            return 1

        if not (FRONTEND / "index.html").is_file() or not (FRONTEND / "canvas.html").is_file():
            print("找不到前端构建文件。请在 frontend 目录运行 npm run build 或重新安装。", file=sys.stderr)
            return 1

        return serve(listener)


def serve(listener):
    import uvicorn
    from starlette.staticfiles import StaticFiles

    if not getattr(sys, "frozen", False):
        sys.path.insert(0, str(ROOT))
    from backend.main import application

    app = application.app
    port = listener.getsockname()[1]

    @app.get("/__desktop/running-jobs", include_in_schema=False)
    async def running_jobs():
        return {"count": application.jobs.running_job_count()}

    # Windows 文件关联可能给模块脚本返回错误的 MIME 类型。
    mimetypes.add_type("text/javascript", ".js")
    app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="desktop-frontend")

    class DesktopServer(uvicorn.Server):
        async def startup(self, sockets=None):
            loop = asyncio.get_running_loop()
            parent_closed = threading.Event()

            def wait_for_parent():
                try:
                    sys.stdin.buffer.read()
                finally:
                    parent_closed.set()
                    try:
                        loop.call_soon_threadsafe(setattr, self, "should_exit", True)
                    except RuntimeError:
                        pass  # The event loop already closed after a startup failure.

            threading.Thread(target=wait_for_parent, daemon=True).start()
            await super().startup(sockets=sockets)
            if self.started and not self.should_exit and not parent_closed.is_set():
                print(f"ZHENHUI_READY {port}", flush=True)

    server = DesktopServer(uvicorn.Config(
        app, host=HOST, port=port, loop="asyncio", http="h11",
        ws="none", lifespan="on", log_config=None, access_log=False, timeout_graceful_shutdown=5,
    ))
    server.run(sockets=[listener])
    return 0 if server.started else 1


if __name__ == "__main__":
    raise SystemExit(main())
