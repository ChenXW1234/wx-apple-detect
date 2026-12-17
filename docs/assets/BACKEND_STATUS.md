# Backend Status — vision inference service

**Status: DONE (round 7 model deployment verified).**
Generated: 2026-12-16 (Asia/Shanghai). Machine: AMD Ryzen 7 8745H, Windows 11, CPU only.
**Current default detector: new YOLO11n single-stage model; old YOLOv8n + ResNet18 two-stage is optional/rollback.**
Deployment details, SHA256, measurements, limitations, rollback: [`MODEL_DEPLOY.md`](MODEL_DEPLOY.md).
Voice: [`VOICE_STATUS.md`](VOICE_STATUS.md). Accounts: [`ACCOUNT_STATUS.md`](ACCOUNT_STATUS.md). Weather/POI: [`WEATHER_STATUS.md`](WEATHER_STATUS.md).

## 1. Environment (installed in `.venv`)

| package | version |
|---|---|
| Python | 3.13.9 (from `D:\miniconda\python.exe`) |
| torch / torchvision | **2.15.0+cpu / 0.29.2+cpu** |
| ultralytics | **8.4.237** |
| onnx / onnxruntime | 1.23.2 / **1.32.0** |
| fastapi / uvicorn / python-multipart | 0.168.0 / 0.56.0 / 0.0.34 |
| pillow / pi-heif / numpy / opencv-python | 13.0.0 / 1.4.0 / 2.5.4 / 5.1.0.95 |
| httpx / pytest | 0.29.0 / 9.2.0 |

Pins: `server/requirements.txt`. Sandbox note: `tempfile.mkdtemp` is patched via
`.tmp\pysite\sitecustomize.py`; runtime temp/cache dirs are inside the workspace.

## 2. Current model state (round 7, 2026-12-16)

| item | value |
|---|---|
| default detector | `server/models/apple_ripeness_best.pt` — **YOLO11n** (2,597,537 params / 6.4 GFLOPs), 5,495,891 B, SHA256 `7556138817dbb693c5f1f344a8281653479a4e86cfa31d1e025c99bc5ad716a9` (identical to source `apple_dataset\runs\apple_ripeness-9\weights\best.pt`; `last.pt` not used, different SHA) |
| raw classes → API | `{0:unripe, 1:ripe, 2:overripe}` → **unripe / mature / overripe** (index 1 `ripe`→`mature`; responses never contain `ripe`); health exposes `modelNames` + `classMapping` |
| default engine | **`det`** (single-stage); `APPLE_ENGINE` override; legacy `engine=two-stage` request **falls back to `det`** when classifier disabled |
| old classifier | `crop_cls_resnet18_best.pt` **optional** — loaded only with `APPLE_ENABLE_TWO_STAGE=1`; default `classifier:null`, `engines:["det"]` |
| load/warm-up | 433.5 ms (warm-up 127.7 ms); startup log shows detector path, `classifier: disabled`, engines `['det']` |
| ONNX (new) | `server/models/apple_ripeness.onnx` — 10,625,741 B, SHA256 `11a8b63088d0320c14164f3a357c97fc2be854c72503d4d2de678fb3c32d4708`, opset 12, imgsz 640, input `(1,3,640,640)`, output `(1,7,8400)`, 3 classes |
| ONNX parity | onnxruntime CPU vs torch: **max abs diff 6.714e-04** (real image) / **1.526e-03** (synthetic); `server/models/export_report.json` |
| ONNX routes | `GET /models/apple_ripeness.onnx` (new); `GET /models/yolov8n_apple.onnx` = **legacy alias serving the same new bytes**; old `yolov8n_apple.onnx` (12,748,135 B) kept on disk only as rollback file |
| rollback | old weights + old ONNX untouched; env vars restore old model/two-stage without code changes (see §6) |

Weights copied locally and git-ignored (`server/.gitignore`: `models/*.pt`; ONNX ignored by root `.gitignore`).
Source weight directories were not modified.

## 3. Real validation (round 7; temp port 8790/8791 + temp data dir; 8787 not touched)

**HTTP (8790, new default)** — full curl transcript `.tmp/model-deploy-e2e/http_evidence.txt`:

