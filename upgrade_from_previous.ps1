# DnD-Tool Windows Upgrade & Previous Environment Connector
# Invoked automatically by Upgrade_From_Previous.bat with -ExecutionPolicy Bypass.

param(
    [string]$FromPath = "",
    [switch]$LinkVenv
)

$ErrorActionPreference = "Stop"
$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectDir

Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "  DnD-Tool - Upgrade from Previous Version" -ForegroundColor Cyan
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host ""

if (-not $FromPath) {
    Write-Host "Select your PREVIOUS DnD-Tool folder (where your old .venv and data live)..." -ForegroundColor Yellow
    try {
        Add-Type -AssemblyName System.Windows.Forms
        $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
        $dialog.Description = "Select your PREVIOUS DnD-Tool folder to import campaign data & Python environment"
        $dialog.ShowNewFolderButton = $false
        $res = $dialog.ShowDialog()
        if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {
            $FromPath = $dialog.SelectedPath
        }
    } catch {
        # Fallback to terminal prompt in headless/non-GUI shells
    }
}

if (-not $FromPath) {
    $FromPath = Read-Host "Paste the full path to your previous DnD-Tool folder (e.g. C:\Users\You\Desktop\DnD-Tool-v2.0)"
}

$FromPath = $FromPath.Trim().Trim('"')
if (-not $FromPath -or -not (Test-Path $FromPath)) {
    throw "Previous DnD-Tool folder not found: $FromPath"
}

if (-not $LinkVenv) {
    Write-Host ""
    Write-Host "How should the previous Python environment (.venv) be connected?" -ForegroundColor Cyan
    Write-Host "  [1] Copy into this new folder (Recommended - self-contained, fast & offline)"
    Write-Host "  [2] Connect directly to previous .venv (Instant, zero extra disk space)"
    Write-Host "  [3] Copy campaign data & maps only (run normal Setup for Python)"
    $modeChoice = Read-Host "Choose [1/2/3] (default 1)"
} else {
    $modeChoice = "2"
}

# Locate a Python 3.10+ interpreter (first check the previous .venv itself, then system Python!)
$pythonExe = $null
$prevVenvPy = Join-Path $FromPath ".venv\Scripts\python.exe"
$prevDirectPy = Join-Path $FromPath "Scripts\python.exe"
if (Test-Path $prevVenvPy) {
    $pythonExe = $prevVenvPy
} elseif (Test-Path $prevDirectPy) {
    $pythonExe = $prevDirectPy
} else {
    foreach ($name in @("py", "python", "python3")) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source -notlike "*\WindowsApps\*") {
            $pythonExe = $cmd.Source
            break
        }
    }
}

if (-not $pythonExe) {
    Write-Host "No existing Python detected yet - running Setup_Windows.bat first to install Python..." -ForegroundColor Yellow
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ProjectDir "setup_windows.ps1")
    $pythonExe = Join-Path $ProjectDir ".venv\Scripts\python.exe"
}

$upgradeArgs = @((Join-Path $ProjectDir "upgrade.py"), "--from", $FromPath)
if ($modeChoice -eq "2") {
    $upgradeArgs += "--link-venv"
} elseif ($modeChoice -eq "3") {
    $upgradeArgs += "--data-only"
}

Write-Host ""
Write-Host "Migrating your campaign database, maps, and Python environment..." -ForegroundColor Cyan
& $pythonExe @upgradeArgs
if ($LASTEXITCODE -ne 0) {
    throw "Upgrade script failed with exit code $LASTEXITCODE."
}

if ($modeChoice -eq "3") {
    Write-Host ""
    Write-Host "Running Setup for local Python environment..." -ForegroundColor Cyan
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ProjectDir "setup_windows.ps1")
}

Write-Host ""
Write-Host "Upgrade complete! Everything is ready to load just as it was before." -ForegroundColor Green
exit 0
