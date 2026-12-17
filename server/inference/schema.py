"""Pydantic response models for the public HTTP contract.

The JSON contract is consumed verbatim by ``miniprogram/services/detect.js``;
field names / types / semantics MUST NOT change without updating the frontend.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Label = Literal["unripe", "ripe", "overripe"]


class ImageInfo(BaseModel):
    width: int
    height: int


class Counts(BaseModel):
    unripe: int
    ripe: int
    overripe: int


class Ratios(BaseModel):
    unripe: float
    ripe: float
    overripe: float


class Detection(BaseModel):
    id: int = Field(ge=0, description="0-based index after sorting by conf desc")
    cls: int = Field(ge=0, le=2, description="fused class index")
    label: Label = Field(description="fused label")
    conf: float = Field(ge=0.0, le=1.0)
    det_label: Label = Field(description="detector class")
    cls_label: Label = Field(description="crop-classifier class")
    x: float = Field(ge=0.0, le=1.0, description="normalized left / image width")
    y: float = Field(ge=0.0, le=1.0, description="normalized top / image height")
    w: float = Field(ge=0.0, le=1.0, description="normalized width / image width")
    h: float = Field(ge=0.0, le=1.0, description="normalized height / image height")


class DetectResponse(BaseModel):
    ok: bool
    engine: str
    device: str
    elapsed_ms: int
    image: ImageInfo
    counts: Counts
    total: int
    ratios: Ratios
    detections: list[Detection]