* `GET /api/health`: `ok=true`; detector weights `…\apple_ripeness_best.pt`, `modelNames=["unripe","ripe","overripe"]`, `classMapping={"ripe":"mature"}`; `engines=["det"]`, `defaultEngine="det"`, `twoStage.enabled=false`, `classifier=null`; `onnx.endpoint="/models/apple_ripeness.onnx"`, `size_bytes=10625741`, legacy alias info present.
* `POST /api/detect` new-val `1130.jpg` (no engine): **`engine:"det"`**, `elapsed_ms:71` (first HTTP call), `total:3`, `counts:{unripe:1,mature:2,overripe:0}`, image 369×277; all `cls_label==det_label`; GT 3 {u1,m2} ✅.
* same image `engine=two-stage`: **falls back — response `engine:"det"`**, `elapsed_ms:36`, `total:3` same counts.
* `engine=nope`: HTTP 400 `{"ok":false,"status":400,"error":"engine 'nope' not available; supported: ['det']"}`.
* old-val orchard `9813a456….jpg` (1920×1080): new model `total:0` (62 ms) — domain-shift example (§5).
* ONNX downloads: new route 200 **10,625,741 B** sha256 `11a8b630…`; legacy alias 200 same bytes.
* `check_api.py` (output to temp dir) → **ALL CHECKS PASSED** (3450.jpg 4, 1130.jpg 3, 22000.jpg 5; 41–42 ms each).

**New vs old on 6 real images** (`scripts/deploy_eval.py`; full data `server/.tmp/model_deploy_report.json`):

| group | new YOLO11n det | old YOLOv8n det | old two-stage | GT total |
|---|---|---|---|---|
| 3 × new-val close-ups (369×277) | mean **42.0 ms**; total 12 | 43.3 ms; total 9 | 71.3 ms; total 9 | 12 (new matches GT exactly: 3/3, 5/5, 4/4) |
| 3 × old-val orchard (1920×1080) | mean **50.3 ms**; total 4 | 45.3 ms; total 93 | **302.7 ms**; total 93 | 75 |
| all 6 | mean **46.2 ms** | 44.3 ms | 187.0 ms | — |

Per-image: new-val `1130.jpg` 3 {u1,m2} (GT same; old two-stage 4 {u2,m2}); `22000.jpg` 5 {m5} (GT same; old 5); `2340_noise.jpg` **4 {u4}** (GT same; old **0**).
Old-val: `9813a456…` new **0** vs old two-stage 34 {u5,m24,o5}; `828e3baa…` new 4 vs old 20; `7050d2db…` new **0** vs old 39.

**Benchmark** (`scripts/benchmark.py --num 10`, new-val images, engine `det`): **mean 31.7 ms / median 28.0 ms / p95 44.3 ms / range 24–47 ms**; 2/10 images 0 detections at conf 0.25. (`server/.tmp/benchmark_new_model.json`; `docs/assets/benchmark.json` is legacy round-1 data.)

**Rollback instance (8791, old detector + `APPLE_ENABLE_TWO_STAGE=1` + `APPLE_ENGINE=two-stage`)**: health shows `baseline_yolov8n_best.pt`, `engines=["det","two-stage"]`, `classifier.arch="resnet18"`, `defaultEngine="two-stage"`; default detect on `9813a456…` → **`engine:"two-stage"`, total 34 {u5,m24,o5}, 244 ms** (matches old round-1 demo); `engine=det` → total 34 {u5,m26,o3}, 29 ms.

**Demos** (new model, boxes from normalized payloads, 2× upscaled):
`docs/assets/apple_ripeness_demo_1.jpg` (1130.jpg, 3: u1/m2), `apple_ripeness_demo_2.jpg` (22000.jpg, 5: m5), `apple_ripeness_demo_3.jpg` (2340_noise.jpg, 4: u4).
Old `inference_demo_1..3.jpg` kept as legacy evidence.

**Live 8787 after Lead restart (2026-12-16; read-only)** — backend health re-check confirmed
`engines=["det"]`, `defaultEngine="det"`, `classifier=null`, `twoStage.enabled=false`,
`weights=apple_ripeness_best.pt`, `modelNames=["unripe","ripe","overripe"]`, `classMapping={"ripe":"mature"}`,
`onnx.endpoint="/models/apple_ripeness.onnx"` (10,625,741 B, legacyAlias=true). mp-detect (frontend) live-tested the
cloud path on 8787: `1130.jpg` → total 3 {u1,m2,o0} 51 ms, `22000.jpg` → total 5 {m5} 56 ms, `engine=two-stage` → 200 with
fallback `engine:"det"` + `cls_label==det_label`; frontend normalization had no `ripe` and no out-of-bounds coords.
On-device (real phone) ONNX inference remains to be verified.

## 4. Tests

`cmd /c tests\run_tests.cmd` → **129 passed, 3 skipped in 45.45 s** (132 tests):
13 inference/API + 47 weather/geo/POI + 23 voice + 40 accounts + **9 model-deploy**
(`test_model_deploy.py`: `ripe→mature` mapping, rejected wrong class layout, default single-stage/`engines==["det"]`,
`two-stage` request→`det` fallback, opt-in two-stage with old classifier, missing-classifier fallback,
ONNX load/shape/sha, ONNX↔torch parity <5e-3). The 3 skips are the real-SAPI voice tests in the
Low-Integrity Agent sandbox (unchanged). The original 121 cases are all retained; `test_api.py`
was adapted to the new `det` default (11→13 cases) and the old two-stage path is still covered
via `Pipeline(enable_two_stage=True)`.

