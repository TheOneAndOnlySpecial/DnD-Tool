@echo off
setlocal
cd /d "%~dp0"
title DnD-Tool - Upgrade from Previous Version

echo ==============================================================
echo   DnD-Tool - Upgrade & Import Previous Install
echo ==============================================================
echo.
echo Point this wizard at your PREVIOUS DnD-Tool folder to:
echo   1. Copy your campaign database, players, sheets & uploaded maps
echo   2. Connect or copy your previous Python .venv (fast & offline!)
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0upgrade_from_previous.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" goto :failed

echo.
set "RUN_NOW="
set /p "RUN_NOW=Upgrade finished! Start DnD-Tool right now? [Y/N]: "
if /I "%RUN_NOW%"=="Y" goto :launch_now

echo.
echo All set! Double-click Start_DnD_Tabletop.bat whenever you are ready to play.
echo.
pause
exit /b 0

:launch_now
call "%~dp0Start_DnD_Tabletop.bat"
exit /b %ERRORLEVEL%

:failed
echo.
echo [ERROR] Upgrade did not complete - exit code %EXIT_CODE%.
echo.
pause
exit /b %EXIT_CODE%
