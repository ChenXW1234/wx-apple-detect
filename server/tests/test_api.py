"""One-click API test suite for the apple-maturity backend.

Run with::

    server\tests\run_tests.ps1          # from the workspace root

The tests exercise the real FastAPI app through ``TestClient`` (lifespan loads
the real checkpoints) and assert the exact JSON contract consumed by the WeChat
mini program.
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

import pytest
from PIL import Image

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from fastapi.testclient import TestClient  # noqa: E402

from app import app  # noqa: E402
from inference.config import (  # noqa: E402
    DEFAULT_ENGINE,
    DETECTOR_WEIGHTS,
    ENABLE_TWO_STAGE,
    ONNX_PATH,
)

VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\images")
VAL_LABELS = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\labels")
# Round 7: new YOLO11n model was trained on the new dataset (small close-up images);
# prefer those validation images (old orchard photos are only a fallback).
NEW_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\val")
NEW_VAL_RESIZED = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\yolo_out\images\val_resize")
LABELS = {"unripe", "ripe", "overripe"}


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def _first_labeled_image(min_boxes: int = 2) -> Path:
    # Prefer new-dataset validation images; no GT label is required for the contract test.
    for directory in (NEW_VAL_RESIZED, NEW_VAL_IMAGES, VAL_IMAGES):
        if directory.is_dir():
            for p in sorted(directory.glob("*.jpg")):
                if p.is_file():
                    return p
    pytest.skip(f"validation images not found: {NEW_VAL_IMAGES} / {VAL_IMAGES}")


@pytest.fixture(scope="module")
def sample_image() -> Path:
    return _first_labeled_image()


def _post_detect(client, image_bytes: bytes, filename="img.jpg", **form):
    # round 7: default engine is single-stage "det" (new YOLO11n detector)
    data = {"conf": 0.25, "iou": 0.7, "imgsz": 640, "engine": "det"}
    data.update({k: str(v) for k, v in form.items()})
    return client.post(
        "/api/detect",
        files={"image": (filename, image_bytes, "image/jpeg")},
        data=data,
    )


# --------------------------------------------------------------------------- #
# health / discovery
# --------------------------------------------------------------------------- #
def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True, body.get("load_error")
    assert body["status"] == "ok"
    assert body["device"] == "cpu"
    models = body["models"]
    assert models["detector"]["names"] == ["unripe", "ripe", "overripe"]
    # new YOLO11n model: raw checkpoint names use "ripe", served as "ripe"
    assert models["detector"]["modelNames"] == ["unripe", "ripe", "overripe"]
    assert models["detector"]["classMapping"] == {}
    assert Path(models["detector"]["weights"]).name == "apple_ripeness_best.pt"
    assert models["defaultEngine"] == DEFAULT_ENGINE == "det"
    assert "det" in models["engines"]
    two_stage_enabled = models["twoStage"]["enabled"]
    assert two_stage_enabled == (models["classifier"] is not None)
    if two_stage_enabled:
        assert models["classifier"]["arch"] == "resnet18"
        assert "two-stage" in models["engines"]
    else:
        assert models["classifier"] is None
        assert "two-stage" not in models["engines"]
    if not ENABLE_TWO_STAGE:
        assert models["twoStage"]["enabled"] is False
        assert models["engines"] == ["det"]  # csp2 is opt-in as well
    assert "torch" in body["versions"]
    assert body["onnx"]["available"] == ONNX_PATH.is_file()
    assert body["onnx"]["endpoint"] == "/models/apple_ripeness.onnx"
    assert body["onnx"]["legacyEndpoint"] == "/models/yolov8n_apple.onnx"
    assert body["onnx"]["legacyAlias"] is True


def test_root_index(client):
    r = client.get("/")
    assert r.status_code == 200
    endpoints = r.json()["endpoints"]
    assert "/api/detect" in endpoints
    assert "/models/apple_ripeness.onnx" in endpoints
    assert "/models/yolov8n_apple.onnx" in endpoints  # legacy alias


# --------------------------------------------------------------------------- #
# /api/detect contract
# --------------------------------------------------------------------------- #
def test_detect_contract(client, sample_image):
    raw = sample_image.read_bytes()
    r = _post_detect(client, raw)
    assert r.status_code == 200, r.text
    body = r.json()

    for key in (
        "ok", "engine", "device", "elapsed_ms", "image", "counts", "total", "ratios", "detections",
    ):
        assert key in body, f"missing key {key}"
    assert body["ok"] is True
    # round 7 default: single-stage YOLO11n detector (engine "det")
    assert body["engine"] == "det"
    assert body["device"] == "cpu"
    assert isinstance(body["elapsed_ms"], int) and body["elapsed_ms"] >= 0
    assert body["image"]["width"] > 0 and body["image"]["height"] > 0

    counts = body["counts"]
    assert set(counts) == LABELS
    total = body["total"]
    assert total == len(body["detections"]) == sum(counts.values())
    assert total > 0, "expected at least one apple on a labelled validation image"
    assert total <= 100, "max_det contract caps detections at 100"

    ratios = body["ratios"]
    assert set(ratios) == LABELS
    if total:
        assert abs(sum(ratios.values()) - 1.0) < 1e-3
        for name in LABELS:
            assert abs(ratios[name] - counts[name] / total) < 1e-3

    confs = [d["conf"] for d in body["detections"]]
    assert confs == sorted(confs, reverse=True), "detections must be sorted by conf desc"
    for i, det in enumerate(body["detections"]):
        assert det["id"] == i
        assert det["label"] in LABELS
        assert det["det_label"] in LABELS
        assert det["cls_label"] in LABELS
        assert det["cls"] == {"unripe": 0, "ripe": 1, "overripe": 2}[det["label"]]
        # detector-only default: the crop classifier does not run, so both labels coincide
        assert det["cls_label"] == det["det_label"]
        assert "mature" not in det["label"]  # round 8: backend serves ripe, never legacy mature
        assert 0.0 <= det["conf"] <= 1.0
        assert 0.0 <= det["x"] <= 1.0 and 0.0 <= det["y"] <= 1.0
        assert 0.0 < det["w"] <= 1.0 and 0.0 < det["h"] <= 1.0
        assert det["x"] + det["w"] <= 1.001
        assert det["y"] + det["h"] <= 1.001


def test_detect_det_engine(client, sample_image):
    r = _post_detect(client, sample_image.read_bytes(), engine="det")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["engine"] == "det"
    for det in body["detections"]:
        # detector-only engine: classifier never runs, so both labels coincide
        assert det["cls_label"] == det["det_label"]


def test_detect_legacy_two_stage_request_falls_back_to_det(client, sample_image):
    """Old mini-program builds still send engine=two-stage; when the optional
    classifier is disabled the request runs single-stage and reports engine=det."""
    r = _post_detect(client, sample_image.read_bytes(), engine="two-stage")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True
    assert body["engine"] in ("two-stage", "det")
    if not ENABLE_TWO_STAGE:
        assert body["engine"] == "det"
    for det in body["detections"]:
        assert det["label"] in LABELS
        if body["engine"] == "det":
            assert det["cls_label"] == det["det_label"]


def test_detect_default_engine_matches_config(client, sample_image):
    """Omitting the engine field uses DEFAULT_ENGINE (det), never the old two-stage."""
    buf = io.BytesIO()
    Image.new("RGB", (640, 480), (120, 120, 120)).save(buf, format="JPEG")
    r = client.post(
        "/api/detect",
        files={"image": ("blank.jpg", buf.getvalue(), "image/jpeg")},
        data={"conf": "0.25"},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    expected = "det" if DEFAULT_ENGINE == "det" or not ENABLE_TWO_STAGE else DEFAULT_ENGINE
    assert body["engine"] == expected


def test_detect_empty_synthetic_image(client):
    """A blank image must return a valid, empty result (not an error)."""
    buf = io.BytesIO()
    Image.new("RGB", (640, 480), (120, 120, 120)).save(buf, format="JPEG")
    r = _post_detect(client, buf.getvalue())
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True
    assert body["total"] == 0
    assert body["counts"] == {"unripe": 0, "ripe": 0, "overripe": 0}
    assert body["ratios"] == {"unripe": 0.0, "ripe": 0.0, "overripe": 0.0}
    assert body["detections"] == []
    assert body["image"] == {"width": 640, "height": 480}


# --------------------------------------------------------------------------- #
# validation / error handling
# --------------------------------------------------------------------------- #
def test_invalid_engine(client, sample_image):
    r = _post_detect(client, sample_image.read_bytes(), engine="nope")
    assert r.status_code == 400
    body = r.json()
    assert body["ok"] is False
    assert "engine" in body["error"]


def test_invalid_conf(client, sample_image):
    r = _post_detect(client, sample_image.read_bytes(), conf=1.5)
    assert r.status_code == 400
    assert r.json()["ok"] is False


def test_invalid_imgsz(client, sample_image):
    r = _post_detect(client, sample_image.read_bytes(), imgsz=100)
    assert r.status_code == 400


def test_bad_image_payload(client):
    r = client.post(
        "/api/detect",
        files={"image": ("x.jpg", b"this is not an image", "image/jpeg")},
        data={"conf": "0.25"},
    )
    assert r.status_code == 400
    assert r.json()["ok"] is False


def test_missing_image_field(client):
    r = client.post("/api/detect", data={"conf": "0.25"})
    assert r.status_code == 422


# --------------------------------------------------------------------------- #
# static ONNX model
# --------------------------------------------------------------------------- #
def test_onnx_endpoint(client):
    """New ONNX route + legacy alias both serve the current apple_ripeness.onnx."""
    for path in ("/models/apple_ripeness.onnx", "/models/yolov8n_apple.onnx"):
        r = client.get(path)
        if ONNX_PATH.is_file():
            assert r.status_code == 200, path
            assert r.headers["content-type"] == "application/octet-stream"
            assert len(r.content) == ONNX_PATH.stat().st_size
            assert len(r.content) > 1_000_000
        else:  # documented fallback when the export step failed
            assert r.status_code == 404
            assert r.json()["ok"] is False

