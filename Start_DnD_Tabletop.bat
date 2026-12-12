@echo off
setlocal
cd /d "%~dp0"
title DnD-Tool - Local Wi-Fi Tabletop Server

echo ==============================================================
echo   DnD-Tool - Local Wi-Fi Tabletop Launcher
echo ==============================================================
echo.

if not exist ".venv\Scripts\python.exe" goto :needs_setup
if not exist ".venv\.deps_installed" goto :needs_setup
goto :launch

:needs_setup
echo First-time setup needed - running Setup_Windows.bat...
echo.
call "%~dp0Setup_Windows.bat" --no-launch
if errorlevel 1 goto :setup_failed
echo.
if not exist ".venv\Scripts\python.exe" goto :setup_failed
goto :launch

:setup_failed
echo.
echo [ERROR] Setup did not finish cleanly. See the error above.
echo.
pause
exit /b 1

:launch
echo Starting DnD-Tool server...
echo Tip: If Windows Firewall pops up, click "Allow access" on Private networks.
echo.
".venv\Scripts\python.exe" app.py --open %*
set "RUN_EXIT=%ERRORLEVEL%"

if "%RUN_EXIT%"=="0" goto :done
echo.
echo [ERROR] Server stopped with exit code %RUN_EXIT%.
echo If port 8000 is already in use, try: Start_DnD_Tabletop.bat --port 8080

:done
echo.
pause
exit /b %RUN_EXIT%
