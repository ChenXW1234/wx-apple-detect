<#
.SYNOPSIS
    One-click test runner for the apple-maturity inference backend.

.DESCRIPTION
    Sets every workspace-local cache/temp variable, then runs the pytest suite
    (which boots the real FastAPI app and real checkpoints).

.EXAMPLE
    .\run_tests.ps1
#>
param([string]$Filter = "")

$ErrorActionPreference = "Stop"
$TestsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ServerDir = Split-Path -Parent $TestsDir
$Workspace = Split-Path -Parent $ServerDir

$env:PIP_CACHE_DIR = "$Workspace\.pip-cache"
$env:TMP = "$Workspace\.tmp"
$env:TEMP = "$Workspace\.tmp"
$env:PYTHONPATH = "$Workspace\.tmp\pysite"
$env:MPLCONFIGDIR = "$Workspace\.tmp\mpl"
$env:YOLO_CONFIG_DIR = "$Workspace\.tmp\ultralytics"
$env:YOLO_OFFLINE = "1"
$env:PYTHONUTF8 = "1"

foreach ($d in @($env:TMP, $env:MPLCONFIGDIR, $env:YOLO_CONFIG_DIR)) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

$Python = Join-Path $Workspace ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) { throw "venv not found: run server\scripts\setup_env.ps1 first" }

Set-Location $ServerDir
# Unique basetemp: a stale pytest temp root from another sandbox session has
# ACLs this session cannot read, so never reuse the default .tmp/pytest-of-*.
$RunId = [guid]::NewGuid().ToString("N").Substring(0, 10)
$BaseTemp = Join-Path $env:TMP "pytest-$RunId"
$pytestArgs = @("-m", "pytest", "tests", "-v", "-p", "no:cacheprovider", "--basetemp", $BaseTemp)
if ($Filter) { $pytestArgs += @("-k", $Filter) }
& $Python @pytestArgs
exit $LASTEXITCODE
