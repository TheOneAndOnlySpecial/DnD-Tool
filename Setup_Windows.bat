@echo off
setlocal
cd /d "%~dp0"
title DnD-Tool - Windows Setup

echo ==============================================================
echo   DnD-Tool - Full Windows Setup
echo ==============================================================
echo.

if /I not "%~1"=="--no-launch" (
    set "IS_UPGRADE="
    set /p "IS_UPGRADE=Upgrading from an older DnD-Tool folder? Import previous data & .venv? [Y/N] (default N): "
    if /I "%IS_UPGRADE%"=="Y" (
        call "%~dp0Upgrade_From_Previous.bat"
        exit /b %ERRORLEVEL%
    )
    echo.
)

echo This will automatically:
echo   1. Install Python 3.12 if it is not installed on this PC
echo   2. Create a local .venv folder inside this project
echo   3. Install all required Python libraries from requirements.txt
echo   4. Verify everything is ready to host over local Wi-Fi
echo   5. Optionally set your numeric DM PIN (max 6 digits)
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup_windows.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" goto :failed
if /I "%~1"=="--no-launch" exit /b 0

echo.
"%~dp0.venv\Scripts\python.exe" -m server.pin_cli --interactive

echo.
set "RUN_NOW="
set /p "RUN_NOW=Setup complete! Start DnD-Tool right now? [Y/N]: "
if /I "%RUN_NOW%"=="Y" goto :launch_now

echo.
echo All set! Whenever you want to play, double-click Start_DnD_Tabletop.bat.
echo.
pause
exit /b 0

:launch_now
call "%~dp0Start_DnD_Tabletop.bat"
exit /b %ERRORLEVEL%

:failed
echo.
echo [ERROR] Setup encountered an error - exit code %EXIT_CODE%.
echo See the message above or check HOW_TO_RUN.md for help.
echo.
pause
exit /b %EXIT_CODE%
