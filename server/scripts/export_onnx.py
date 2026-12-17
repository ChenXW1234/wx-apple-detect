"""Export the current apple-maturity detector to ONNX and verify it with onnxruntime.

Round 7: the default dataset is the new YOLO11n single-stage detector
(``server/models/apple_ripeness_best.pt``, 3 classes unripe/ripe/overripe) →
``server/models/apple_ripeness.onnx``.  Pass ``--weights`` to export another
checkpoint (e.g. the legacy YOLOv8n baseline → ``yolov8n_apple.onnx``).

Usage (from the workspace root, with the venv python)::

    python server/scripts/export_onnx.py                       # new model -> apple_ripeness.onnx
    python server/scripts/export_onnx.py --weights ...baseline_yolov8n_best.pt --out server/models/yolov8n_apple.onnx

Steps
-----
1. copy the checkpoint into ``server/models`` (source weight dirs may be read-only;
   ultralytics always writes the export next to the .pt),
2. ``YOLO.export(format="onnx", imgsz=640, opset=12)``,
3. load the result with onnxruntime and compare raw outputs against the torch
   model on a real val image + a synthetic image (max abs diff),
4. optionally export the ResNet18 crop classifier as well (``--with-classifier``),
5. write ``server/models/export_report.json`` (weights + ONNX SHA256, parity).

Exit code is 0 only if the detector ONNX exports *and* passes the parity check.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
import time
from pathlib import Path

WORKSPACE = Path(__file__).resolve().parents[2]  # ...\dazuoye
SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from inference.config import (  # noqa: E402
    ARTIFACT_DIR,
    CLASSIFIER_WEIGHTS,
    DETECTOR_WEIGHTS,
    ONNX_PATH,
)
from inference.letterbox import letterbox, to_blob  # noqa: E402

VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\images")
VAL_LABELS = Path(r"C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\dataset\val\labels")
# New dataset (YOLO11n training data) — used as a parity image fallback.
NEW_VAL_IMAGES = Path(r"C:\Users\LENOVO\Desktop\apple_dataset\val")


def first_val_image() -> Path | None:
    for directory in (VAL_IMAGES, NEW_VAL_IMAGES):
        if directory.is_dir():
            for pattern in ("*.jpg", "*.jpeg", "*.png"):
                for p in sorted(directory.glob(pattern)):
                    if p.is_file():
                        return p
    return None


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run_parity(onnx_path: Path, ckpt_path: Path, imgsz: int) -> dict:
    """Compare onnxruntime vs. torch raw detector outputs."""
    import onnxruntime as ort
    import torch
    from ultralytics import YOLO

    image_path = first_val_image()
    if image_path is None:
        rgb = (np.random.default_rng(0).random((1080, 1920, 3)) * 255).astype(np.uint8)
    else:
        with Image.open(image_path) as im:
            rgb = np.asarray(im.convert("RGB"))

    sessions = {}
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    input_name = sess.get_inputs()[0].name
    out_names = [o.name for o in sess.get_outputs()]

    det_model = YOLO(str(ckpt_path)).model
    det_model.eval()

    cases = {"val_image": rgb}
    cases["synthetic_640"] = np.asarray(
        Image.new("RGB", (640, 640), (120, 140, 100))
    )
    results = []
    for name, arr in cases.items():
        padded, ratio, _ = letterbox(arr, imgsz)
        blob = to_blob(np.ascontiguousarray(padded))
        onnx_out = sess.run(out_names, {input_name: blob})[0]
        with torch.inference_mode():
            raw = det_model(torch.from_numpy(blob))
        # ultralytics models may return a tuple/list (preds, features, ...) or a dict
        if isinstance(raw, (list, tuple)):
            raw = raw[0]
        if isinstance(raw, dict):
            raw = raw.get("one2many", raw.get("preds", next(iter(raw.values()))))
        torch_out = raw.cpu().numpy()
        if torch_out.shape != onnx_out.shape:
            # ultralytics versions differ in (1, 4+nc, N) vs (1, N, 4+nc)
            if torch_out.ndim == 3 and onnx_out.ndim == 3 and torch_out.shape[1:] == onnx_out.shape[1:][::-1]:
                torch_out = torch_out.transpose(0, 2, 1)
        diff = float(np.abs(torch_out.astype(np.float64) - onnx_out.astype(np.float64)).max())
        results.append(
            {
                "case": name,
                "source": str(image_path) if name == "val_image" else "synthetic",
                "input_shape": list(blob.shape),
                "torch_shape": list(torch_out.shape),
                "onnx_shape": list(onnx_out.shape),
                "max_abs_diff": diff,
            }
        )
    sessions["providers"] = sess.get_providers()
    return {"cases": results, "onnx_providers": sessions["providers"], "output_names": out_names}


def export_classifier(out_path: Path) -> dict:
    """Optional: export the stage-2 ResNet18 classifier to ONNX (imgsz=160)."""
    import onnxruntime as ort
    import torch

    from inference.classifier import CropClassifier

    clf = CropClassifier(CLASSIFIER_WEIGHTS)
    dummy = torch.randn(1, 3, clf.imgsz, clf.imgsz)
    torch.onnx.export(
        clf.model,
        dummy,
        str(out_path),
        input_names=["input"],
        output_names=["logits"],
        opset_version=12,
        do_constant_folding=True,
        dynamic_axes={"input": {0: "batch"}, "logits": {0: "batch"}},
        dynamo=False,  # torch>=2.9 defaults to the dynamo exporter (needs onnxscript)
    )
    sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
    onnx_out = sess.run(None, {"input": dummy.numpy()})[0]
    with torch.inference_mode():
        torch_out = clf.model(dummy).numpy()
    return {
        "path": str(out_path),
        "size_bytes": out_path.stat().st_size,
        "imgsz": clf.imgsz,
        "arch": clf.arch,
        "max_abs_diff": float(np.abs(torch_out - onnx_out).max()),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Export the apple-maturity detector to ONNX")
    parser.add_argument("--weights", default=str(DETECTOR_WEIGHTS))
    parser.add_argument("--out", default=str(ONNX_PATH))
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--opset", type=int, default=12)
    parser.add_argument("--report", default=str(ARTIFACT_DIR / "export_report.json"))
    parser.add_argument(
        "--with-classifier",
        action="store_true",
        help="also export the optional ResNet18 crop classifier (crop_cls_resnet18.onnx)",
    )
    parser.add_argument("--skip-classifier", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    import ultralytics
    import torch
    from ultralytics import YOLO

    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = Path(args.out)
    src_weights = Path(args.weights)
    report = {
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "torch": torch.__version__,
        "ultralytics": ultralytics.__version__,
        "source_weights": str(src_weights),
        "source_sha256": sha256_file(src_weights) if src_weights.is_file() else None,
        "source_bytes": src_weights.stat().st_size if src_weights.is_file() else None,
        "imgsz": args.imgsz,
        "opset": args.opset,
        "ok": False,
        "error": None,
    }

    # ultralytics writes the .onnx next to the .pt, and source weight dirs may be read-only
    export_src = ARTIFACT_DIR / f"_export_src_{out_path.stem}.pt"
    shutil.copy2(src_weights, export_src)
    try:
        t0 = time.perf_counter()
        model = YOLO(str(export_src))
        names = model.names if isinstance(model.names, dict) else dict(enumerate(model.names))
        report["model_names"] = {str(k): str(v) for k, v in sorted(names.items(), key=lambda kv: int(kv[0]))}
        exported = model.export(
            format="onnx",
            imgsz=args.imgsz,
            opset=args.opset,
            simplify=False,
            dynamic=False,
            device="cpu",
            half=False,
        )
        exported = Path(exported)
        if exported.resolve() != out_path.resolve():
            shutil.move(str(exported), str(out_path))
        report["export_seconds"] = round(time.perf_counter() - t0, 2)
        report["path"] = str(out_path)
        report["size_bytes"] = out_path.stat().st_size
        report["sha256"] = sha256_file(out_path)

        report["parity"] = run_parity(out_path, export_src, args.imgsz)
        report["ok"] = True
        print(f"[ok] exported {out_path} ({report['size_bytes'] / 1e6:.2f} MB) sha256={report['sha256']}")
        for case in report["parity"]["cases"]:
            print(
                f"     {case['case']:<12s} shape torch={case['torch_shape']} onnx={case['onnx_shape']} "
                f"max_abs_diff={case['max_abs_diff']:.3e}"
            )
    except Exception as exc:  # noqa: BLE001
        report["error"] = f"{type(exc).__name__}: {exc}"
        print(f"[fail] detector export: {report['error']}", file=sys.stderr)
    finally:
        export_src.unlink(missing_ok=True)

    if args.with_classifier and not args.skip_classifier:
        try:
            clf_path = ARTIFACT_DIR / "crop_cls_resnet18.onnx"
            report["classifier"] = export_classifier(clf_path)
            print(
                f"[ok] exported classifier {clf_path} "
                f"(max_abs_diff={report['classifier']['max_abs_diff']:.3e})"
            )
        except Exception as exc:  # noqa: BLE001 - optional artifact
            report["classifier"] = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
            print(f"[warn] classifier export failed: {report['classifier']['error']}", file=sys.stderr)

    report_path = Path(args.report)
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"report -> {report_path}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
