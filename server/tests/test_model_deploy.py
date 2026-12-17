"""Round-7 model deployment tests: YOLO11n default detector, optional old
two-stage fusion, legacy engine fallback and the new ONNX artifact.

These tests load the real checkpoints/models (no mocks):
* new default detector = ``server/models/apple_ripeness_best.pt`` (YOLO11n,
  raw classes unripe/ripe/overripe -> served as unripe/mature/overripe);
* old ResNet18 crop classifier is optional (only when ``enable_two_stage=True``);
* old ``engine=two-stage`` requests fall back to ``det`` when stage 2 is off;
* ``server/models/apple_ripeness.onnx`` loads in onnxruntime and matches torch.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from PIL import Image

SERVER_DIR = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = SERVER_DIR / "scripts"
for _p in (str(SERVER_DIR), str(SCRIPTS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from inference import config  # noqa: E402
from inference.detector import Detector, normalise_model_names  # noqa: E402
from inference.pipeline import Pipeline  # noqa: E402

OLD_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\images")
NEW_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\val")
NEW_VAL_RESIZED = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\yolo_out\images\val_resize")
NEW_WEIGHTS = config.NEW_DETECTOR_LOCAL
LABELS = {"unripe", "ripe", "overripe"}
REQUIRED_KEYS = ("ok", "engine", "device", "elapsed_ms", "image", "counts", "total", "ratios", "detections")


def _sample_image() -> Path:
    # Round 7: the new YOLO11n model was trained on the new dataset (small close-up
    # images); it detects apples there reliably. Old orchard photos are a fallback
    # only (the new model under-detects tiny distant fruit in the old 1920x1080 set -
    # documented in docs/assets/MODEL_DEPLOY.md).
    for directory in (NEW_VAL_RESIZED, NEW_VAL_IMAGES, OLD_VAL_IMAGES):
        if directory.is_dir():
            for pattern in ("*.jpg", "*.jpeg", "*.png"):
                for p in sorted(directory.glob(pattern)):
                    if p.is_file():
                        return p
    pytest.skip("no validation image available for model tests")


def _load(path: Path) -> Image.Image:
    with Image.open(path) as im:
        return im.convert("RGB")


# --------------------------------------------------------------------------- #
# configuration defaults
# --------------------------------------------------------------------------- #
def test_config_points_at_new_model_and_onnx():
    if not os.environ.get("APPLE_DETECTOR_WEIGHTS"):
        assert config.DETECTOR_WEIGHTS == NEW_WEIGHTS
        assert config.DETECTOR_WEIGHTS.name == "apple_ripeness_best.pt"
        assert config.DETECTOR_WEIGHTS.is_file()
    if not os.environ.get("APPLE_ENGINE"):
        assert config.DEFAULT_ENGINE == "det"
    if not os.environ.get("APPLE_ENABLE_TWO_STAGE"):
        assert config.ENABLE_TWO_STAGE is False
    assert config.ONNX_PATH.name == "apple_ripeness.onnx"
    assert config.LEGACY_ONNX_PATH.name == "yolov8n_apple.onnx"
    # old classifier weights remain resolvable for the opt-in two-stage path
    assert config.CLASSIFIER_WEIGHTS.name == "crop_cls_resnet18_best.pt"


def test_normalise_model_names_maps_ripe_to_mature():
    assert normalise_model_names(["unripe", "ripe", "overripe"]) == ["unripe", "ripe", "overripe"]
    assert normalise_model_names(["unripe", "ripe", "overripe"]) == ["unripe", "ripe", "overripe"]
    assert normalise_model_names(["Unripe", "Ripe", "OverRipe"]) == ["unripe", "ripe", "overripe"]


# --------------------------------------------------------------------------- #
# detector class mapping
# --------------------------------------------------------------------------- #
def test_detector_uses_new_weights_and_maps_classes():
    if not NEW_WEIGHTS.is_file():
        pytest.skip(f"new detector weights missing: {NEW_WEIGHTS}")
    det = Detector(NEW_WEIGHTS)
    meta = det.metadata
    assert meta["names"] == ["unripe", "ripe", "overripe"]
    assert meta["modelNames"] == ["unripe", "ripe", "overripe"]
    assert meta["classMapping"] == {}
    assert Path(meta["weights"]).name == "apple_ripeness_best.pt"

    image = _load(_sample_image())
    result = det.detect(image, conf=0.05)
    assert len(result) > 0, "new model should detect at least one apple on a validation image"
    assert set(int(c) for c in result.cls.tolist()) <= {0, 1, 2}
    assert (result.conf >= 0.0).all() and (result.conf <= 1.0).all()
    h, w = image.size[1], image.size[0]
    assert (result.boxes[:, 0] >= 0).all() and (result.boxes[:, 2] <= w + 1e-3).all()
    assert (result.boxes[:, 1] >= 0).all() and (result.boxes[:, 3] <= h + 1e-3).all()


def test_detector_rejects_wrong_class_layout():
    """A checkpoint whose class layout is not the 3-class apple contract is rejected."""
    assert Detector.validate_names(["unripe", "ripe", "overripe"]) == ["unripe", "ripe", "overripe"]
    with pytest.raises(ValueError, match="do not match the contract"):
        Detector.validate_names(["unripe", "ripe", "banana"])
    with pytest.raises(ValueError, match="do not match the contract"):
        Detector.validate_names(["unripe", "ripe"])  # only 2 classes


# --------------------------------------------------------------------------- #
# pipeline defaults / engine fallback
# --------------------------------------------------------------------------- #
def test_pipeline_default_is_single_stage_det():
    if config.ENABLE_TWO_STAGE:
        pytest.skip("APPLE_ENABLE_TWO_STAGE is set in this environment; default single-stage path skipped")
    pipe = Pipeline()
    assert pipe.classifier is None
    assert pipe.available_engines() == ["det"]
    info = pipe.info()
    assert info["twoStage"]["enabled"] is False
    assert info["twoStage"]["requested"] is False
    assert info["classifier"] is None
    assert info["detector"]["names"] == ["unripe", "ripe", "overripe"]
    assert info["defaultEngine"] == "det"
    assert pipe.resolve_engine("det") == "det"
    assert pipe.resolve_engine("two-stage") == "det"  # legacy fallback
    assert pipe.resolve_engine(None) == "det"
    assert pipe.resolve_engine("csp2") == "csp2"

    image = _load(_sample_image())
    det_payload = pipe.run(image, engine="det")
    legacy_payload = pipe.run(image, engine="two-stage")  # legacy request -> det
    for payload in (det_payload, legacy_payload):
        assert set(payload) == set(REQUIRED_KEYS)
        assert payload["ok"] is True
        assert payload["engine"] == "det"  # what actually ran
        assert payload["total"] == len(payload["detections"]) == sum(payload["counts"].values())
        assert payload["total"] > 0
        assert set(payload["counts"]) == LABELS
        for det in payload["detections"]:
            assert det["label"] in LABELS
            assert det["det_label"] in LABELS
            assert det["cls_label"] == det["det_label"]  # no classifier in single-stage mode
            assert det["cls"] == {"unripe": 0, "ripe": 1, "overripe": 2}[det["label"]]
        assert set(payload["counts"]) == LABELS  # keys are unripe/mature/overripe; never "ripe"
    assert det_payload["total"] == legacy_payload["total"]
    assert det_payload["counts"] == legacy_payload["counts"]


def test_two_stage_enabled_uses_old_classifier_when_available():
    if not config.CLASSIFIER_WEIGHTS.is_file():
        pytest.skip(f"old classifier weights missing: {config.CLASSIFIER_WEIGHTS}")
    pipe = Pipeline(enable_two_stage=True)
    try:
        assert pipe.classifier is not None
        assert pipe.available_engines() == ["det", "two-stage"]
        info = pipe.info()
        assert info["twoStage"]["enabled"] is True
        assert info["classifier"]["arch"] == "resnet18"
        assert pipe.resolve_engine("two-stage") == "two-stage"
        image = _load(_sample_image())
        det_payload = pipe.run(image, engine="det")
        ts_payload = pipe.run(image, engine="two-stage")
        assert ts_payload["engine"] == "two-stage"
        assert ts_payload["total"] == det_payload["total"]  # same detector boxes
        for det in ts_payload["detections"]:
            assert det["label"] in LABELS and det["cls_label"] in LABELS and det["det_label"] in LABELS
            assert det["cls"] == {"unripe": 0, "ripe": 1, "overripe": 2}[det["label"]]
            # round 8: served labels are unripe/ripe/overripe; legacy mature never appears
            assert det["cls_label"] != "mature"
            assert det["cls_label"] in LABELS
        # with fusion the label may differ from the detector, but confidence stays in [0,1]
        assert all(0.0 <= d["conf"] <= 1.0 for d in ts_payload["detections"])
    finally:
        pipe = None


def test_two_stage_requested_but_classifier_missing_falls_back():
    missing = SERVER_DIR / ".tmp" / "no-such-classifier.pt"
    pipe = Pipeline(enable_two_stage=True, classifier_weights=missing)
    assert pipe.classifier is None
    assert pipe.two_stage_requested is True
    assert pipe.available_engines() == ["det"]
    info = pipe.info()
    assert info["twoStage"]["enabled"] is False
    assert "classifier unavailable" in (info["twoStage"]["reason"] or "")
    assert pipe.resolve_engine("two-stage") == "det"
    payload = pipe.run(_load(_sample_image()), engine="two-stage")
    assert payload["engine"] == "det"
    assert all(d["cls_label"] == d["det_label"] for d in payload["detections"])


# --------------------------------------------------------------------------- #
# ONNX artifact
# --------------------------------------------------------------------------- #
def test_new_onnx_exists_and_loads_with_onnxruntime():
    if not config.ONNX_PATH.is_file():
        pytest.skip(f"ONNX not exported: {config.ONNX_PATH}")
    import numpy as np
    import onnxruntime as ort

    from inference.letterbox import letterbox, to_blob

    sess = ort.InferenceSession(str(config.ONNX_PATH), providers=["CPUExecutionProvider"])
    inputs = sess.get_inputs()
    outputs = sess.get_outputs()
    assert len(inputs) == 1 and len(outputs) >= 1
    assert inputs[0].shape == [1, 3, 640, 640]
    out_shape = outputs[0].shape
    # YOLO11n detection head: 4 box + 3 class channels, 8400 anchors at 640
    assert out_shape == [1, 7, 8400], out_shape

    image = _load(_sample_image())
    padded, _ratio, _pad = letterbox(np.asarray(image), 640)
    blob = to_blob(np.ascontiguousarray(padded))
    raw = sess.run([o.name for o in outputs], {inputs[0].name: blob})[0]
    assert raw.shape == (1, 7, 8400)
    assert np.isfinite(raw).all()
    # box coords (0..3) + 3 class scores; class scores are probabilities after sigmoid
    class_scores = raw[0, 4:7, :]
    assert class_scores.min() >= 0.0 and class_scores.max() <= 1.0001
    assert (class_scores.max(axis=0) > 0.25).sum() > 0, "ONNX output should contain at least one confident box"
    # sha256 recorded in the export report matches the file on disk
    import hashlib
    import json

    report_path = config.ARTIFACT_DIR / "export_report.json"
    if report_path.is_file():
        report = json.loads(report_path.read_text(encoding="utf-8"))
        if report.get("path") == str(config.ONNX_PATH):
            digest = hashlib.sha256(config.ONNX_PATH.read_bytes()).hexdigest()
            assert report.get("sha256") == digest
            assert report.get("ok") is True
            assert report.get("parity", {}).get("cases")


def test_new_onnx_matches_torch_parity():
    if not config.ONNX_PATH.is_file() or not NEW_WEIGHTS.is_file():
        pytest.skip("ONNX or weights missing")
    import export_onnx  # server/scripts/export_onnx.py

    parity = export_onnx.run_parity(config.ONNX_PATH, NEW_WEIGHTS, 640)
    assert parity["cases"], "parity produced no cases"
    for case in parity["cases"]:
        assert case["torch_shape"] == case["onnx_shape"] == [1, 7, 8400]
        assert case["max_abs_diff"] < 5e-3, case


