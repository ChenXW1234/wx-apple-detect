<#
.SYNOPSIS
    Start the apple-maturity inference backend (FastAPI + uvicorn).

.DESCRIPTION
    All temp / cache directories are redirected into the workspace so the
    process never writes outside the repository (Windows sandbox friendly).

.EXAMPLE
    .\start.ps1
.EXAMPLE
    .\start.ps1 -Port 9000 -EnableCsp2
#>
param(
    [int]$Port = 8788,
    [string]$HostAddr = "0.0.0.0",
    [switch]$EnableCsp2
)

$ErrorActionPreference = "Stop"
$ServerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Workspace = Split-Path -Parent $ServerDir

$env:PIP_CACHE_DIR = "$Workspace\.pip-cache"
$env:TMP = "$Workspace\.tmp"
$env:TEMP = "$Workspace\.tmp"
$env:PYTHONPATH = "$Workspace\.tmp\pysite"   # sandbox tempfile shim (see .tmp\pysite\sitecustomize.py)
$env:MPLCONFIGDIR = "$Workspace\.tmp\mpl"
$env:YOLO_CONFIG_DIR = "$Workspace\.tmp\ultralytics"
$env:YOLO_OFFLINE = "1"
$env:APPLE_PORT = "$Port"
$env:PYTHONUTF8 = "1"
if ($EnableCsp2) { $env:APPLE_ENABLE_CSP2 = "1" }

foreach ($d in @($env:TMP, $env:MPLCONFIGDIR, $env:YOLO_CONFIG_DIR)) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

$Python = Join-Path $Workspace ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    throw "Python venv not found at $Python. Create it first (see README.md) or run server\scripts\setup_env.ps1."
}

Write-Host "Starting apple-maturity backend on http://${HostAddr}:$Port" -ForegroundColor Green
Write-Host "  health : http://127.0.0.1:$Port/api/health"
Write-Host "  detect : http://127.0.0.1:$Port/api/detect"
Write-Host "  onnx   : http://127.0.0.1:$Port/models/yolov8n_apple.onnx"
$lanIp = ""
try {
    $cand = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
        $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*"
    } | Sort-Object InterfaceMetric | Select-Object -First 1
    if ($cand) { $lanIp = [string]$cand.IPAddress }
} catch { $lanIp = "" }
if (-not $lanIp) {
    try {
        $cand = Get-CimInstance Win32_NetworkAdapterConfiguration -ErrorAction SilentlyContinue | Where-Object {
            $_.IPEnabled -and $_.DefaultIPGateway -and $_.IPAddress
        } | ForEach-Object {
            $_.IPAddress | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -notlike '169.254.*' }
        } | Select-Object -First 1
        if ($cand) { $lanIp = [string]$cand }
    } catch { $lanIp = "" }
}
if ($lanIp) {
    Write-Host "  LAN    : http://${lanIp}:$Port  (phone / DevTools; if IP changes update Server Address in the mini program)" -ForegroundColor Yellow
} else {
    Write-Host "  LAN    : run ipconfig, find the WiFi IPv4, then set Server Address to http://<that-ip>:$Port in the mini program" -ForegroundColor Yellow
}
Write-Host "  NOTE   : For voice TTS/ASR, start by double-clicking the desktop launcher cmd (or this window) and keep it open" -ForegroundColor Yellow
Set-Location $ServerDir
& $Python -m uvicorn app:app --host $HostAddr --port $Port
