@echo off
setlocal
cd /d "%~dp0"

echo ==============================================================
echo   DnD-Tool - Full Windows Setup (No Prerequisites Required)
echo ==============================================================
echo.
echo This will automatically:
echo   1. Install Python 3.12 if it is not installed on this PC
echo   2. Create a local .venv folder inside this project
echo   3. Install all required Python libraries from requirements.txt
echo   4. Verify everything is ready to host over local Wi-Fi
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup_windows.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] Setup encountered an error (code %EXIT_CODE%).
    echo See the message above or check HOW_TO_RUN.md for help.
    echo.
    pause
    exit /b %EXIT_CODE%
)

if /I "%~1"=="--no-launch" (
    exit /b 0
)

echo.
set /p "RUN_NOW=Setup complete! Start DnD-Tool right now? [Y/N]: "
if /I "%RUN_NOW%"=="Y" (
    call "%~dp0Start_DnD_Tabletop.bat"
) else (
    echo.
    echo All set! Whenever you want to play, double-click Start_DnD_Tabletop.bat.
    pause
)
