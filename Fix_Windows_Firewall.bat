@echo off
setlocal
cd /d "%~dp0"
title DnD-Tool - Windows Firewall Helper (Tightly Scoped)

set "PORT=8000"
if not "%~1"=="" set "PORT=%~1"
set "VENV_PY=%~dp0.venv\Scripts\python.exe"
if not exist "%VENV_PY%" if exist "%~dp0.dnd_linked_venv" (
    set /p VENV_PY=<"%~dp0.dnd_linked_venv"
)

echo ==============================================================
echo   DnD-Tool - Tightly Scoped Windows Firewall Helper (TCP %PORT%)
echo ==============================================================
echo.

:: Check for Administrator privileges
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [ACTION REQUIRED] This helper needs Administrator permission
    echo to add a Windows Defender Firewall rule.
    echo.
    echo How to run it:
    echo   1. Close this window.
    echo   2. Right-click "Fix_Windows_Firewall.bat"
    echo   3. Click "Run as administrator"
    echo.
    pause
    exit /b 1
)

if not exist "%VENV_PY%" (
    echo [ACTION REQUIRED] Local virtual environment not found yet:
    echo   %VENV_PY%
    echo.
    echo For maximum security, this script binds the firewall rule strictly
    echo to this folder's .venv\Scripts\python.exe (never opening port %PORT%
    echo for arbitrary programs).
    echo.
    echo Please run Setup_Windows.bat (or Upgrade_From_Previous.bat) once first,
    echo then re-run this script.
    echo.
    pause
    exit /b 1
)

echo [1/3] Removing any older DnD-Tool firewall rules...
netsh advfirewall firewall delete rule name="DnD-Tool Tabletop (TCP %PORT%)" >nul 2>&1
netsh advfirewall firewall delete rule name="DnD-Tool Tabletop Python" >nul 2>&1

echo [2/3] Adding ONE tightly scoped inbound rule:
echo       Program:  %VENV_PY%
echo       Protocol: TCP  ^|  Port: %PORT%  ^|  Profile: Private, Domain
echo       (Public Wi-Fi networks remain completely blocked!)
netsh advfirewall firewall add rule name="DnD-Tool Tabletop (TCP %PORT%)" dir=in action=allow program="%VENV_PY%" protocol=TCP localport=%PORT% profile=private,domain >nul
if %errorlevel% neq 0 (
    echo [ERROR] Could not add Windows Firewall rule.
    pause
    exit /b 1
)

echo [3/3] Checking your current Wi-Fi / LAN IPv4 addresses...
echo.
powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object InterfaceAlias, IPAddress | Format-Table -AutoSize"
echo.
echo ==============================================================
echo   DONE! Only this folder's Python on TCP port %PORT% is allowed,
echo   and ONLY on Private/Domain networks.
echo.
echo   IMPORTANT: Make sure your home Wi-Fi is set to "Private network":
echo   Windows Settings ^> Network ^& internet ^> Wi-Fi ^> Your Network
echo   ^> Network profile type ^> Private network
echo.
echo   To remove this rule anytime, run Remove_Windows_Firewall.bat
echo   as administrator.
echo ==============================================================
echo.
pause
exit /b 0
