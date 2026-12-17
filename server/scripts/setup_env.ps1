<#
.SYNOPSIS
    Reproducible setup of the workspace-local Python environment for the backend.

.DESCRIPTION
    Creates ``<workspace>\.venv`` from D:\miniconda\python.exe, installs pin-able
    CPU torch from the PyTorch CPU index and the API/ONNX stack from the default
    (Tsinghua) mirror.

    NOTE (Windows sandbox): ``tempfile.mkdtemp`` directories created by pip /
    venv get an ACL that the owning process cannot write to under the DSH
    sandbox. ``.tmp\pysite\sitecustomize.py`` redirects ``mkdtemp`` to
    ``os.makedirs`` and is enabled via PYTHONPATH.

.EXAMPLE
    .\setup_env.ps1
#>
param(
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$ScriptsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ServerDir = Split-Path -Parent $ScriptsDir
$Workspace = Split-Path -Parent $ServerDir

$env:PIP_CACHE_DIR = "$Workspace\.pip-cache"
$env:TMP = "$Workspace\.tmp"
$env:TEMP = "$Workspace\.tmp"
$env:PYTHONPATH = "$Workspace\.tmp\pysite"
$env:MPLCONFIGDIR = "$Workspace\.tmp\mpl"
$env:YOLO_CONFIG_DIR = "$Workspace\.tmp\ultralytics"
$env:YOLO_OFFLINE = "1"
$env:PYTHONUTF8 = "1"

foreach ($d in @($env:TMP, $env:MPLCONFIGDIR, $env:YOLO_CONFIG_DIR, "$Workspace\.pip-cache")) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

$Venv = Join-Path $Workspace ".venv"
$Python = Join-Path $Venv "Scripts\python.exe"
if ($Force -and (Test-Path $Venv)) { Remove-Item -Recurse -Force $Venv }

if (-not (Test-Path $Python)) {
    $BasePython = "D:\miniconda\python.exe"
    if (-not (Test-Path $BasePython)) { throw "base python not found: $BasePython" }
    & $BasePython -m venv --without-pip $Venv
    # bootstrap pip through the shim (ensurepip would fail inside the sandbox)
    & $BasePython -m pip --python $Python install -q pip setuptools wheel
}

& $Python -m pip install -q -r (Join-Path $ServerDir "requirements.txt")
Write-Host "environment ready: $Python" -ForegroundColor Green
& $Python -c "import torch, torchvision, ultralytics, fastapi, onnxruntime; print('torch', torch.__version__, '| ultralytics', ultralytics.__version__, '| onnxruntime', onnxruntime.__version__)"
