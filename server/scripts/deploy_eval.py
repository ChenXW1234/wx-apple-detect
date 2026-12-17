"""Round-7 deployment evaluation: new YOLO11n single-stage model vs the old
YOLOv8n two-stage pipeline, plus demo images.

Real measurements only (no estimates):

* new default ``Pipeline()``  -> engine ``det`` (YOLO11n, classes unripe/ripe/overripe (round 8: no mature alias))
* old pipeline                -> old YOLOv8n detector + old ResNet18 classifier, engine ``two-stage``
* old detector only           -> old pipeline, engine ``det`` (isolates detector cost)

Outputs
-------
* ``docs/assets/apple_ripeness_demo_1..3.jpg`` — boxes drawn from the NEW model payloads
* ``server/.tmp/model_deploy_report.json``     — every number used in MODEL_DEPLOY.md
* console summary table

Usage::

    .venv\\Scripts\\python.exe server\\scripts\\deploy_eval.py
"""

from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import sys
import time
from pathlib import Path

WORKSPACE = Path(__file__).resolve().parents[2]
SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from PIL import Image, ImageDraw, ImageFont  # noqa: E402

from inference.config import (  # noqa: E402
    ARTIFACT_DIR,
    CLASSIFIER_WEIGHTS,
    DETECTOR_WEIGHTS,
    ENABLE_TWO_STAGE,
    NAMES,
    OLD_DETECTOR_WEIGHTS,
    ONNX_PATH,
)
from inference.pipeline import Pipeline  # noqa: E402

NEW_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\val")
NEW_VAL_LABELS = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\yolo_out\labels\val_resize")
OLD_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\images")
OLD_VAL_LABELS = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\labels")
DOCS_ASSETS = WORKSPACE / "docs" / "assets"
DEFAULT_OUT = SERVER_DIR / ".tmp" / "model_deploy_report.json"
COLORS = {"unripe": (60, 180, 75), "ripe": (255, 190, 40), "overripe": (220, 60, 50)}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_image(path: Path) -> Image.Image:
    with Image.open(path) as im:
        return im.convert("RGB")


def label_counts(path: Path) -> dict | None:
    if not path.is_file():
        return None
    counts = {name: 0 for name in NAMES}
    boxes = 0
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        parts = line.split()
        if len(parts) < 5:
            continue
        try:
            idx = int(parts[0])
        except ValueError:
            continue
        if 0 <= idx < len(NAMES):
            counts[NAMES[idx]] += 1
            boxes += 1
    return {"total": boxes, "counts": counts}


def gt_for(path: Path, group: str) -> dict | None:
    labels = OLD_VAL_LABELS if group == "old_val" else NEW_VAL_LABELS
    found = label_counts(labels / f"{path.stem}.txt")
    if found is None and group == "new_val":
        found = label_counts(NEW_VAL_IMAGES / "labels" / f"{path.stem}.txt")
    return found


def font(size: int):
    for name in ("arial.ttf", "Arial.ttf", "DejaVuSans.ttf"):
        for base in (Path(r"C:\Windows\Fonts"), Path(r"C:\usr\share\fonts")):
            p = base / name
            if p.is_file():
                try:
                    return ImageFont.truetype(str(p), size)
                except OSError:
                    pass
    return ImageFont.load_default()


