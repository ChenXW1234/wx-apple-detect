"""Shared configuration for the apple-maturity inference backend.

All paths can be overridden with environment variables so the service can be
deployed without editing code:

    APPLE_WEIGHTS_DIR        directory holding the legacy .pt checkpoints
    APPLE_DETECTOR_WEIGHTS   explicit detector checkpoint (wins over everything)
    APPLE_CLASSIFIER_WEIGHTS explicit stage-2 crop classifier (optional)
    APPLE_ENABLE_TWO_STAGE   "1" = load the old ResNet18 classifier (default "0")
    APPLE_ENGINE             default engine for /api/detect: "det" (default) | "two-stage"
    APPLE_ARTIFACT_DIR       directory for exported ONNX models / reports
    APPLE_TMP_DIR            workspace directory used for temp files (sandbox safe)
    APPLE_DEVICE             cpu (default) or cuda

Model deployment history (docs/assets/MODEL_DEPLOY.md):
    default detector  = server/models/apple_ripeness_best.pt  (YOLO11n, single stage,
                        classes unripe / ripe / overripe; backend/API contract labels are unripe / ripe / overripe)
    fallback detector = the old baseline_yolov8n_best.pt (AppleYOLOv8n baseline) in
                        apple_maturity_detection_v1/weights
    optional stage 2  = crop_cls_resnet18_best.pt (old two-stage fusion, off by default)
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

# --------------------------------------------------------------------------- #
# Workspace / environment
# --------------------------------------------------------------------------- #
WORKSPACE = Path(__file__).resolve().parents[2]           # ...\dazuoye
SERVER_DIR = WORKSPACE / "server"
ARTIFACT_DIR = Path(os.environ.get("APPLE_ARTIFACT_DIR", SERVER_DIR / "models"))
TMP_DIR = Path(os.environ.get("APPLE_TMP_DIR", WORKSPACE / ".tmp"))

# ultralytics / matplotlib insist on writing to their config dirs; keep them in
# the workspace so the Windows sandbox never denies the write.
for _var, _path in (
    ("YOLO_CONFIG_DIR", TMP_DIR / "ultralytics"),
    ("MPLCONFIGDIR", TMP_DIR / "mpl"),
):
    if not os.environ.get(_var):
        Path(_path).mkdir(parents=True, exist_ok=True)
        os.environ[_var] = str(_path)
os.environ.setdefault("YOLO_OFFLINE", "1")
os.environ.setdefault("PYTHONUTF8", "1")

# --------------------------------------------------------------------------- #
# Weights
# --------------------------------------------------------------------------- #
_WEIGHTS_CANDIDATES = (
    Path(os.environ.get("APPLE_WEIGHTS_DIR", "")),
    WORKSPACE.parent / "apple_maturity_detection_v1" / "weights",
    Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\weights"),
)


def _first_existing(candidates, name: str) -> Path:
    for base in candidates:
        if not str(base):
            continue
        p = Path(base) / name
        if p.is_file():
            return p
    # Not found: return the canonical location so the error message is useful.
    return Path(candidates[-1]) / name


WEIGHTS_DIR = next(
    (b for b in _WEIGHTS_CANDIDATES if str(b) and (Path(b) / "baseline_yolov8n_best.pt").is_file()),
    Path(_WEIGHTS_CANDIDATES[-1]),
)
SERVER_MODELS_DIR = SERVER_DIR / "models"
# New YOLO11n run (read-only source; copied to server/models/apple_ripeness_best.pt).
NEW_WEIGHTS_SOURCE_DIR = WORKSPACE.parent / "apple_dataset" / "runs" / "apple_ripeness-9" / "weights"
NEW_DETECTOR_LOCAL = SERVER_MODELS_DIR / "apple_ripeness_best.pt"
NEW_DETECTOR_SOURCE = NEW_WEIGHTS_SOURCE_DIR / "best.pt"
OLD_DETECTOR_WEIGHTS = _first_existing(_WEIGHTS_CANDIDATES, "baseline_yolov8n_best.pt")


def _resolve_detector_weights() -> Path:
    """Priority: APPLE_DETECTOR_WEIGHTS → server/models/apple_ripeness_best.pt →
    the new run's source best.pt → old baseline_yolov8n_best.pt."""
    explicit = os.environ.get("APPLE_DETECTOR_WEIGHTS", "").strip()
    if explicit:
        candidate = Path(explicit)
        if not candidate.is_absolute():
            candidate = SERVER_DIR / candidate
        if candidate.is_file():
            return candidate
    for candidate in (NEW_DETECTOR_LOCAL, NEW_DETECTOR_SOURCE):
        if candidate.is_file():
            return candidate
    return OLD_DETECTOR_WEIGHTS


