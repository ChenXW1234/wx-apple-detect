"""Late fusion of detector class + stage-2 crop classifier.

Policy (configurable, defaults match the task contract):
    if classifier_confidence >= threshold and classifier_class != detector_class:
        use the classifier label
    else:
        keep the detector label

``conf`` is by default the detector box confidence; ``conf_source`` can switch
it to the classifier probability or their product (see ``FusionConfig``).
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .config import CLS_OVERRIDE_THRESHOLD, CONF_SOURCE, NAMES


@dataclass
class FusionConfig:
    cls_override_threshold: float = CLS_OVERRIDE_THRESHOLD
    enable_cls_override: bool = True
    conf_source: str = CONF_SOURCE  # det | cls | product

    def __post_init__(self) -> None:
        if self.conf_source not in ("det", "cls", "product"):
            raise ValueError(f"invalid conf_source: {self.conf_source!r}")

    def as_dict(self) -> dict:
        return {
            "cls_override_threshold": self.cls_override_threshold,
            "enable_cls_override": self.enable_cls_override,
            "conf_source": self.conf_source,
        }


@dataclass
class FusedDetection:
    label_idx: int
    conf: float
    det_label_idx: int
    det_conf: float
    cls_label_idx: int
    cls_conf: float

    @property
    def label(self) -> str:
        return NAMES[self.label_idx]

    @property
    def det_label(self) -> str:
        return NAMES[self.det_label_idx]

    @property
    def cls_label(self) -> str:
        return NAMES[self.cls_label_idx]


def fuse_one(det_idx: int, det_conf: float, cls_probs: np.ndarray, cfg: FusionConfig) -> FusedDetection:
    """Fuse a single detection with its crop-classifier probabilities."""
    probs = np.asarray(cls_probs, dtype=np.float32).reshape(-1)
    cls_idx = int(np.argmax(probs))
    cls_conf = float(probs[cls_idx])
    override = (
        cfg.enable_cls_override
        and cls_conf >= cfg.cls_override_threshold
        and cls_idx != int(det_idx)
    )
    label_idx = cls_idx if override else int(det_idx)
    if cfg.conf_source == "cls":
        conf = cls_conf
    elif cfg.conf_source == "product":
        conf = float(det_conf) * cls_conf
    else:
        conf = float(det_conf)
    return FusedDetection(
        label_idx=int(label_idx),
        conf=float(conf),
        det_label_idx=int(det_idx),
        det_conf=float(det_conf),
        cls_label_idx=cls_idx,
        cls_conf=cls_conf,
    )
