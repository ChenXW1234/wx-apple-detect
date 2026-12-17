"""Inference pipeline: detector (single-stage YOLO11n by default) + optional legacy two-stage fusion.

Round 7 (``docs/assets/MODEL_DEPLOY.md``): the default detector is the new
YOLO11n single-stage checkpoint; the old ResNet18 crop classifier is optional
(``APPLE_ENABLE_TWO_STAGE=1``).  The engine contract is:

* ``det``       – detector only (default; also what legacy ``two-stage`` requests
                  fall back to when the classifier is not enabled);
* ``two-stage`` – detector + crop classifier + fusion (only listed when the
                  classifier actually loaded);
* ``csp2``      – optional custom CSP2+GloAttn detector (only when enabled).

This module owns orchestration and the HTTP response payload construction; the
models themselves live in ``detector.py`` / ``classifier.py`` and the fusion
policy in ``fusion.py``.
"""

from __future__ import annotations

import logging
import threading
import time
from pathlib import Path

import numpy as np
from PIL import Image

from .classifier import CropClassifier, crop_square
from .config import (
    CLASSIFIER_WEIGHTS,
    CONF_SOURCE,
    CSP2_PATCH,
    CSP2_VENDOR_DIR,
    CSP2_VENDOR_READY,
    CSP2_WEIGHTS,
    DEFAULT_CONF,
    DEFAULT_ENGINE,
    DEFAULT_IMGSZ,
    DEFAULT_IOU,
    DEFAULT_MAX_DET,
    DETECTOR_WEIGHTS,
    DEVICE,
    ENABLE_TWO_STAGE,
    NAMES,
)
from .detector import Detector
from .fusion import FusionConfig, FusedDetection, fuse_one

log = logging.getLogger("apple.backend.inference")

DETECTOR_ENGINES = ("det",)


