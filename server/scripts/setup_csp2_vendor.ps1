<#
.SYNOPSIS
    Build the patched vendored ultralytics used by the optional csp2 engine.

.DESCRIPTION
    The csp2_gloattn_best.pt checkpoint contains custom modules (CSP2, GloAttn,
    C2BAM...) that only exist after applying
    apple_maturity_detection_v1\code\patch\ultralytics_improvements.patch to
    ultralytics.

    To keep the main .venv stock (and the default two-stage engine safe) the
    patch is applied to a copy under server\vendor\csp2. When the backend is
    started with -EnableCsp2 / APPLE_ENABLE_CSP2=1, inference\config.py puts that
    directory in front of sys.path before importing ultralytics.

    Note: the patch's ultralytics/data/build.py hunk targets the training data
    loader and does not apply to ultralytics 8.4.237 (upstream refactor); it is
    excluded because inference does not use it. Everything else applies cleanly.

.EXAMPLE
    .\setup_csp2_vendor.ps1
#>
param(
    [string]$Patch = "C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\code\patch\ultralytics_improvements.patch",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$ScriptsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ServerDir = Split-Path -Parent $ScriptsDir
$Workspace = Split-Path -Parent $ServerDir
$VenvUl = Join-Path $Workspace ".venv\Lib\site-packages\ultralytics"
$Vendor = Join-Path $ServerDir "vendor\csp2"
$VendorUl = Join-Path $Vendor "ultralytics"

if (-not (Test-Path $VenvUl)) { throw "ultralytics not installed in .venv: $VenvUl" }
if (-not (Test-Path $Patch)) { throw "patch not found: $Patch" }

if ((Test-Path $VendorUl) -and -not $Force) {
    Write-Host "vendored ultralytics already exists: $VendorUl (use -Force to rebuild)"
} else {
    if (Test-Path $VendorUl) { Remove-Item -Recurse -Force $VendorUl }
    New-Item -ItemType Directory -Force -Path $Vendor | Out-Null
    Copy-Item $VenvUl $VendorUl -Recurse -Force
    Push-Location $Vendor
    try {
        & git apply --exclude=ultralytics/data/build.py $Patch
        if ($LASTEXITCODE -ne 0) { throw "git apply failed with exit code $LASTEXITCODE" }
        Write-Host "patch applied to $VendorUl" -ForegroundColor Green
    } finally {
        Pop-Location
    }
}

$env:PYTHONPATH = $Vendor
$env:YOLO_CONFIG_DIR = "$Workspace\.tmp\ultralytics"
$env:MPLCONFIGDIR = "$Workspace\.tmp\mpl"
$env:YOLO_OFFLINE = "1"
$env:PYTHONUTF8 = "1"
& (Join-Path $Workspace ".venv\Scripts\python.exe") -c @"
import ultralytics
from ultralytics.nn.modules.block import CSP2, GloAttn
print('vendored ultralytics:', ultralytics.__file__)
print('custom modules import OK (CSP2, GloAttn)')
"@
