"""Run the Electron desktop backend on the local loopback address."""

import asyncio
import mimetypes
import os
import socket
import sys
import threading
from contextlib import asynccontextmanager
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
    from fastapi import HTTPException
    from pydantic import BaseModel
    from starlette.staticfiles import StaticFiles

    if not getattr(sys, "frozen", False):
        sys.path.insert(0, str(ROOT))
    os.environ["ZHENHUI_DESKTOP"] = "1"
    from backend.main import application
    from utils.data_lock import DataDirectoryBusy

    app = application.app
    port = listener.getsockname()[1]
    lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def report_startup_error(app):
        try:
            async with lifespan(app):
                yield
        except DataDirectoryBusy as error:
            print(error, file=sys.stderr, flush=True)
            raise

    app.router.lifespan_context = report_startup_error

    @app.get("/__desktop/running-jobs", include_in_schema=False)
    async def running_jobs():
        return {"count": application.jobs.running_job_count()}

    class StartupDirectory(BaseModel):
        directory: str | None = None

    @app.post("/__desktop/storage-directory", include_in_schema=False)
    async def set_startup_directory(choice: StartupDirectory):
        try:
            target = Path(choice.directory).expanduser() if choice.directory else application.config.data_dir
            restart = application.storage.choose_startup_directory(target.resolve())
        except (OSError, ValueError) as error:
            raise HTTPException(400, "无法保存数据目录，请检查路径及写入权限") from error
        return {"restart": restart}

    # Windows 文件关联可能给模块脚本返回错误的 MIME 类型。
    mimetypes.add_type("text/javascript", ".js")
    app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="desktop-frontend")

    class DesktopServer(uvicorn.Server):
        async def startup(self, sockets=None):
            try:
                await super().startup(sockets=sockets)
            except SystemExit:
                if not self.lifespan.should_exit:
                    raise
                # Recent Uvicorn versions exit directly on lifespan startup failures.
                self.should_exit = True
            if not self.started or self.should_exit:
                return

            loop = asyncio.get_running_loop()
            parent_closed = threading.Event()
            parent_stdin = sys.stdin.fileno()

            def wait_for_parent():
                try:
                    # Wait for EOF without holding Python's stdin buffer lock during shutdown.
                    while os.read(parent_stdin, 4096):
                        pass
                finally:
                    parent_closed.set()
                    try:
                        loop.call_soon_threadsafe(setattr, self, "should_exit", True)
                    except RuntimeError:
                        pass  # The event loop has already closed.

            threading.Thread(target=wait_for_parent, daemon=True).start()
            if not parent_closed.is_set():
                print(f"ZHENHUI_READY {port}", flush=True)

    server = DesktopServer(uvicorn.Config(
        app, host=HOST, port=port, loop="asyncio", http="h11",
        ws="none", lifespan="on", log_config=None, access_log=False, timeout_graceful_shutdown=5,
    ))
    server.run(sockets=[listener])
    return 0 if server.started else 1


if __name__ == "__main__":
    raise SystemExit(main())
