"""Letterbox helpers used for detector pre/post-processing.

The detector itself runs through ultralytics (which letterboxes internally), but
the ONNX export verification needs the exact same preprocessing in plain numpy,
so it is implemented here against a single source of truth.
"""

from __future__ import annotations

import cv2
import numpy as np

PAD_COLOR = (114, 114, 114)


def letterbox(img: np.ndarray, new_shape=640, color=PAD_COLOR, scaleup: bool = True):
    """Resize ``img`` (HWC RGB uint8) to ``new_shape`` keeping aspect ratio and pad.

    Returns ``(padded, ratio, (pad_w, pad_h))`` where ``ratio`` is the resize
    factor and ``(pad_w, pad_h)`` the padding added on the left/top.
    """
    shape = img.shape[:2]  # (h, w)
    if isinstance(new_shape, int):
        new_shape = (new_shape, new_shape)
    r = min(new_shape[0] / shape[0], new_shape[1] / shape[1])
    if not scaleup:
        r = min(r, 1.0)
    new_unpad = (int(round(shape[1] * r)), int(round(shape[0] * r)))
    dw = (new_shape[1] - new_unpad[0]) / 2
    dh = (new_shape[0] - new_unpad[1]) / 2
    if shape[::-1] != new_unpad:
        img = cv2.resize(img, new_unpad, interpolation=cv2.INTER_LINEAR)
    top, bottom = int(round(dh - 0.1)), int(round(dh + 0.1))
    left, right = int(round(dw - 0.1)), int(round(dw + 0.1))
    padded = cv2.copyMakeBorder(img, top, bottom, left, right, cv2.BORDER_CONSTANT, value=color)
    return padded, r, (left, top)


def unletterbox_boxes(boxes: np.ndarray, ratio, pad, orig_shape) -> np.ndarray:
    """Map xyxy boxes from letterboxed pixel space back to the original image."""
    boxes = np.asarray(boxes, dtype=np.float32).reshape(-1, 4).copy()
    if len(boxes) == 0:
        return boxes
    boxes[:, [0, 2]] = (boxes[:, [0, 2]] - pad[0]) / ratio
    boxes[:, [1, 3]] = (boxes[:, [1, 3]] - pad[1]) / ratio
    h, w = orig_shape[:2]
    boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, w)
    boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, h)
    return boxes


def to_blob(img: np.ndarray) -> np.ndarray:
    """HWC RGB uint8 -> NCHW RGB float32 in [0, 1] (ultralytics ONNX convention)."""
    blob = img[:, :, ::-1].transpose(2, 0, 1)  # RGB used by YOLO export; keep RGB
    return np.ascontiguousarray(blob, dtype=np.float32)[None] / 255.0