DETECTOR_WEIGHTS = _resolve_detector_weights()


def _resolve_classifier_weights() -> Path:
    explicit = os.environ.get("APPLE_CLASSIFIER_WEIGHTS", "").strip()
    if explicit:
        candidate = Path(explicit)
        if not candidate.is_absolute():
            candidate = SERVER_DIR / candidate
        if candidate.is_file():
            return candidate
    for base in _WEIGHTS_CANDIDATES:
        if not str(base):
            continue
        candidate = Path(base) / "crop_cls_resnet18_best.pt"
        if candidate.is_file():
            return candidate
    return Path(_WEIGHTS_CANDIDATES[-1]) / "crop_cls_resnet18_best.pt"


# Optional stage-2 crop classifier (old two-stage fusion). Off by default since
# the new YOLO11n detector is single-stage. Kept for APPLE_ENABLE_TWO_STAGE=1.
CLASSIFIER_WEIGHTS = _resolve_classifier_weights()
CSP2_WEIGHTS = _first_existing(_WEIGHTS_CANDIDATES, "csp2_gloattn_best.pt")

# The custom csp2+GloAttn checkpoint needs patched ultralytics modules. The patch
# is applied to a *vendored copy* (server/vendor/csp2) so the main .venv stays
# stock; when enabled, that copy is put in front of sys.path before ultralytics
# is imported. Everything else in this module is import-order independent.
CSP2_VENDOR_DIR = SERVER_DIR / "vendor" / "csp2"
CSP2_PATCH = (
    WORKSPACE.parent
    / "apple_maturity_detection_v1"
    / "code"
    / "patch"
    / "ultralytics_improvements.patch"
)
CSP2_ENABLED = os.environ.get("APPLE_ENABLE_CSP2", "0").lower() in ("1", "true", "yes")
CSP2_VENDOR_READY = (CSP2_VENDOR_DIR / "ultralytics" / "__init__.py").is_file()
if CSP2_ENABLED and CSP2_VENDOR_READY and str(CSP2_VENDOR_DIR) not in sys.path:
    sys.path.insert(0, str(CSP2_VENDOR_DIR))

ONNX_PATH = ARTIFACT_DIR / "apple_ripeness.onnx"
# Old YOLOv8n ONNX stays on disk for rollback/reference; the legacy URL
# /models/yolov8n_apple.onnx is kept as an alias that serves ONNX_PATH (new model).
LEGACY_ONNX_PATH = ARTIFACT_DIR / "yolov8n_apple.onnx"

# --------------------------------------------------------------------------- #
# Model / pipeline defaults (kept identical to the training-time reference code
# in code/improve_scripts/{twostage_common.py,train_crop_cls.py}).
# --------------------------------------------------------------------------- #
NAMES = ["unripe", "ripe", "overripe"]
IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)

DEVICE = os.environ.get("APPLE_DEVICE", "cpu")
DEFAULT_IMGSZ = 640
DEFAULT_CONF = 0.25
DEFAULT_IOU = 0.70
DEFAULT_MAX_DET = 100
CROP_CONTEXT = 1.8
CLASSIFIER_IMGSZ = 160

# Deployment switches (round 7):
#   * default is the new single-stage YOLO11n detector ("det");
#   * the old ResNet18 crop classifier is opt-in (APPLE_ENABLE_TWO_STAGE=1);
#   * APPLE_ENGINE can set the default engine to "det" (default) or "two-stage".
ENABLE_TWO_STAGE = os.environ.get("APPLE_ENABLE_TWO_STAGE", "0").strip().lower() in ("1", "true", "yes", "on")
_ENGINE_RAW = (os.environ.get("APPLE_ENGINE", "det") or "det").strip().lower()
DEFAULT_ENGINE = _ENGINE_RAW if _ENGINE_RAW in ("det", "two-stage") else "det"

# Fusion policy: trust the crop classifier only when it is both confident and
# disagrees with the detector (overridable via request / constructor).
CLS_OVERRIDE_THRESHOLD = float(os.environ.get("APPLE_CLS_OVERRIDE_THRESHOLD", "0.6"))
# "det" keeps the detector confidence, "cls" uses the fused label probability,
# "product" multiplies the two.
CONF_SOURCE = os.environ.get("APPLE_CONF_SOURCE", "det")

HOST = os.environ.get("APPLE_HOST", "0.0.0.0")
PORT = int(os.environ.get("APPLE_PORT", "8787"))