## 5. Known issues / not done (honest)

1. **Domain shift (new default model)**: YOLO11n was trained on `apple_dataset` close-ups
   (369×277, 1–5 apples). On the old 1920×1080 orchard set it under-detects badly: sampled
   30 old-val images → only 13 with ≥1 detection; on the 3 compared old-val images it found
   0/4/0 apples vs 34/20/39 (GT 26/26/23) for the old model. It matches GT on the 3 sampled
   new-val images (3/3, 5/5, 4/4) where the old model missed 4/4 on one noisy image.
   **Frontend/acceptance tests must use new-dataset-style close-ups**, or roll back (§6).
2. **No formal mAP/validation metrics** were computed in this backend (serving only; spot-check
   comparison only). `overripe` is rare in sampled data; most new-model predictions are
   `mature`/`unripe`.
3. **On-device ONNX inference not tested on a phone** — only onnxruntime CPU parity vs torch
   was verified. Old ONNX is no longer served by the legacy URL (alias returns new model).
4. **Optional two-stage / csp2 are old-domain models**: enabling them is a rollback/compat
   path; `engine=csp2` in the round-7 contract runs detector-only (no classifier fusion).
5. Accounts/voice/weather limitations are tracked in their own status docs: dev-mode auth is
   demo-grade, no rate limiting/HTTPS, SAPI needs a normal Windows user context, QWeather/AMap
   keys were rejected by providers at the last real check (2026-12-14).
6. Latency: new single-stage is 24–71 ms on tested images; optional two-stage remains
   apple-count-dependent (legacy 923 ms worst case on a 12 MP image with 83 apples); requests
   are serialized by one model pair per process.
7. 8787 was not restarted/touched; Lead restarts it. Verification used temp ports 8790/8791
   and temp data dirs (closed afterwards).

## 6. Rollback (no code change)

```ini
# server/.env (or process env), then restart
APPLE_DETECTOR_WEIGHTS=C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\weights\baseline_yolov8n_best.pt
APPLE_ENABLE_TWO_STAGE=1
APPLE_ENGINE=two-stage
```
→ old YOLOv8n + old ResNet18 two-stage, verified in §3. For old detector only (single stage):
set only `APPLE_DETECTOR_WEIGHTS`. To roll the ONNX back as well, re-export the old weights
into `server/models/apple_ripeness.onnx` (`export_onnx.py --weights <old> --out ...`).
Details: `MODEL_DEPLOY.md` §11. Restore new defaults by clearing the env vars
(`APPLE_ENABLE_TWO_STAGE=0`, `APPLE_ENGINE=det`) and re-running `export_onnx.py`.

## 7. Reproduce

```powershell
powershell -ExecutionPolicy Bypass -File server\scripts\setup_env.ps1
powershell -ExecutionPolicy Bypass -File server\start.ps1            # or server\start.cmd ; Lead restarts 8787
.venv\Scripts\python.exe server\scripts\export_onnx.py               # new model -> apple_ripeness.onnx + parity
.venv\Scripts\python.exe server\scripts\deploy_eval.py               # new vs old, demos, report
.venv\Scripts\python.exe server\scripts\check_api.py --base-url http://127.0.0.1:8787 --out server\.tmp\check-api
powershell -ExecutionPolicy Bypass -File server\tests\run_tests.ps1  # 132 tests (129 pass / 3 skip)
```

## 8. Files (round 7 changes / additions)

* `server/models/apple_ripeness_best.pt` (new weights), `apple_ripeness.onnx` (new ONNX),
  `export_report.json` (new report), `export_report_yolov8n_legacy.json` (archived old),
  `yolov8n_apple.onnx` (old, rollback only).
* `server/inference/{config,detector,pipeline}.py`; `server/app.py`.
* `server/scripts/{export_onnx,deploy_eval,check_api,benchmark}.py`.
* `server/tests/{test_api,test_model_deploy}.py`; `server/.env.example`; `server/.gitignore`; `server/README.md`.
* `docs/assets/MODEL_DEPLOY.md` (this round), `docs/assets/BACKEND_STATUS.md` (this file),
  `docs/assets/apple_ripeness_demo_1..3.jpg`.
* Runtime (gitignored): `server/.tmp/model_deploy_report.json`, `.tmp/model-deploy-e2e/http_evidence.txt`,
  `server/.tmp/benchmark_new_model.json`, `server/.tmp/check-api-new/`.