def draw_payload(image: Image.Image, payload: dict, out_path: Path, title: str) -> None:
    """Draw boxes from an /api/detect payload (normalized coords) on a 2x upscaled copy."""
    scale = 2.0 if max(image.size) <= 640 else 1.0
    w, h = int(image.size[0] * scale), int(image.size[1] * scale)
    canvas = image.resize((w, h), Image.LANCZOS) if scale != 1.0 else image.copy()
    draw = ImageDraw.Draw(canvas)
    label_font = font(max(14, h // 28))
    head_font = font(max(13, h // 32))
    for det in payload["detections"]:
        x1, y1 = det["x"] * w, det["y"] * h
        x2, y2 = (det["x"] + det["w"]) * w, (det["y"] + det["h"]) * h
        color = COLORS.get(det["label"], (255, 255, 255))
        draw.rectangle([x1, y1, x2, y2], outline=color, width=max(2, w // 320))
        text = f'{det["label"]} {det["conf"]:.2f}'
        ty = max(y1 - label_font.size - 4, 0)
        tx = min(max(x1, 0), max(w - 110, 0))
        bbox = draw.textbbox((tx, ty), text, font=label_font)
        draw.rectangle(bbox, fill=color)
        draw.text((tx, ty), text, fill=(20, 20, 20), font=label_font)
    header = (
        f"{title}  total={payload['total']}  "
        f"unripe={payload['counts']['unripe']} ripe={payload['counts']['ripe']} overripe={payload['counts']['overripe']}  "
        f"{payload['elapsed_ms']} ms"
    )
    bbox = draw.textbbox((8, 6), header, font=head_font)
    draw.rectangle([bbox[0] - 4, bbox[1] - 4, bbox[2] + 4, bbox[3] + 4], fill=(0, 0, 0))
    draw.text((8, 6), header, fill=(255, 255, 255), font=head_font)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, quality=92)


def pick_diverse(paths: list[Path], count: int, run, min_total: int = 1) -> list[Path]:
    """Pick images where the new model finds the most class diversity/objects."""
    scored = []
    for p in paths:
        payload = run(load_image(p))
        distinct = sum(1 for v in payload["counts"].values() if v > 0)
        scored.append(((distinct, payload["total"], str(p)), p, payload))
    scored.sort(key=lambda item: item[0], reverse=True)
    picked = [p for (distinct, total, _), p, _ in scored if total >= min_total][:count]
    return picked


def stats(values: list[float]) -> dict:
    if not values:
        return {}
    return {
        "n": len(values),
        "mean_ms": round(statistics.mean(values), 1),
        "median_ms": round(statistics.median(values), 1),
        "min_ms": min(values),
        "max_ms": max(values),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate the deployed YOLO11n model vs the old pipeline")
    parser.add_argument("--demos", type=int, default=3)
    parser.add_argument("--new-val", type=int, default=3)
    parser.add_argument("--old-val", type=int, default=3)
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args()

    report: dict = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "ok": False}
    print("loading new pipeline (default: single-stage det, YOLO11n)...")
    new_pipe = Pipeline()
    print(f"  engines={new_pipe.available_engines()} weights={new_pipe.detector.metadata['weights']}")
    print("loading old pipeline (old YOLOv8n + old ResNet18, two-stage)...")
    old_pipe = Pipeline(
        detector_weights=OLD_DETECTOR_WEIGHTS,
        classifier_weights=CLASSIFIER_WEIGHTS,
        enable_two_stage=True,
    )
    print(f"  engines={old_pipe.available_engines()} weights={old_pipe.detector.metadata['weights']}")
    has_old_two_stage = "two-stage" in old_pipe.available_engines()

    def run_new(payloads):
        return new_pipe.run(payloads, engine="det")

    # ---------------- select images ----------------
    new_candidates = sorted(NEW_VAL_IMAGES.glob("*.jpg"))[:40] if NEW_VAL_IMAGES.is_dir() else []
    old_candidates = sorted(OLD_VAL_IMAGES.glob("*.jpg")) if OLD_VAL_IMAGES.is_dir() else []

    if new_candidates:
        demo_paths = pick_diverse(new_candidates, args.demos, run_new, min_total=1)
        # extra new-val images for latency stats (excluding demos)
        extra = [p for p in new_candidates if p not in demo_paths][: max(args.new_val - len(demo_paths), 0)]
        new_eval_paths = demo_paths + extra
    else:
        demo_paths, new_eval_paths = [], []

    old_eval_paths: list[Path] = []
    if old_candidates:
        # pick old orchard images with many GT boxes + class diversity
        scored = []
        for p in old_candidates:
            gt = gt_for(p, "old_val")
            if gt and gt["total"] >= 3:
                distinct = sum(1 for v in gt["counts"].values() if v > 0)
                scored.append(((distinct, gt["total"], p.name), p))
        scored.sort(key=lambda item: item[0], reverse=True)
        old_eval_paths = [p for _, p in scored[: args.old_val]]
        if not old_eval_paths:
            old_eval_paths = old_candidates[: args.old_val]

    demo_paths = demo_paths[: args.demos]
    if not new_eval_paths and not old_eval_paths:
        print("no evaluation images found", file=sys.stderr)
        return 1

    rows = []
    for group, paths in (("new_val", new_eval_paths), ("old_val", old_eval_paths)):
        for p in paths:
            img = load_image(p)
            new_res = new_pipe.run(img, engine="det")
            old_det_res = old_pipe.run(img, engine="det")
            old_ts_res = old_pipe.run(img, engine="two-stage") if has_old_two_stage else None
            row = {
                "group": group,
                "image": p.name,
                "size": [img.size[0], img.size[1]],
                "gt": gt_for(p, group),
                "new_yolo11n_det": {
                    "total": new_res["total"],
                    "counts": new_res["counts"],
                    "elapsed_ms": new_res["elapsed_ms"],
                    "engine": new_res["engine"],
                },
                "old_yolov8n_det": {
                    "total": old_det_res["total"],
                    "counts": old_det_res["counts"],
                    "elapsed_ms": old_det_res["elapsed_ms"],
                    "engine": old_det_res["engine"],
                },
                "old_two_stage": (
                    {
                        "total": old_ts_res["total"],
                        "counts": old_ts_res["counts"],
                        "elapsed_ms": old_ts_res["elapsed_ms"],
                        "engine": old_ts_res["engine"],
                    }
                    if old_ts_res is not None
                    else None
                ),
            }
            rows.append(row)
            gt_text = f"gt={row['gt']['counts']}" if row["gt"] else "gt=n/a"
            ts_text = (
                f"old_ts={row['old_two_stage']['total']}({row['old_two_stage']['elapsed_ms']}ms)"
                if row["old_two_stage"]
                else "old_ts=n/a"
            )
            print(
                f"  {group:<7s} {p.name:<28s} {img.size[0]}x{img.size[1]}  "
                f"new={new_res['total']} {new_res['counts']} ({new_res['elapsed_ms']}ms)  "
                f"old_det={old_det_res['total']} ({old_det_res['elapsed_ms']}ms)  {ts_text}  {gt_text}"
            )

    # ---------------- demos (new model only) ----------------
    demo_info = []
    for i, p in enumerate(demo_paths, start=1):
        img = load_image(p)
        payload = new_pipe.run(img, engine="det")
        out_path = DOCS_ASSETS / f"apple_ripeness_demo_{i}.jpg"
        draw_payload(img, payload, out_path, "YOLO11n (new, det)")
        demo_info.append(
            {
                "image": p.name,
                "size": [img.size[0], img.size[1]],
                "total": payload["total"],
                "counts": payload["counts"],
                "elapsed_ms": payload["elapsed_ms"],
                "file": str(out_path.relative_to(WORKSPACE)).replace("\\", "/"),
            }
        )

    # ---------------- aggregates ----------------
    def aggregate(rows, key, elapsed_key="elapsed_ms"):
        vals = [r[key][elapsed_key] for r in rows if r.get(key)]
        return stats(vals)

    agg = {}
    for group in ("new_val", "old_val"):
        group_rows = [r for r in rows if r["group"] == group]
        agg[group] = {
            "images": len(group_rows),
            "new_yolo11n_det": aggregate(group_rows, "new_yolo11n_det"),
            "old_yolov8n_det": aggregate(group_rows, "old_yolov8n_det"),
            "old_two_stage": aggregate(group_rows, "old_two_stage"),
            "new_total_detections": sum(r["new_yolo11n_det"]["total"] for r in group_rows),
            "old_two_stage_total_detections": sum(
                (r["old_two_stage"] or {}).get("total", 0) for r in group_rows
            ),
            "gt_total": sum((r["gt"] or {}).get("total", 0) for r in group_rows),
        }
    agg["all"] = {
        "images": len(rows),
        "new_yolo11n_det": aggregate(rows, "new_yolo11n_det"),
        "old_yolov8n_det": aggregate(rows, "old_yolov8n_det"),
        "old_two_stage": aggregate(rows, "old_two_stage"),
    }

    report.update(
        {
            "ok": True,
            "models": {
                "new_detector": {
                    "weights": str(DETECTOR_WEIGHTS),
                    "weights_sha256": sha256_file(DETECTOR_WEIGHTS) if DETECTOR_WEIGHTS.is_file() else None,
                    "weights_bytes": DETECTOR_WEIGHTS.stat().st_size if DETECTOR_WEIGHTS.is_file() else None,
                    "names": new_pipe.detector.metadata["names"],
                    "model_names": new_pipe.detector.metadata["modelNames"],
                    "class_mapping": new_pipe.detector.metadata["classMapping"],
                    "engine_default": new_pipe.info()["defaultEngine"],
                    "engines": new_pipe.available_engines(),
                    "two_stage_enabled": new_pipe.classifier is not None,
                    "env_enable_two_stage": ENABLE_TWO_STAGE,
                },
                "old_detector": {
                    "weights": str(OLD_DETECTOR_WEIGHTS),
                    "names": old_pipe.detector.metadata["names"],
                },
                "old_classifier": {
                    "weights": str(CLASSIFIER_WEIGHTS),
                    "loaded": old_pipe.classifier is not None,
                },
                "onnx": {
                    "path": str(ONNX_PATH),
                    "sha256": sha256_file(ONNX_PATH) if ONNX_PATH.is_file() else None,
                    "bytes": ONNX_PATH.stat().st_size if ONNX_PATH.is_file() else None,
                },
            },
            "demos": demo_info,
            "rows": rows,
            "aggregates": agg,
        }
    )
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

    print("\n=== latency (server elapsed_ms, CPU, in-process) ===")
    for group in ("new_val", "old_val", "all"):
        a = agg[group]
        print(
            f"  {group:<8s} n={a['images']}  new det mean={a['new_yolo11n_det'].get('mean_ms')} ms "
            f"median={a['new_yolo11n_det'].get('median_ms')}  | old det mean={a['old_yolov8n_det'].get('mean_ms')} ms "
            f"| old two-stage mean={a['old_two_stage'].get('mean_ms')} ms"
        )
    print(f"  demos -> {', '.join(d['file'] for d in demo_info)}")
    print(f"  report -> {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
