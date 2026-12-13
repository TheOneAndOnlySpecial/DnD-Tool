@echo off
setlocal
cd /d "%~dp0"
title DnD-Tool - Windows Firewall Helper

set "PORT=8000"
if not "%~1"=="" set "PORT=%~1"

echo ==============================================================
echo   DnD-Tool - Windows Firewall Helper (TCP Port %PORT%)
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

echo [1/3] Removing any older DnD-Tool firewall rules for port %PORT%...
netsh advfirewall firewall delete rule name="DnD-Tool Tabletop (TCP %PORT%)" >nul 2>&1
netsh advfirewall firewall delete rule name="DnD-Tool Tabletop Python" >nul 2>&1

echo [2/3] Allowing inbound TCP port %PORT% on Private and Domain networks...
netsh advfirewall firewall add rule name="DnD-Tool Tabletop (TCP %PORT%)" dir=in action=allow protocol=TCP localport=%PORT% profile=private,domain >nul
if %errorlevel% neq 0 (
    echo [ERROR] Could not add TCP port %PORT% rule.
    pause
    exit /b 1
)

if exist "%~dp0.venv\Scripts\python.exe" (
    echo       Also allowing local .venv\Scripts\python.exe on Private/Domain networks...
    netsh advfirewall firewall add rule name="DnD-Tool Tabletop Python" dir=in action=allow program="%~dp0.venv\Scripts\python.exe" profile=private,domain >nul
)

echo [3/3] Checking your current Wi-Fi / LAN IPv4 addresses...
echo.
powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object InterfaceAlias, IPAddress | Format-Table -AutoSize"
echo.
echo ==============================================================
echo   DONE! Windows Firewall now allows TCP port %PORT% on Private
echo   and Domain networks.
echo.
echo   IMPORTANT: Also verify your Wi-Fi is set to "Private network":
echo   Windows Settings ^> Network ^& internet ^> Wi-Fi ^> Your Network
echo   ^> Network profile type ^> Private network
echo.
echo   Players should open: http://^<Your-Wi-Fi-IPv4^>:%PORT%
echo   (Make sure to type http:// and NOT https://)
echo   For more help, see WIFI_TROUBLESHOOTING.md
echo ==============================================================
echo.
pause
exit /b 0
