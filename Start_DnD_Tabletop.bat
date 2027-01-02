@echo off
setlocal
cd /d "%~dp0"
title DnD-Tool - Local Wi-Fi Tabletop Server

echo ==============================================================
echo   DnD-Tool - Local Wi-Fi Tabletop Launcher
echo ==============================================================
echo.

set "PY_EXE="

:: 1. Prefer local .venv inside this folder
if exist ".venv\Scripts\python.exe" if exist ".venv\.deps_installed" (
    set "PY_EXE=%~dp0.venv\Scripts\python.exe"
    goto :launch
)

:: 2. Support linked previous .venv created by Upgrade_From_Previous.bat (--link-venv)
if exist ".dnd_linked_venv" (
    set /p LINKED_PY=<".dnd_linked_venv"
)
if defined LINKED_PY if exist "%LINKED_PY%" (
    set "PY_EXE=%LINKED_PY%"
    echo Using linked Python environment: %PY_EXE%
    goto :launch
)

:needs_setup
echo First-time setup needed - running Setup_Windows.bat...
echo (Tip: Upgrading from an older folder? Run Upgrade_From_Previous.bat to import your data & .venv!)
echo.
call "%~dp0Setup_Windows.bat" --no-launch
if errorlevel 1 goto :setup_failed
echo.
if exist ".venv\Scripts\python.exe" (
    set "PY_EXE=%~dp0.venv\Scripts\python.exe"
    goto :launch
)
goto :setup_failed

:setup_failed
echo.
echo [ERROR] Setup did not finish cleanly. See the error above.
echo.
pause
exit /b 1

:launch
set "OPEN_FLAG=--open"
echo %* | findstr /C:"--no-open" >nul && set "OPEN_FLAG="
echo Starting DnD-Tool server...
echo Tip: If Windows Firewall pops up, click "Allow access" on Private networks.
echo Tip: Type "update" in this window to verify SHA-256 ^& install the latest release.
echo.
"%PY_EXE%" app.py %OPEN_FLAG% %*
set "RUN_EXIT=%ERRORLEVEL%"

if "%RUN_EXIT%"=="42" (
    echo.
    echo ==============================================================
    echo   Applying verified DnD-Tool update ^(server stopped safely^)...
    echo ==============================================================
    "%PY_EXE%" -m server.updater --apply
    if errorlevel 1 (
        echo.
        echo [WARNING] Update could not be applied cleanly. Restarting previous version...
    ) else (
        echo.
        echo [OK] Update applied! Restarting DnD-Tool...
    )
    echo.
    cmd /c ""%~f0" --no-open %*"
    exit /b %ERRORLEVEL%
)

if "%RUN_EXIT%"=="0" goto :done
echo.
echo [ERROR] Server stopped with exit code %RUN_EXIT%.
echo If port 8000 is already in use, try: Start_DnD_Tabletop.bat --port 8080

:done
echo.
pause
exit /b %RUN_EXIT%
