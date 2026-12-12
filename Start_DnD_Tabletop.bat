@echo off
setlocal
cd /d "%~dp0"

echo ==============================================================
echo   DnD-Tool - Local Wi-Fi Tabletop Launcher (Windows)
echo ==============================================================
echo.

REM If first-time setup has not run yet, automatically run Setup_Windows.bat!
if not exist ".venv\.deps_installed" (
    echo First-time launch detected - running automatic setup...
    echo.
    call "%~dp0Setup_Windows.bat" --no-launch
    if errorlevel 1 (
        echo.
        echo [ERROR] Automatic setup did not finish. Please check the error above.
        pause
        exit /b 1
    )
    echo.
)

if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] Local Python environment (.venv) is missing. Running setup...
    call "%~dp0Setup_Windows.bat" --no-launch
    if errorlevel 1 exit /b 1
)

echo Starting DnD-Tool server...
echo (If Windows Firewall pops up, click "Allow access" so players on Wi-Fi can join!)
echo.
".venv\Scripts\python.exe" app.py --open %*

echo.
pause
