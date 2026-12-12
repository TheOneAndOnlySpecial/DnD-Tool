@echo off
setlocal
cd /d "%~dp0"

echo ==============================================================
echo   DnD-Tool - Local Wi-Fi Tabletop Launcher (Windows)
echo ==============================================================
echo.

REM Find Python (prefer py launcher, fallback to python)
set "PY_CMD="
where py >nul 2>nul && (
    py -3 --version >nul 2>nul && set "PY_CMD=py -3"
)
if not defined PY_CMD (
    where python >nul 2>nul && set "PY_CMD=python"
)

if not defined PY_CMD (
    echo [ERROR] Python 3 was not found on this computer.
    echo.
    echo Please install Python 3.10 or newer from https://www.python.org/downloads/
    echo IMPORTANT: On the first screen of the installer, check:
    echo   [x] Add python.exe to PATH
    echo.
    pause
    exit /b 1
)

REM Create isolated virtual environment on first run
if not exist ".venv\Scripts\python.exe" (
    echo Creating local Python environment (.venv) - first time only...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Could not create virtual environment.
        pause
        exit /b 1
    )
)

REM Install / verify required packages on first run
if not exist ".venv\.deps_installed" (
    echo Installing required packages (needs internet only on first run)...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>nul
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 (
        echo.
        echo [ERROR] Package installation failed. Check your internet connection for first-time setup.
        pause
        exit /b 1
    )
    echo ok > ".venv\.deps_installed"
)

echo Starting DnD-Tool server...
echo (If Windows Firewall pops up, click "Allow access" so players on Wi-Fi can join!)
echo.
".venv\Scripts\python.exe" app.py --open %*

echo.
pause
