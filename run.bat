@echo off
cd /d "%~dp0"

py -3 --version >nul 2>&1
if not errorlevel 1 (
  py -3 run.py
  goto :end
)

python --version >nul 2>&1
if not errorlevel 1 (
  python run.py
  goto :end
)

echo [ERROR] No working Python found.
echo Please install Python 3.10 or newer.

:end
echo.
echo ZhenHui Canvas stopped.
pause
