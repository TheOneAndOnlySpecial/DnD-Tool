# DnD-Tool Zero-Prerequisite Windows Installer
# Works on a fresh Windows 10 / 11 PC with nothing installed except Windows.
# Invoked automatically by Setup_Windows.bat with -ExecutionPolicy Bypass.

$ErrorActionPreference = "Stop"
$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectDir

function Test-ValidPython {
    param([string]$Exe, [string[]]$PrefixArgs = @())
    if (-not $Exe) { return $false }
    try {
        $argsList = @()
        if ($PrefixArgs.Count -gt 0) { $argsList += $PrefixArgs }
        $argsList += @("-c", "import sys; assert sys.version_info >= (3, 10); print(sys.executable)")
        $out = & $Exe @argsList 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) {
            return $out.Trim()
        }
    } catch {
        return $false
    }
    return $false
}

function Find-Python310Plus {
    # 1. Check py launcher
    $pyCmd = Get-Command py -ErrorAction SilentlyContinue
    if ($pyCmd) {
        $found = Test-ValidPython -Exe $pyCmd.Source -PrefixArgs @("-3")
        if ($found) { return $found }
    }

    # 2. Check PATH python / python3 (ignoring WindowsApps Store stub)
    foreach ($name in @("python", "python3")) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source -notlike "*\WindowsApps\*") {
            $found = Test-ValidPython -Exe $cmd.Source
            if ($found) { return $found }
        }
    }

    # 3. Check standard per-user and system install locations directly
    $searchDirs = @(
        "$env:LOCALAPPDATA\Programs\Python\Python313",
        "$env:LOCALAPPDATA\Programs\Python\Python312",
        "$env:LOCALAPPDATA\Programs\Python\Python311",
        "$env:LOCALAPPDATA\Programs\Python\Python310",
        "$env:ProgramFiles\Python313",
        "$env:ProgramFiles\Python312",
        "$env:ProgramFiles\Python311",
        "$env:ProgramFiles\Python310"
    )
    foreach ($dir in $searchDirs) {
        $candidate = Join-Path $dir "python.exe"
        if (Test-Path $candidate) {
            $found = Test-ValidPython -Exe $candidate
            if ($found) { return $found }
        }
    }
    return $null
}

Write-Host "[1/4] Checking for Python 3.10+..." -ForegroundColor Cyan
$pythonExe = Find-Python310Plus

if (-not $pythonExe) {
    Write-Host "      Python 3.10+ not found. Installing Python 3.12 automatically (no admin required)..." -ForegroundColor Yellow

    # Attempt A: Windows Package Manager (winget)
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
        Write-Host "      Trying winget (Python.Python.3.12)..."
        try {
            & $winget.Source install -e --id Python.Python.3.12 --scope user --silent --accept-package-agreements --accept-source-agreements
            $pythonExe = Find-Python310Plus
        } catch {
            Write-Host "      winget install did not complete; falling back to official python.org installer..." -ForegroundColor Yellow
        }
    }

    # Attempt B: Direct official installer from python.org (per-user silent install)
    if (-not $pythonExe) {
        $pyVersion = "3.12.8"
        $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "amd64" }
        $url = "https://www.python.org/ftp/python/$pyVersion/python-$pyVersion-$arch.exe"
        $installer = Join-Path $env:TEMP "python-$pyVersion-$arch.exe"

        Write-Host "      Downloading official Python $pyVersion ($arch) from python.org..."
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $url -OutFile $installer -UseBasicParsing

        Write-Host "      Installing Python $pyVersion silently for current user (takes ~30 seconds)..."
        $proc = Start-Process -FilePath $installer -ArgumentList "/quiet", "InstallAllUsers=0", "PrependPath=1", "Include_pip=1", "Include_test=0", "Include_launcher=1" -Wait -PassThru
        Remove-Item -Path $installer -Force -ErrorAction SilentlyContinue

        if ($proc.ExitCode -ne 0) {
            throw "Python installer exited with code $($proc.ExitCode). You can also install Python manually from https://www.python.org/downloads/ (check 'Add python.exe to PATH')."
        }

        # Refresh PATH for current session and locate newly installed python.exe
        $env:PATH = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
        $pythonExe = Find-Python310Plus
    }

    if (-not $pythonExe) {
        throw "Python was installed, but could not be detected yet. Please close this window and double-click Setup_Windows.bat once more."
    }
}

Write-Host "      Using Python: $pythonExe" -ForegroundColor Green

Write-Host ""
Write-Host "[2/4] Creating local virtual environment (.venv)..." -ForegroundColor Cyan
$venvPython = Join-Path $ProjectDir ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    & $pythonExe -m venv (Join-Path $ProjectDir ".venv")
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $venvPython)) {
        throw "Failed to create virtual environment (.venv)."
    }
}
Write-Host "      Virtual environment ready." -ForegroundColor Green

Write-Host ""
Write-Host "[3/4] Installing required Python libraries from requirements.txt..." -ForegroundColor Cyan
& $venvPython -m pip install --upgrade pip --quiet
& $venvPython -m pip install -r (Join-Path $ProjectDir "requirements.txt")
if ($LASTEXITCODE -ne 0) {
    throw "pip install failed. Please make sure you have an internet connection for this one-time setup."
}

Write-Host ""
Write-Host "[4/4] Verifying installed libraries..." -ForegroundColor Cyan
& $venvPython -c "import fastapi, uvicorn, multipart, wsproto, PIL; print('      All dependencies verified (FastAPI, Uvicorn, python-multipart, wsproto, Pillow)!')"
if ($LASTEXITCODE -ne 0) {
    throw "Dependency verification failed."
}

Set-Content -Path (Join-Path $ProjectDir ".venv\.deps_installed") -Value "ok" -Encoding ASCII

Write-Host ""
Write-Host "==============================================================" -ForegroundColor Green
Write-Host "  DnD-Tool Setup Completed Successfully!" -ForegroundColor Green
Write-Host "  You can now run offline anytime via Start_DnD_Tabletop.bat" -ForegroundColor Green
Write-Host "==============================================================" -ForegroundColor Green
exit 0