class Pipeline:
    """Stateful, thread-safe inference pipeline (one shared model instance)."""

    def __init__(
        self,
        detector_weights: Path | str = DETECTOR_WEIGHTS,
        classifier_weights: Path | str = CLASSIFIER_WEIGHTS,
        device: str = DEVICE,
        fusion: FusionConfig | None = None,
        enable_csp2: bool = False,
        enable_two_stage: bool | None = None,
    ):
        self.device = device
        self.fusion = fusion or FusionConfig()
        self.lock = threading.Lock()
        self.detector = Detector(detector_weights, device=device)
        # Stage 2 is optional: disabled by default, and a missing/broken
        # classifier must never prevent the single-stage service from starting.
        self.two_stage_requested = ENABLE_TWO_STAGE if enable_two_stage is None else bool(enable_two_stage)
        self.classifier: CropClassifier | None = None
        self.classifier_error: str | None = None
        self.two_stage_reason: str | None = None
        if self.two_stage_requested:
            try:
                self.classifier = CropClassifier(classifier_weights, device=device)
            except Exception as exc:  # noqa: BLE001 - stage 2 is optional
                self.classifier_error = f"{type(exc).__name__}: {exc}"
                self.two_stage_reason = f"classifier unavailable: {self.classifier_error}"
                log.warning("two-stage classifier unavailable, single-stage only: %s", self.classifier_error)
        else:
            self.two_stage_reason = "disabled (APPLE_ENABLE_TWO_STAGE=0; single-stage detector only)"
        self.csp2 = None
        self.csp2_reason: str | None = None
        if enable_csp2:
            self.csp2, self.csp2_reason = self._try_csp2()
        else:
            self.csp2_reason = "disabled (pass -EnableCsp2 / set APPLE_ENABLE_CSP2=1)"
        self.warmup_ms = self._warmup()

    # ------------------------------------------------------------------ setup
    def _try_csp2(self):
        """Best-effort load of the custom CSP2+GloAttn detector.

        It needs the patched vendored ultralytics (server/vendor/csp2); failures
        are recorded, not raised, so the baseline engine always stays available.
        """
        if not CSP2_VENDOR_READY:
            return None, (
                "patched ultralytics not vendored; run server/scripts/setup_csp2_vendor.ps1 "
                f"(expected {CSP2_VENDOR_DIR})"
            )
        try:
            det = Detector(CSP2_WEIGHTS, device=self.device)
            det.warmup()
            return det, None
        except Exception as exc:  # noqa: BLE001 - diagnostics only
            return None, f"{type(exc).__name__}: {exc}"

    def _warmup(self) -> float:
        t0 = time.perf_counter()
        self.detector.warmup()
        if self.classifier is not None:
            self.classifier.warmup()
        return round((time.perf_counter() - t0) * 1000.0, 1)

    # ------------------------------------------------------------------ health
    def available_engines(self) -> list[str]:
        engines = list(DETECTOR_ENGINES)
        if self.classifier is not None:
            engines.append("two-stage")
        if self.csp2 is not None:
            engines.append("csp2")
        return engines

    def resolve_engine(self, engine: str | None) -> str:
        """Map a requested engine name to an executable one.

        Legacy mini-program builds still send ``engine=two-stage``; when the
        optional classifier is not enabled that request falls back to ``det``
        (and the response reports the engine that actually ran).
        """
        requested = (engine if engine is not None else DEFAULT_ENGINE) or DEFAULT_ENGINE
        requested = str(requested).strip().lower() or DEFAULT_ENGINE
        if requested == "two-stage" and self.classifier is None:
            return "det"
        return requested

    def info(self) -> dict:
        return {
            "device": self.device,
            "detector": self.detector.metadata,
            "classifier": self.classifier.metadata if self.classifier is not None else None,
            "twoStage": {
                "enabled": self.classifier is not None,
                "requested": self.two_stage_requested,
                "reason": self.two_stage_reason,
                "weights": str(CLASSIFIER_WEIGHTS),
            },
            "defaultEngine": DEFAULT_ENGINE,
            "fusion": self.fusion.as_dict(),
            "engines": self.available_engines(),
            "csp2": {
                "available": self.csp2 is not None,
                "weights": str(CSP2_WEIGHTS),
                "reason": self.csp2_reason,
                "vendor_dir": str(CSP2_VENDOR_DIR) if CSP2_VENDOR_READY else None,
                "patch": str(CSP2_PATCH),
            },
            "warmup_ms": self.warmup_ms,
            "names": NAMES,
        }

    # ------------------------------------------------------------------- infer
    def run(
        self,
        image: Image.Image,
        conf: float = DEFAULT_CONF,
        iou: float = DEFAULT_IOU,
        imgsz: int = DEFAULT_IMGSZ,
        engine: str = DEFAULT_ENGINE,
        max_det: int = DEFAULT_MAX_DET,
        fusion: FusionConfig | None = None,
    ) -> dict:
        """Run one image through the pipeline and return the strict JSON payload."""
        engine = self.resolve_engine(engine)
        if engine not in self.available_engines():
            raise ValueError(
                f"engine {engine!r} not available; supported: {self.available_engines()}"
            )
        cfg = fusion or self.fusion
        t0 = time.perf_counter()
        with self.lock:
            if engine == "csp2":
                det = self.csp2.detect(image, conf=conf, iou=iou, imgsz=imgsz, max_det=max_det)
            else:
                det = self.detector.detect(image, conf=conf, iou=iou, imgsz=imgsz, max_det=max_det)
            if engine != "two-stage" or len(det) == 0:
                # single-stage (det) or nothing to classify: detector labels pass through
                fused = [
                    FusedDetection(
                        label_idx=int(det.cls[i]),
                        conf=float(det.conf[i]),
                        det_label_idx=int(det.cls[i]),
                        det_conf=float(det.conf[i]),
                        cls_label_idx=int(det.cls[i]),
                        cls_conf=float(det.conf[i]),
                    )
                    for i in range(len(det))
                ]
            else:
                crops = [crop_square(image, box) for box in det.boxes]
                probs = self.classifier.probs(crops)
                fused = [
                    fuse_one(int(det.cls[i]), float(det.conf[i]), probs[i], cfg)
                    for i in range(len(det))
                ]
        elapsed_ms = int(round((time.perf_counter() - t0) * 1000.0))
        return build_payload(image, det.boxes, fused, engine, self.device, elapsed_ms)

    # -------------------------------------------------------------- convenience
    def run_path(self, path: Path | str, **kwargs) -> dict:
        with Image.open(path) as im:
            return self.run(im.convert("RGB"), **kwargs)


def build_payload(
    image: Image.Image,
    boxes: np.ndarray,
    fused: list[FusedDetection],
    engine: str,
    device: str,
    elapsed_ms: int,
) -> dict:
    """Turn raw pixel boxes + fused labels into the normalized JSON contract."""
    width, height = image.size
    detections = []
    for i, f in enumerate(fused):
        x1, y1, x2, y2 = (float(v) for v in boxes[i])
        x1 = min(max(x1, 0.0), width)
        y1 = min(max(y1, 0.0), height)
        x2 = min(max(x2, 0.0), width)
        y2 = min(max(y2, 0.0), height)
        if x2 <= x1 or y2 <= y1:
            continue
        detections.append(
            {
                "cls": f.label_idx,
                "label": f.label,
                "conf": round(f.conf, 4),
                "det_label": f.det_label,
                "cls_label": f.cls_label,
                "x": round(x1 / width, 6),
                "y": round(y1 / height, 6),
                "w": round((x2 - x1) / width, 6),
                "h": round((y2 - y1) / height, 6),
            }
        )
    detections.sort(key=lambda d: d["conf"], reverse=True)
    for idx, d in enumerate(detections):
        d["id"] = idx

    total = len(detections)
    counts = {name: 0 for name in NAMES}
    for d in detections:
        counts[d["label"]] += 1
    ratios = {name: (round(counts[name] / total, 4) if total else 0.0) for name in NAMES}
    return {
        "ok": True,
        "engine": engine,
        "device": device,
        "elapsed_ms": int(elapsed_ms),
        "image": {"width": int(width), "height": int(height)},
        "counts": counts,
        "total": total,
        "ratios": ratios,
        "detections": detections,
    }
