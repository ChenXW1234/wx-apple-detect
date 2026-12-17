"""Stage-1 detector: YOLO apple-maturity model (YOLO11n new default, YOLOv8n legacy).

The ultralytics predictor is used for inference because it reproduces the exact
letterbox / NMS path the checkpoint was trained and validated with. Detection
boxes are returned in *original image pixel* coordinates.

Class mapping: the new YOLO11n checkpoint names its classes
``{0: unripe, 1: ripe, 2: overripe}`` and the backend/API contract uses the
same names (round 8: mature → ripe).  The legacy YOLOv8n checkpoint uses
``mature`` for index 1; it is normalised to ``ripe`` for rollback compatibility.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from PIL import Image

from .config import (
    DEFAULT_CONF,
    DEFAULT_IMGSZ,
    DEFAULT_IOU,
    DEFAULT_MAX_DET,
    DETECTOR_WEIGHTS,
    DEVICE,
    NAMES,
)

# Raw checkpoint class name -> contract label (index alignment 0/1/2 preserved).
MODEL_NAME_ALIASES = {"mature": "ripe"}


def normalise_model_names(raw_names: list[str]) -> list[str]:
    """Map checkpoint class names to the API contract names (legacy mature -> ripe)."""
    return [MODEL_NAME_ALIASES.get(str(name).strip().lower(), str(name).strip().lower()) for name in raw_names]


@dataclass
class Detections:
    boxes: np.ndarray  # (N, 4) float32 xyxy in original image pixels
    conf: np.ndarray  # (N,) float32
    cls: np.ndarray  # (N,) int64

    def __len__(self) -> int:
        return int(len(self.conf))


EMPTY = Detections(
    np.zeros((0, 4), np.float32), np.zeros(0, np.float32), np.zeros(0, np.int64)
)


class Detector:
    """Thin, stateful wrapper around ``ultralytics.YOLO`` for CPU inference."""

    def __init__(
        self,
        weights=DETECTOR_WEIGHTS,
        device: str = DEVICE,
        imgsz: int = DEFAULT_IMGSZ,
        conf: float = DEFAULT_CONF,
        iou: float = DEFAULT_IOU,
        max_det: int = DEFAULT_MAX_DET,
    ):
        from pathlib import Path

        import ultralytics
        from ultralytics import YOLO

        self.weights = Path(weights)
        if not self.weights.is_file():
            raise FileNotFoundError(f"detector checkpoint not found: {self.weights}")
        self.device = device
        self.imgsz = int(imgsz)
        self.conf = float(conf)
        self.iou = float(iou)
        self.max_det = int(max_det)
        self._ultralytics_version = ultralytics.__version__
        self.model = YOLO(str(self.weights))
        self.model.to(device)
        names = self.model.names
        raw_names = [names[i] for i in sorted(names)] if isinstance(names, dict) else [str(n) for n in names]
        self.raw_names = [str(name) for name in raw_names]
        self.names = self.validate_names(self.raw_names)
        # new YOLO11n already uses "ripe"; only legacy checkpoints map mature -> ripe (for health/docs).
        self.class_mapping = {
            raw: mapped for raw, mapped in zip(self.raw_names, self.names) if raw != mapped
        }

    @staticmethod
    def validate_names(raw_names: list[str]) -> list[str]:
        """Normalise checkpoint class names and enforce the 3-class API contract."""
        names = normalise_model_names(raw_names)
        if len(names) != len(NAMES) or names != NAMES:
            raise ValueError(
                f"detector classes {raw_names} (normalised {names}) do not match the contract {NAMES}"
            )
        return names

    @property
    def metadata(self) -> dict:
        return {
            "weights": str(self.weights),
            "names": self.names,
            "modelNames": self.raw_names,
            "classMapping": self.class_mapping,
            "imgsz": self.imgsz,
            "defaults": {"conf": self.conf, "iou": self.iou, "max_det": self.max_det},
            "ultralytics": self._ultralytics_version,
        }

    def detect(
        self,
        image: Image.Image,
        conf: float | None = None,
        iou: float | None = None,
        imgsz: int | None = None,
        max_det: int | None = None,
    ) -> Detections:
        """Run the detector. Boxes come back in original image coordinates."""
        result = self.model.predict(
            source=image,
            imgsz=int(imgsz or self.imgsz),
            conf=float(conf if conf is not None else self.conf),
            iou=float(iou if iou is not None else self.iou),
            max_det=int(max_det or self.max_det),
            device=self.device,
            verbose=False,
            augment=False,
            save=False,
            show=False,
        )[0]
        boxes = result.boxes
        if boxes is None or len(boxes) == 0:
            return EMPTY
        return Detections(
            boxes=boxes.xyxy.cpu().numpy().astype(np.float32),
            conf=boxes.conf.cpu().numpy().astype(np.float32),
            cls=boxes.cls.cpu().numpy().astype(np.int64),
        )

    def warmup(self) -> None:
        self.detect(Image.new("RGB", (640, 640), (114, 114, 114)))
