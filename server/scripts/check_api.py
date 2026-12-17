"""End-to-end verification of a *running* backend.

Calls the real HTTP API (``/api/health``, ``/api/detect``,
``/models/apple_ripeness.onnx`` + legacy alias) with real validation images,
validates every response against the strict contract, draws annotated demo
images from the API response only (not from in-process predictions) and writes
the desensitized sample JSON.

Round 7 defaults: new YOLO11n single-stage model, ``engine=det``; the outputs are
``<prefix>_demo_<n>.jpg`` and ``<prefix>_samples.json`` (default prefix
``apple_ripeness``) so the old ``inference_demo_*.jpg`` / ``detection_samples.json``
(legacy YOLOv8n + ResNet18 evidence) are not overwritten.

Usage::

    python server/scripts/check_api.py --base-url http://127.0.0.1:8787
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

import httpx
from PIL import Image, ImageDraw, ImageFont

WORKSPACE = Path(__file__).resolve().parents[2]
SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from inference.schema import DetectResponse  # noqa: E402

OLD_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\images")
OLD_VAL_LABELS = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\labels")
# Prefer the new dataset validation images (domain of the deployed YOLO11n model).
NEW_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\val")
NEW_VAL_LABELS = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\yolo_out\labels\val_resize")
VAL_IMAGES = NEW_VAL_IMAGES if NEW_VAL_IMAGES.is_dir() else OLD_VAL_IMAGES
VAL_LABELS = NEW_VAL_LABELS if NEW_VAL_IMAGES.is_dir() else OLD_VAL_LABELS
DOCS_ASSETS = WORKSPACE / "docs" / "assets"

COLORS = {"unripe": (60, 180, 75), "ripe": (255, 190, 40), "overripe": (220, 60, 50)}


def load_font(size: int):
    for name in ("arial.ttf", "Arial.ttf", "DejaVuSans.ttf", "seguiemj.ttf"):
        for base in (Path(r"C:\Windows\Fonts"), Path("/usr/share/fonts/truetype/dejavu")):
            p = base / name
            if p.is_file():
                try:
                    return ImageFont.truetype(str(p), size)
                except OSError:
                    continue
    return ImageFont.load_default()


def select_images(n: int) -> list[Path]:
    """Pick val images with the most class diversity / objects (deterministic)."""
    if not VAL_IMAGES.is_dir():
        return []
    scored = []
    for img_path in sorted(VAL_IMAGES.glob("*.jpg")):
        label = VAL_LABELS / f"{img_path.stem}.txt"
        classes, boxes = set(), 0
        if label.is_file():
            for line in label.read_text(encoding="utf-8", errors="ignore").splitlines():
                parts = line.split()
                if len(parts) >= 5:
                    classes.add(int(parts[0]))
                    boxes += 1
        scored.append(((len(classes), boxes, img_path.name), img_path))
    scored.sort(key=lambda t: t[0], reverse=True)
    return [p for _, p in scored[:n]]


def draw_response(image_path: Path, payload: dict, out_path: Path) -> None:
    """Draw boxes using ONLY the normalized coordinates returned by the API."""
    with Image.open(image_path) as im:
        img = im.convert("RGB")
    draw = ImageDraw.Draw(img)
    w, h = img.size
    font = load_font(max(18, h // 45))
    small = load_font(max(16, h // 60))
    for det in payload["detections"]:
        x1 = det["x"] * w
        y1 = det["y"] * h
        x2 = (det["x"] + det["w"]) * w
        y2 = (det["y"] + det["h"]) * h
        color = COLORS.get(det["label"], (255, 255, 255))
        draw.rectangle([x1, y1, x2, y2], outline=color, width=max(3, w // 400))
        text = f'{det["label"]} {det["conf"]:.2f}'
        tx = min(max(x1 + 2, 0), w - 180)
        ty = max(y1 - (font.size + 6), 0)
        bbox = draw.textbbox((tx, ty), text, font=font)
        draw.rectangle(bbox, fill=color)
        draw.text((tx, ty), text, fill=(20, 20, 20), font=font)
    counts = payload["counts"]
    header = (
        f"engine={payload['engine']}  total={payload['total']}  "
        f"unripe={counts['unripe']} ripe={counts['ripe']} overripe={counts['overripe']}  "
        f"elapsed={payload['elapsed_ms']} ms"
    )
    bbox = draw.textbbox((12, 10), header, font=small)
    draw.rectangle([bbox[0] - 6, bbox[1] - 6, bbox[2] + 6, bbox[3] + 6], fill=(0, 0, 0))
    draw.text((12, 10), header, fill=(255, 255, 255), font=small)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path, quality=92)


def check_contract(payload: dict) -> DetectResponse:
    """Validate the JSON contract (raises on any deviation)."""
    model = DetectResponse.model_validate(payload)
    assert model.ok is True
    assert model.total == len(model.detections)
    assert model.total == sum(model.counts.model_dump().values())
    if model.total:
        confs = [d.conf for d in model.detections]
        assert confs == sorted(confs, reverse=True), "detections must be sorted by conf desc"
        assert abs(sum(model.ratios.model_dump().values()) - 1.0) < 1e-3
    for d in model.detections:
        assert d.x + d.w <= 1.001 and d.y + d.h <= 1.001
        assert d.label in ("unripe", "ripe", "overripe")
    return model


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify a running backend end-to-end")
    parser.add_argument("--base-url", default="http://127.0.0.1:8787")
    parser.add_argument("--num", type=int, default=3)
    parser.add_argument("--out", default=str(DOCS_ASSETS))
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--conf", type=float, default=0.25)
    parser.add_argument("--engine", default="det", help="det (default) | two-stage | csp2")
    parser.add_argument("--prefix", default="apple_ripeness", help="output file prefix")
    parser.add_argument("--samples", default="apple_ripeness_samples.json", help="samples JSON filename")
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    url = args.base_url.rstrip("/")
    failures: list[str] = []

    with httpx.Client(timeout=180.0) as client:
        print(f"== GET {url}/api/health")
        t0 = time.perf_counter()
        health = client.get(f"{url}/api/health").json()
        print(
            f"   ok={health.get('ok')} status={health.get('status')} "
            f"device={health.get('device')} latency={(time.perf_counter() - t0) * 1000:.0f} ms"
        )
        print(f"   versions={health.get('versions')}")
        if not health.get("ok"):
            failures.append(f"health not ok: {health.get('load_error')}")
        models = health.get("models") or {}
        print(
            f"   engines={models.get('engines')} defaultEngine={models.get('defaultEngine')} "
            f"weights={Path(models.get('detector', {}).get('weights', '')).name} "
            f"twoStageEnabled={models.get('twoStage', {}).get('enabled')} csp2={models.get('csp2')}"
        )
        if "det" not in (models.get("engines") or []):
            failures.append(f"expected 'det' engine, got {models.get('engines')}")

        images = select_images(args.num)
        if not images:
            failures.append(f"no validation images found under {VAL_IMAGES}")
        samples = []
        for idx, image_path in enumerate(images, start=1):
            raw = image_path.read_bytes()
            print(f"== POST {url}/api/detect  {image_path.name}  engine={args.engine}")
            t0 = time.perf_counter()
            resp = client.post(
                f"{url}/api/detect",
                files={"image": (image_path.name, raw, "image/jpeg")},
                data={"conf": args.conf, "imgsz": args.imgsz, "engine": args.engine},
            )
            client_ms = round((time.perf_counter() - t0) * 1000)
            if resp.status_code != 200:
                failures.append(f"{image_path.name}: HTTP {resp.status_code} {resp.text[:300]}")
                continue
            payload = resp.json()
            try:
                model = check_contract(payload)
            except Exception as exc:  # noqa: BLE001
                failures.append(f"{image_path.name}: contract violation: {exc}")
                continue
            if model.total == 0:
                failures.append(f"{image_path.name}: zero detections")
            demo_path = out_dir / f"{args.prefix}_demo_{idx}.jpg"
            draw_response(image_path, payload, demo_path)
            print(
                f"   engine={model.engine} total={model.total} counts={model.counts.model_dump()} "
                f"server_elapsed={model.elapsed_ms} ms client_roundtrip={client_ms} ms -> {demo_path.name}"
            )
            samples.append(
                {
                    "sample_id": f"sample_{idx}",
                    "source": "val image (held-out; new-dataset close-up set unless fallback)",
                    "image_sha256_12": hashlib.sha256(raw).hexdigest()[:12],
                    "image": model.image.model_dump(),
                    "engine": model.engine,
                    "device": model.device,
                    "elapsed_ms": model.elapsed_ms,
                    "client_roundtrip_ms": client_ms,
                    "counts": model.counts.model_dump(),
                    "total": model.total,
                    "ratios": model.ratios.model_dump(),
                    "detections": [d.model_dump() for d in model.detections],
                }
            )

        # new ONNX route + legacy alias (both must serve the same current model)
        onnx_new = f"{url}/models/apple_ripeness.onnx"
        onnx_legacy = f"{url}/models/yolov8n_apple.onnx"
        print(f"== GET {onnx_new}")
        r = client.get(onnx_new)
        if r.status_code == 200:
            print(f"   HTTP 200, {len(r.content)} bytes, {r.headers.get('content-type')}")
            if len(r.content) < 100_000:
                failures.append("ONNX download suspiciously small")
            r2 = client.get(onnx_legacy)
            print(f"== GET {onnx_legacy} (legacy alias) -> HTTP {r2.status_code}, {len(r2.content)} bytes")
            if r2.status_code != 200 or r2.content != r.content:
                failures.append("legacy ONNX alias must serve the same bytes as apple_ripeness.onnx")
        else:
            print(f"   HTTP {r.status_code}: {r.text[:200]}")
            failures.append(f"ONNX endpoint returned {r.status_code}")

    samples_path = out_dir / args.samples
    actual_engine = samples[0]["engine"] if samples else args.engine
    samples_path.write_text(
        json.dumps(
            {
                "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                "description": (
                    "Real /api/detect responses on held-out validation images. "
                    "Filenames are anonymised; coordinates are normalised to the original image."
                ),
                "engine": actual_engine,
                "device": "cpu",
                "samples": samples,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    print(f"== wrote {samples_path} ({len(samples)} samples)")

    if failures:
        print("\nFAILURES:")
        for f in failures:
            print(f"  - {f}")
        return 1
    print("\nALL CHECKS PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
