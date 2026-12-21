"""Package the desktop sidecar on the target operating system."""

import platform
import subprocess
import sys
from pathlib import Path


DESKTOP = Path(__file__).resolve().parent
ROOT = DESKTOP.parent
FRONTEND = ROOT / "frontend" / "dist"
BUILD = DESKTOP / "build"


def main():
    if len(sys.argv) > 1:
        machine = platform.machine().lower()
        arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "i386": "ia32", "i686": "ia32", "x86": "ia32"}.get(machine, machine)
        if arch != sys.argv[1]:
            raise SystemExit(f"Python（{arch}）和 Node.js（{sys.argv[1]}）架构不一致，请使用同一种架构打包。")

    if not (FRONTEND / "index.html").is_file() or not (FRONTEND / "canvas.html").is_file():
        raise SystemExit("找不到前端构建文件。请先在 frontend 目录运行 npm run build。")

    # Storage dialogs import Tk only on demand; reject runtimes that can build a broken package.
    try:
        from tkinter import Tcl, TclError, filedialog
    except ImportError as error:
        raise SystemExit(f"当前 Python 缺少 Tk，无法打包目录选择及导出功能：{error}") from error
    try:
        Tcl().eval("package ifneeded Tk [info patchlevel]")
    except TclError as error:
        raise SystemExit(f"当前 Python 的 Tcl/Tk 无法初始化：{error}") from error

    work = BUILD / "pyinstaller"
    result = subprocess.run([
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--onedir", "--console",
        "--name", "backend", "--distpath", str(BUILD),
        "--workpath", str(work), "--specpath", str(work),
        "--paths", str(ROOT), "--paths", str(ROOT / "backend"),
        "--add-data", f"{FRONTEND}:frontend/dist",
        "--add-data", f"{ROOT / 'backend' / 'services' / 'inspiration_reference.json'}:services",
        "--hidden-import", "uvicorn.protocols.http.h11_impl",
        "--hidden-import", "uvicorn.loops.asyncio",
        "--hidden-import", "uvicorn.lifespan.on",
        str(DESKTOP / "serve.py"),
    ], cwd=ROOT)
    if result.returncode:
        return result.returncode

    suffix = ".exe" if sys.platform == "win32" else ""
    output = BUILD / "backend"
    (output / f"backend{suffix}").replace(output / f"zhenhui-backend{suffix}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
