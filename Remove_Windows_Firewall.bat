@echo off
setlocal
cd /d "%~dp0"
title DnD-Tool - Remove Windows Firewall Rule

set "PORT=8000"
if not "%~1"=="" set "PORT=%~1"

echo ==============================================================
echo   DnD-Tool - Remove Windows Firewall Rules
echo ==============================================================
echo.

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [ACTION REQUIRED] Right-click "Remove_Windows_Firewall.bat"
    echo and click "Run as administrator" to remove the firewall rule.
    echo.
    pause
    exit /b 1
)

netsh advfirewall firewall delete rule name="DnD-Tool Tabletop (TCP %PORT%)" >nul 2>&1
netsh advfirewall firewall delete rule name="DnD-Tool Tabletop Python" >nul 2>&1

echo Done! All DnD-Tool firewall rules for port %PORT% have been removed.
echo.
pause
exit /b 0
