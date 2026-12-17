"""Measure real CPU latency of the deployed pipeline on held-out validation images.

Round 7: the default pipeline is the new single-stage YOLO11n detector
(``engine=det``); the old two-stage fusion is only benchmarked when it is
actually enabled (``APPLE_ENABLE_TWO_STAGE=1``). In-process (no HTTP overhead)
so ``elapsed_ms`` is directly comparable with the ``elapsed_ms`` field returned
by ``/api/detect``. Writes ``docs/assets/benchmark.json`` and prints a summary.

Usage::

    python server/scripts/benchmark.py --num 10
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

WORKSPACE = Path(__file__).resolve().parents[2]
SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from inference.config import CLASSIFIER_WEIGHTS, DETECTOR_WEIGHTS, NAMES, ONNX_PATH  # noqa: E402
from inference.pipeline import Pipeline  # noqa: E402

DOCS_ASSETS = WORKSPACE / "docs" / "assets"
# Prefer the new dataset validation images (domain of the deployed YOLO11n model);
# fall back to the old orchard validation set.
NEW_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\val")
OLD_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\images")
VAL_IMAGES = NEW_VAL_IMAGES if NEW_VAL_IMAGES.is_dir() else OLD_VAL_IMAGES
VAL_LABELS = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\labels")
NEW_VAL_LABELS = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\yolo_out\labels\val_resize")


def select_images(n: int) -> list[Path]:
    """Pick a deterministic spread of labelled validation images."""
    if not VAL_IMAGES.is_dir():
        return []
    images = sorted(VAL_IMAGES.glob("*.jpg"))
    if len(images) <= n:
        return images
    idx = np.linspace(0, len(images) - 1, n).round().astype(int)
    return [images[i] for i in idx]


def stats(values: list[float]) -> dict:
    arr = np.asarray(values, dtype=np.float64)
    return {
        "n": int(len(arr)),
        "mean_ms": round(float(arr.mean()), 1),
        "median_ms": round(float(np.median(arr)), 1),
        "p95_ms": round(float(np.percentile(arr, 95)), 1),
        "min_ms": round(float(arr.min()), 1),
        "max_ms": round(float(arr.max()), 1),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--num", type=int, default=10)
    parser.add_argument("--runs", type=int, default=1, help="repeat each image N times (first run is warmup)")
    parser.add_argument("--out", default=str(SERVER_DIR / ".tmp" / "benchmark.json"))
    args = parser.parse_args()

    images = select_images(args.num)
    if not images:
        print(f"no validation images under {VAL_IMAGES}", file=sys.stderr)
        return 1

    t0 = time.perf_counter()
    pipeline = Pipeline()
    load_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    engines = [e for e in ("det", "two-stage") if e in pipeline.available_engines()]
    print(f"pipeline ready in {load_ms} ms (incl. warmup {pipeline.warmup_ms} ms); engines={pipeline.available_engines()}")

    rows = []
    for i, path in enumerate(images, start=1):
        with Image.open(path) as im:
            img = im.convert("RGB")
        width, height = img.size
        row = {"image_id": f"bench_{i}", "size": [width, height]}
        for engine in engines:
            timings = []
            payload = None
            for _ in range(args.runs):
                t0 = time.perf_counter()
                payload = pipeline.run(img, engine=engine)
                timings.append(round((time.perf_counter() - t0) * 1000.0, 1))
            row[engine] = {
                "runs_ms": timings,
                "elapsed_ms_reported": payload["elapsed_ms"],
                "total": payload["total"],
                "counts": payload["counts"],
            }
        rows.append(row)
        parts = [f"{engine}={row[engine]['elapsed_ms_reported']} ms (total={row[engine]['total']})" for engine in engines]
        print(f"  {row['image_id']:<9s} {width}x{height}  " + "  ".join(parts))

    summary = {engine: stats([r[engine]["elapsed_ms_reported"] for r in rows]) for engine in engines}
    report = {
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "device": "cpu",
        "num_images": len(rows),
        "runs_per_image": args.runs,
        "model_load_and_warmup_ms": load_ms,
        "warmup_ms": pipeline.warmup_ms,
        "detector_weights": str(DETECTOR_WEIGHTS),
        "classifier_weights": str(CLASSIFIER_WEIGHTS),
        "two_stage_enabled": pipeline.classifier is not None,
        "default_engine": pipeline.info()["defaultEngine"],
        "engines": engines,
        "val_images": str(VAL_IMAGES),
        "onnx_available": ONNX_PATH.is_file(),
        "names": NAMES,
        "summary": summary,
        "per_image": rows,
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

    print("\n=== CPU latency ===")
    for engine in engines:
        s = summary[engine]
        print(
            f"{engine:>9s}: mean={s['mean_ms']} ms  median={s['median_ms']} ms  "
            f"p95={s['p95_ms']} ms  range=[{s['min_ms']}, {s['max_ms']}] ms  (n={s['n']})"
        )
    print(f"report -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
