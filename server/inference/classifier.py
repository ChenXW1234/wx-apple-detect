"""Stage-2 maturity classifier (ResNet18 on native-resolution fruit crops).

Mirrors ``code/improve_scripts/train_crop_cls.py`` exactly:
  * architecture read from the checkpoint (``arch``/``imgsz``/``names``)
  * validation transform = Resize((imgsz, imgsz)) + ToTensor + ImageNet normalize
  * crop geometry = ``crop_square(context=1.8)`` from ``twostage_common.py``
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch
from PIL import Image

from .config import (
    CLASSIFIER_IMGSZ,
    CLASSIFIER_WEIGHTS,
    CROP_CONTEXT,
    DEVICE,
    IMAGENET_MEAN,
    IMAGENET_STD,
    NAMES,
)

try:  # torchvision is a hard dependency of the classifier, keep the failure explicit
    from torch import nn
    from torchvision import models, transforms
except Exception as exc:  # pragma: no cover - only triggered by a broken env
    raise ImportError(f"torchvision is required for the crop classifier: {exc}") from exc


def build_model(arch: str, num_classes: int = 3):
    """Same factory as the training script, without downloading pretrained weights."""
    if arch == "resnet18":
        m = models.resnet18(weights=None)
        m.fc = nn.Linear(m.fc.in_features, num_classes)
    elif arch == "resnet34":
        m = models.resnet34(weights=None)
        m.fc = nn.Linear(m.fc.in_features, num_classes)
    elif arch == "resnet50":
        m = models.resnet50(weights=None)
        m.fc = nn.Linear(m.fc.in_features, num_classes)
    elif arch == "convnext_tiny":
        m = models.convnext_tiny(weights=None)
        m.classifier[2] = nn.Linear(m.classifier[2].in_features, num_classes)
    else:
        raise ValueError(f"unsupported classifier arch: {arch!r}")
    return m


def crop_square(image: Image.Image, box, context: float = CROP_CONTEXT) -> Image.Image:
    """Square crop around an xyxy pixel box with ``context`` x its long side.

    Verbatim behaviour of ``twostage_common.crop_square`` (without train-time
    jitter): keep the square inside the frame when it fits, otherwise let PIL pad.
    """
    width, height = image.size
    x1, y1, x2, y2 = (float(v) for v in box)
    cx, cy = (x1 + x2) / 2.0, (y1 + y2) / 2.0
    side = max(x2 - x1, y2 - y1) * context
    side = max(side, 8.0)
    left = min(max(cx - side / 2.0, 0.0), max(width - side, 0.0))
    top = min(max(cy - side / 2.0, 0.0), max(height - side, 0.0))
    return image.crop((left, top, left + side, top + side))


class CropClassifier:
    """High-resolution crop maturity classifier."""

    def __init__(self, weights: Path | str = CLASSIFIER_WEIGHTS, device: str = DEVICE):
        self.weights = Path(weights)
        if not self.weights.is_file():
            raise FileNotFoundError(f"classifier checkpoint not found: {self.weights}")
        ckpt = torch.load(str(self.weights), map_location="cpu", weights_only=False)
        if not isinstance(ckpt, dict) or "state_dict" not in ckpt:
            raise ValueError(f"unexpected classifier checkpoint format: {self.weights}")
        self.arch = str(ckpt.get("arch", "resnet18"))
        self.imgsz = int(ckpt.get("imgsz", CLASSIFIER_IMGSZ))
        self.names = list(ckpt.get("names") or NAMES)
        self.device = torch.device(device)
        self.model = build_model(self.arch, len(self.names))
        self.model.load_state_dict(ckpt["state_dict"])
        self.model.to(self.device).eval()
        self.transform = transforms.Compose(
            [
                transforms.Resize((self.imgsz, self.imgsz)),
                transforms.ToTensor(),
                transforms.Normalize(IMAGENET_MEAN, IMAGENET_STD),
            ]
        )

    @property
    def metadata(self) -> dict:
        return {
            "arch": self.arch,
            "imgsz": self.imgsz,
            "names": self.names,
            "weights": str(self.weights),
        }

    @torch.inference_mode()
    def probs(self, crops: list[Image.Image]) -> np.ndarray:
        """Softmax class probabilities, shape (N, 3)."""
        if not crops:
            return np.zeros((0, len(self.names)), dtype=np.float32)
        tensors = torch.stack([self.transform(c) for c in crops]).to(self.device)
        logits = self.model(tensors)
        return torch.softmax(logits.float(), dim=1).cpu().numpy().astype(np.float32)

    @torch.inference_mode()
    def warmup(self) -> None:
        dummy = Image.new("RGB", (self.imgsz * 2, self.imgsz * 2), (128, 128, 128))
        self.probs([dummy])
