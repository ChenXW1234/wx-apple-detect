# Apple Maturity Inference Backend

FastAPI service for the WeChat mini program "apple maturity recognition + farming
decision". It loads the **real trained checkpoints** and returns the strict JSON
contract consumed by `miniprogram/services/detect.js`.

**Round 7 default model:** a new **YOLO11n single-stage** apple detector
(`server/models/apple_ripeness_best.pt`, 3 classes raw `unripe/ripe/overripe`,
served as `unripe/mature/overripe`), engine `det`. The old ResNet18 two-stage
fusion is optional (`APPLE_ENABLE_TWO_STAGE=1`). Full deployment notes, SHA256,
real measurements, limitations and rollback: [`docs/assets/MODEL_DEPLOY.md`](../docs/assets/MODEL_DEPLOY.md).

It also proxies **和风天气 (QWeather)** and **高德地图 (AMap)** — real-time
weather, daily/hourly forecast, agricultural warnings, GeoAPI city search /
reverse geocoding and nearby apple buyers / wholesale markets — so both API keys
stay on the backend and never enter the mini program package. See §10 and
[`docs/WEATHER_GEO.md`](../docs/WEATHER_GEO.md); live key status is recorded in
[`WEATHER_STATUS.md`](../docs/assets/WEATHER_STATUS.md).

```
image ──► YOLO11n apple detector (letterbox 640, conf 0.25, iou 0.7, max_det 100)   [default, engine=det]
             │  boxes (original-image pixel coords)
             ▼
        normalized JSON: counts / ratios / total / detections[]     (ripe → mature, indices 0/1/2)

optional legacy two-stage (APPLE_ENABLE_TWO_STAGE=1, engine=two-stage):
        crop_square(context=1.8) per box → ResNet18 (Resize 160×160 + ImageNet norm)
             → fusion (classifier overrides detector when p ≥ 0.6 and it disagrees)
```

Demo (new model, real inference; boxes drawn from the API responses only):
[`apple_ripeness_demo_1.jpg`](../docs/assets/apple_ripeness_demo_1.jpg),
[`apple_ripeness_demo_2.jpg`](../docs/assets/apple_ripeness_demo_2.jpg),
[`apple_ripeness_demo_3.jpg`](../docs/assets/apple_ripeness_demo_3.jpg).
The old-model demos `inference_demo_1..3.jpg` remain as legacy evidence.

Demo (real inference on held-out validation images, boxes drawn from the API
response only): [`inference_demo_1.jpg`](../docs/assets/inference_demo_1.jpg),
[`inference_demo_2.jpg`](../docs/assets/inference_demo_2.jpg),
[`inference_demo_3.jpg`](../docs/assets/inference_demo_3.jpg).
Raw desensitized responses: [`detection_samples.json`](../docs/assets/detection_samples.json).
Status report: [`BACKEND_STATUS.md`](../docs/assets/BACKEND_STATUS.md).

---

## 1. Environment (verified)

| component | version | note |
|---|---|---|
| Python | 3.13.9 | created from `D:\miniconda\python.exe` |
| torch | 2.15.0+cpu | from `https://download.pytorch.org/whl/cpu` |
| torchvision | 0.29.2+cpu | same index |
| ultralytics | 8.4.237 | stock build; csp2 uses a patched **vendor copy** (see §7) |
| fastapi / uvicorn | 0.168.0 / 0.56.0 | |
| python-multipart | 0.0.34 | multipart upload |
| pillow / pi-heif | 13.0.0 / 1.4.0 | pi-heif avoids ultralytics' runtime auto-install on bad uploads |
| numpy / opencv-python | 2.5.4 / 5.1.0.95 | |
| onnx / onnxruntime | 1.23.2 / 1.32.0 | export + parity verification |
| CPU | AMD Ryzen 7 8745H (8C/16T), Windows 11, no CUDA | all timings below are CPU |

Exact pins: [`requirements.txt`](requirements.txt). Setup from scratch:

```powershell
powershell -ExecutionPolicy Bypass -File server\scripts\setup_env.ps1
```

> **Sandbox note.** Under the DSH Windows workspace-write sandbox, directories
> created by `tempfile.mkdtemp` (mode 0700) are not writable by the creating
> process, which breaks `venv`/`pip`. The workspace uses
> `.tmp\pysite\sitecustomize.py` (enabled via `PYTHONPATH`) to redirect
> `mkdtemp` to `os.makedirs`. The helper scripts set this automatically; on a
> normal machine it is harmless.
>
> In addition, `PIP_CACHE_DIR`, `TMP`, `TEMP`, `MPLCONFIGDIR` and
> `YOLO_CONFIG_DIR` are redirected into the workspace so ultralytics/matplotlib
> never try to write outside it.

## 2. Start the service

```powershell
# recommended (unsigned .ps1 files are blocked by the default execution policy)
server\start.cmd                    # one-click wrapper for start.ps1
powershell -ExecutionPolicy Bypass -File server\start.ps1

# with the optional custom CSP2+GloAttn engine
powershell -ExecutionPolicy Bypass -File server\start.ps1 -EnableCsp2

# custom port
powershell -ExecutionPolicy Bypass -File server\start.ps1 -Port 9000
```

Equivalent direct command (scripts only set the env vars above):

```powershell
cd server
..\.venv\Scripts\python.exe -m uvicorn app:app --host 0.0.0.0 --port 8787
```

The service listens on `0.0.0.0:8787`. Model load + warm-up takes **1.3 s**
(warm-up 160 ms); the first `torch` import costs a few more seconds.

## 3. API

### GET `/api/health`

```json
{
  "ok": true,
  "status": "ok",
  "device": "cpu",
  "host": "0.0.0.0",
  "port": 8787,
  "uptime_s": 42.7,
  "versions": {"torch": "2.15.0+cpu", "ultralytics": "8.4.237", "onnxruntime": "1.32.0", "python": "3.13.9"},
  "models": {
    "device": "cpu",
    "detector": {"weights": "...server\\models\\apple_ripeness_best.pt",
                 "names": ["unripe","mature","overripe"], "modelNames": ["unripe","ripe","overripe"],
                 "classMapping": {"ripe": "mature"},
                 "imgsz": 640, "defaults": {"conf": 0.25, "iou": 0.7, "max_det": 100}},
    "classifier": null,
    "twoStage": {"enabled": false, "requested": false,
                 "reason": "disabled (APPLE_ENABLE_TWO_STAGE=0; single-stage detector only)",
                 "weights": "...crop_cls_resnet18_best.pt"},
    "defaultEngine": "det",
    "fusion": {"cls_override_threshold": 0.6, "enable_cls_override": true, "conf_source": "det"},
    "engines": ["det"],
    "csp2": {"available": false, "weights": "...csp2_gloattn_best.pt",
             "reason": "disabled (pass -EnableCsp2 / set APPLE_ENABLE_CSP2=1)"},
    "warmup_ms": 127.7
  },
  "onnx": {"available": true, "path": "...server\\models\\apple_ripeness.onnx",
           "size_bytes": 10625741, "endpoint": "/models/apple_ripeness.onnx",
           "legacyEndpoint": "/models/yolov8n_apple.onnx", "legacyAlias": true,
           "legacyFile": "...server\\models\\yolov8n_apple.onnx", "legacyFileAvailable": true},
  "integrations": {
    "qweather": {"configured": true, "host": "devapi.qweather.com", "last_error": null, "last_ok_at": null},
    "amap":     {"configured": true, "host": "restapi.amap.com", "last_error": null, "last_ok_at": null}
  },
  "voice": {"tts": "ok", "asr": "ok", "languages": ["zh-CN"], "last_error": null,
            "tts_voice": "Microsoft Huihui Desktop", "asr_recognizer": "MS-2052-80-DESK"},
  "auth": {"mode": "dev", "configured": false, "users": 0}
}
```

`integrations` is the same snapshot served by `GET /api/integrations` (see §10):
configuration flags + the last real upstream error, so a stale key can be
diagnosed without reading the logs. It never contains key material and never
triggers an upstream call. `voice` is the Windows SAPI status (probed once at
startup, see §11); it reads `unavailable` with an explanatory `last_error` on
hosts/sandboxes where the zh-CN engines cannot be activated. `auth` is
`{mode, configured, users}` for the accounts feature (§12) — it never exposes
openids, AppID or secrets.

### POST `/api/detect`

`multipart/form-data`

| field | type | default | notes |
|---|---|---|---|
| `image` | file | required | JPEG/PNG photo |
| `conf` | float | `0.25` | detector confidence, must be in (0,1) |
| `iou` | float | `0.7` | NMS IoU, must be in (0,1] |
| `imgsz` | int | `640` | multiple of 32, 64…1280 |
| `engine` | str | `det` (`DEFAULT_ENGINE`) | `det` (single-stage YOLO11n, default) \| `two-stage` (only when `APPLE_ENABLE_TWO_STAGE=1`; legacy requests fall back to `det` when the classifier is off) \| `csp2` (if enabled) |

Unknown extra form fields (the mini program also sends `plotId`/`variety`) are
ignored, so the frontend needs no changes.

Response (strict contract, field names/semantics are frozen):

```json
{
  "ok": true,
  "engine": "det",
  "device": "cpu",
  "elapsed_ms": 42,
  "image": {"width": 369, "height": 277},
  "counts": {"unripe": 1, "mature": 2, "overripe": 0},
  "total": 3,
  "ratios": {"unripe": 0.3333, "mature": 0.6667, "overripe": 0.0},
  "detections": [
    {
      "id": 0,
      "cls": 1,
      "label": "mature",
      "conf": 0.9813,
      "det_label": "mature",
      "cls_label": "mature",
      "x": 0.252919, "y": 0.282353, "w": 0.376566, "h": 0.483691
    }
  ]
}
```

* `x/y/w/h` — **normalized to the original image** (top-left + width/height),
  clipped to `[0,1]`, 6 decimals.
* `conf` — confidence used for ranking; by default the detector box confidence.
* `label` — fused label; `det_label` — detector class; `cls_label` — classifier
  class. For `engine=det` (the default) stage 2 is skipped, so
  `cls_label == det_label`; the new model's raw class `ripe` is always served as
  `mature` (indices 0/1/2 unchanged, the response never contains `ripe`).
* `engine` in the response is the engine that **actually ran**: a legacy
  `engine=two-stage` request falls back to `det` when the optional classifier is
  not enabled (`APPLE_ENABLE_TWO_STAGE=0`), and the response reports `det`.
  Unknown engines are still rejected with HTTP 400.
* `detections` sorted by `conf` descending, `id` re-assigned 0…N-1.
* `counts` / `ratios` are derived from `label`, `total == len(detections)`.
* `max_det = 100` (contract cap); empty images return `total: 0`,
  `ratios: {0,0,0}` and `detections: []`.

Fusion policy (only used by the optional `two-stage` engine,
`server/inference/fusion.py`, configurable by env): if classifier
`softmax ≥ APPLE_CLS_OVERRIDE_THRESHOLD` (**0.6**) **and** its class differs
from the detector class, the classifier label wins; otherwise the detector
label is kept. `APPLE_CONF_SOURCE` = `det` (default) | `cls` | `product`.

Errors are always JSON: `{"ok": false, "status": <code>, "error": "<reason>"}`.
`400` invalid params/decoding, `413` >30 MB upload, `422` missing `image`
field, `503` models failed to load.

### GET `/api/weather`

Polyglot proxy for 和风天气 v7: `weather/now`, `weather/7d`, `weather/24h`,
`warning/now`, `minutely/5m`, `astronomy/sun` + a GeoAPI lookup for the display
name. Query: `lon`、`lat` (required, decimal degrees), `days` (1–7, default 7),
`city` (optional display label).

Success returns the frozen `Weather` contract of
[`docs/WEATHER_GEO.md`](../docs/WEATHER_GEO.md) §2.1:

```json
{
  "ok": true, "source": "qweather", "sourceLabel": "和风天气", "updatedAt": "12-14 16:20",
  "location": {"name": "栖霞市", "lat": 37.3, "lon": 120.84, "city": "烟台市", "adcode": "101120509"},
  "now": {"temp": 6, "feelsLike": 4, "text": "晴", "icon": "sunny", "humidity": 56, "precip": 0.0,
          "pressure": 1021, "vis": 16, "windDir": "西北风", "windLevel": 3, "windSpeed": 12, "obsTime": "12-14 16:20"},
  "daily": [{"date": "2026-12-14", "weekday": "周一", "dateLabel": "今天", "text": "晴", "icon": "sunny",
             "tempMin": -3, "tempMax": 6, "rainProb": 0, "rainMm": 0.0, "windDir": "西北风",
             "windLevel": 3, "sunrise": "07:05", "sunset": "16:48", "uvIndex": 2, "frostRisk": true}],
  "hourly": [{"time": "17:00", "dateLabel": "今天", "temp": 6, "text": "晴", "icon": "sunny",
              "rainProb": 10, "precip": 0.0, "windDir": "西北风", "windLevel": 3}],
  "minutely": {"summary": "未来两小时无降水", "updateTime": "12-14 16:20", "precip": [0.0, 0.0]},
  "astronomy": {"sunrise": "07:05", "sunset": "16:48", "moonPhase": "残月"},
  "alerts": [{"type": "frost", "level": "预警", "title": "霜冻橙色预警", "date": "12-14",
              "window": "未来 24 小时", "detail": "...", "color": "frost", "source": "和风天气", "pubTime": "12-14 15:40"}]
}
```

* `icon` is normalised to the frontend keys
  `sunny/cloudy/overcast/light-rain/rain/heavy-rain/thunder/snow/sleet/windy/fog`;
* `alerts[].type` ∈ `frost|rain|wind|snow|other`, `alerts[].level` ∈
  `提示|注意|预警|红色预警` (from `severityColor`/`severity`/Chinese `level`);
* `daily[].frostRisk` = `tempMin <= 2℃` or the forecast text mentions frost;
* `daily[].rainProb` is derived from the icon + `precip` (7d has no `pop`);
* optional endpoints failing degrade to `[]`/fallback values and are listed in
  `degraded`; only `now` + `daily` failing makes the whole payload `ok:false`.

Upstream failures are **HTTP 200** (never 500):

```json
{ "ok": false, "source": "unavailable",
  "reason": "QWeather HTTP 403: forbidden (invalid key, disabled project, IP whitelist or wrong host)",
  "upstream": { "geo": 404, "now": 403 } }
```

Cache: successful payloads 10 min per coordinate/days/city; failures are never
cached. Missing `lon`/`lat` also returns HTTP 200 `ok:false` (non-numeric values
are rejected with FastAPI's 422), so the mini program always degrades uniformly.

### GET `/api/weather/geo`

* city search: `?q=栖霞` → `{"ok":true,"source":"qweather","cities":[{"id","name","adm1","adm2","lat","lon","district"}]}`;
* reverse geocode: `?lon=120.8421&lat=37.3052` → `{"ok":true,"source":"qweather","city":{"name","adm1","adm2","lat","lon"}}`;
* if QWeather GeoAPI is not configured/unavailable, reverse geocoding falls back
  to AMap `v3/geocode/regeo` (`"source":"amap"` only for that fallback);
* failures use the same `{ok:false, source:"unavailable", reason, upstream?}` shape.
  Cache: 1 hour.

### GET `/api/poi`

Nearby apple buyers / wholesale markets via AMap `v3/place/around`. Query:
`lon`、`lat` (required), `radius` (metres, default 8000, clamped to 500–50000),
`keywords` (default `苹果收购 果品批发市场`, normalised to AMap `a|b`), `limit`
(default 20, max 20).

```json
{
  "ok": true, "source": "amap", "sourceLabel": "高德地图",
  "center": {"lon": 120.84, "lat": 37.3},
  "pois": [{"id": "B123", "name": "栖霞果品批发市场", "address": "山东省…", "distanceM": 1200,
            "tag": "批发市场", "qtype": "购物服务;市场", "lat": 37.31, "lon": 120.85,
            "tel": "0535-xxxx", "quote": null}]
}
```

`pois` sorted by `distanceM` ascending; `tag` ∈ `苹果收购|批发市场|果品交易|合作社|其他`;
`quote` is always `null` (AMap has no purchase price — never fabricate one).
Cache: 30 minutes. AMap errors (e.g. `{"status":"0","info":"USERKEY_PLAT_NOMATCH","infocode":"10009"}`)
become `{ok:false, reason:"Amap 10009: USERKEY_PLAT_NOMATCH - service platform mismatch …", upstream:{"poi":10009}}`.

### GET `/api/integrations`

```json
{ "ok": true,
  "integrations": {
    "qweather": {"configured": true, "host": "devapi.qweather.com", "last_error": "HTTP 403", "last_ok_at": null},
    "amap":     {"configured": true, "host": "restapi.amap.com", "last_error": "USERKEY_PLAT_NOMATCH(10009)", "last_ok_at": null}
  },
  "checkedAt": "2026-12-14T16:59:05+08:00" }
```

`last_error` is the short summary of the most recent **real** upstream call
(cleared on the next success); no key material is ever returned. The same
`integrations` object is embedded in `GET /api/health`. Both payloads also carry
a `voice` block (`{"tts":"ok|unavailable","asr":"ok|unavailable","languages":["zh-CN"],"last_error":…}`)
for the Windows SAPI speech endpoints — see [§11](#11-voice-chinese-tts--asr-windows-sapi-key-free).

### GET `/api/tts` and POST `/api/asr` (voice)

Windows SAPI Chinese speech, no keys. `GET /api/tts?text=<中文>&rate=0` returns a
real `audio/wav` (`X-TTS-Cache: hit|miss`) or **HTTP 200** JSON `{"ok":false,"reason":…}`
on any failure. `POST /api/asr` (multipart `audio` + optional `hints` JSON array
string) returns `{"ok":true,"text","confidence","engine":"sapi-zh-CN"}` or
`{"ok":false,"reason":…}`, always HTTP 200. Details, cache and limitations:
[§11](#11-voice-chinese-tts--asr-windows-sapi-key-free).

### Accounts / per-user data (`/api/auth/*`, `/api/avatar/{uid}`)

WeChat (`code` → `jscode2session`) or dev (`clientId` → `dev:<clientId>`) login,
auto-registration, HMAC bearer tokens (30 d), profile, full personal snapshot
sync into a per-user SQLite file, avatar upload, and `auth` status in
health/integrations. Failures are HTTP 200 `{ok:false, reason}`; only auth
failures are 401. Full contract, storage layout, privacy/backup notes and
configuration: [§12](#12-accounts-wechat--dev-login--per-user-sqlite--data-sync).

### GET `/models/apple_ripeness.onnx` (new, round 7)

Static ONNX detector for on-device inference: the **new YOLO11n model**
(10,625,741 bytes, opset 12, imgsz 640, input `(1,3,640,640)`, output
`(1,7,8400)` = 4 box + 3 class channels, classes `unripe/mature/overripe`).
Returns `404` `{"ok": false, ...}` if the export artifact is missing.
SHA256: `11a8b63088d0320c14164f3a357c97fc2be854c72503d4d2de678fb3c32d4708`.

### GET `/models/yolov8n_apple.onnx` (legacy alias)

Kept for old mini-program builds: it now serves the **same new**
`apple_ripeness.onnx` bytes (the URL name is legacy only). The old YOLOv8n ONNX
is still on disk at `server/models/yolov8n_apple.onnx` as a rollback artifact
but is no longer served. See [`docs/assets/MODEL_DEPLOY.md`](../docs/assets/MODEL_DEPLOY.md).

### GET `/`

Service index (endpoints + docs link). Interactive OpenAPI docs at `/docs`.

## 4. Models and conversion

**Current default (round 7 — see [`docs/assets/MODEL_DEPLOY.md`](../docs/assets/MODEL_DEPLOY.md))**

| checkpoint | role | state |
|---|---|---|
| `server/models/apple_ripeness_best.pt` (copied from `apple_dataset\runs\apple_ripeness-9\weights\best.pt`) | **new YOLO11n single-stage detector**, 2,597,537 params / 6.4 GFLOPs, raw classes `{0:unripe, 1:ripe, 2:overripe}` → served as `unripe/mature/overripe` | **loaded, default; engine `det`** |
| `server/models/apple_ripeness.onnx` | ONNX export of the above (10.63 MB, opset 12, imgsz 640) | **served by `/models/apple_ripeness.onnx`** |
| `apple_maturity_detection_v1\weights\crop_cls_resnet18_best.pt` | old ResNet18 crop classifier, `imgsz=160` | **optional stage 2** — loaded only when `APPLE_ENABLE_TWO_STAGE=1` |
| `apple_maturity_detection_v1\weights\baseline_yolov8n_best.pt` | old YOLOv8n baseline detector (3,133,193 params / 8.6 GFLOPs) | **rollback only** (not loaded by default) |
| `apple_maturity_detection_v1\weights\csp2_gloattn_best.pt` | custom CSP2+GloAttn detector (patched ultralytics) | optional `engine=csp2` (opt-in, unchanged) |

Detector precedence (`inference/config.py`): `APPLE_DETECTOR_WEIGHTS` →
`server/models/apple_ripeness_best.pt` → new run's source `best.pt` → old
`baseline_yolov8n_best.pt`. Defaults: `APPLE_ENABLE_TWO_STAGE=0`,
`APPLE_ENGINE=det`; `APPLE_CLASSIFIER_WEIGHTS` can override the optional stage-2
path. Class mapping (raw `ripe` → contract `mature`, indices 0/1/2 aligned) is
done in `inference/detector.py`; `/api/health` exposes `names`, `modelNames` and
`classMapping`. Settings for the legacy two-stage path (`crop_square(context=1.8)`,
Resize 160×160 + ImageNet norm, `NAMES`) are unchanged.

### ONNX export

```powershell
# new default model -> server/models/apple_ripeness.onnx (imgsz 640, opset 12, 3 classes)
.venv\Scripts\python.exe server\scripts\export_onnx.py
# legacy rollback export (optional): old YOLOv8n -> another .onnx file
.venv\Scripts\python.exe server\scripts\export_onnx.py --weights C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\weights\baseline_yolov8n_best.pt --out server\models\yolov8n_apple.onnx --report server\models\export_report_yolov8n_legacy.json
# optional: also export the ResNet18 classifier (crop_cls_resnet18.onnx)
.venv\Scripts\python.exe server\scripts\export_onnx.py --with-classifier
```

* copies the read-only checkpoint into `server/models/` (ultralytics writes the
  `.onnx` next to the `.pt`) and deletes the copy afterwards;
* exports `imgsz=640, opset=12, simplify=False, dynamic=False`; the new model
  (YOLO11n) → `server/models/apple_ripeness.onnx` (10,625,741 bytes, SHA256
  `11a8b630…4708`; export 1.29 s);
* verifies with `onnxruntime` against the torch model on a real image + a
  synthetic image. Measured parity: **max abs diff 6.714e-04** (real image) and
  **1.526e-03** (synthetic), identical output shapes `(1, 7, 8400)`, provider
  `CPUExecutionProvider`; the old baseline parity (1.862e-03 / 6.104e-04) is
  archived in `export_report_yolov8n_legacy.json`;
* writes `server/models/export_report.json` (weights + ONNX SHA256, names,
  parity). `--with-classifier` exports `crop_cls_resnet18.onnx`
  (`dynamo=False` because torch ≥2.9 defaults to the dynamo exporter which
  needs `onnxscript`).

Served as `GET /models/apple_ripeness.onnx` (+ legacy alias
`GET /models/yolov8n_apple.onnx`).

## 5. Measured CPU performance

**New default model (YOLO11n, single-stage `det`, round 7)** — 10 new-dataset
validation images (369×277–404×303), warm models, in-process `elapsed_ms`:

| engine | mean | median | p95 | min | max |
|---|---|---|---|---|---|
| `det` (YOLO11n single-stage) | **31.7 ms** | 28.0 ms | 44.3 ms | 24 ms | 47 ms |

pipeline load + warm-up 433.5 ms (warm-up 127.7 ms); 2/10 sampled new-val
images produced zero detections at conf 0.25. Full data:
`server/.tmp/benchmark_new_model.json` (runtime scratch; the checked-in
[`benchmark.json`](../docs/assets/benchmark.json) is the legacy round-1 data).

Old vs new on the same images (`server/scripts/deploy_eval.py`, 6 images):

| group | new YOLO11n `det` | old YOLOv8n `det` | old two-stage |
|---|---|---|---|
| 3 × new-val close-ups | mean **42.0 ms** | 43.3 ms | 71.3 ms |
| 3 × old-val 1920×1080 orchard | mean **50.3 ms** | 45.3 ms | 302.7 ms |
| all 6 | mean **46.2 ms** | 44.3 ms | 187.0 ms |

The speed win comes from dropping the per-crop classifier stage (old two-stage
grows with apple count: 317–380 ms on 34–39 apples vs 39–69 ms for the new
single-stage model); the detector itself is in the same ~30–60 ms ballpark as the
old YOLOv8n. HTTP end-to-end on the new model: 41–46 ms server / 45–47 ms client
round-trip for 369×277 images (3 samples). Cold start: torch import ~2–3 s,
pipeline load + warm-up 0.43 s. Legacy two-stage numbers (2026-12-14, 10 old
images: mean 209.9 ms / det 49.4 ms) are kept in the legacy sections below.

> **Domain note (important):** the new YOLO11n model was trained on
> `apple_dataset` (369×277 close-ups, 1–3 apples). On the old 1920×1080 orchard
> photos it under-detects badly (e.g. 0 detections vs 34 for the old model on
> `9813a456…jpg`); on new-val close-ups it matches GT exactly on the 3 sampled
> images (3/3, 5/5, 4/4) while the old model missed 4/4 on a noisy image. See
> [`MODEL_DEPLOY.md`](../docs/assets/MODEL_DEPLOY.md) §9.

## 6. Tests and verification scripts

```powershell
# 132 pytest cases: 13 inference/API + 47 weather/geo/POI + 23 voice + 40 accounts + 9 model-deploy
# (round 7: test_model_deploy covers YOLO11n class mapping (ripe->mature), default
#  det engine, legacy two-stage request -> det fallback, opt-in two-stage with the
#  old classifier, missing-classifier fallback, ONNX load/parity; test_api was
#  adapted to the new det default; the original 121 cases are all retained;
#  voice: 20 hermetic + 3 real-SAPI that skip with a reason when SAPI is blocked;
#  accounts: dev/WeChat + username/password, tokens, isolation, snapshots, avatars,
#  credential binding, PBKDF2, migration - temp data dir, faked WeChat upstream;
#  weather/geo/POI fake the upstream transport; TestClient runs in-process)
server\tests\run_tests.cmd
# (equivalently: powershell -ExecutionPolicy Bypass -File server\tests\run_tests.ps1)

# live HTTP verification (new model): health, 3 real /api/detect calls (engine=det),
# ONNX download (new route + legacy alias), writes apple_ripeness_demo_*.jpg and
# apple_ripeness_samples.json (use --out to avoid touching docs/assets)
.venv\Scripts\python.exe server\scripts\check_api.py --base-url http://127.0.0.1:8787

# round-7 deployment evaluation: new YOLO11n vs old YOLOv8n (+old two-stage) on
# real images, latency, GT comparison; regenerates docs/assets/apple_ripeness_demo_*.jpg
# and writes server/.tmp/model_deploy_report.json
.venv\Scripts\python.exe server\scripts\deploy_eval.py

# real upstream connectivity for the weather/POI integrations (no mocks, no cache;
# exit code 0 = all good, 1 = invalid/unavailable key). Never prints keys.
.venv\Scripts\python.exe server\scripts\check_integrations.py

# live voice verification: WAV headers, X-TTS-Cache miss->hit, TTS->ASR round-trip
# (needs a server process with real Windows SAPI; prints every measured value and
#  writes server/.tmp/voice_report.json)
.venv\Scripts\python.exe server\scripts\check_voice.py --base-url http://127.0.0.1:8787

# live accounts verification: dev login, empty me, profile, snapshot roundtrip,
# 2-user isolation, 401, avatar upload/read, logout, auth status,
# register / password login / credential binding (round 6)
# (creates three throw-away users in the server's data dir; writes server/.tmp/auth_report.json)
.venv\Scripts\python.exe server\scripts\check_auth.py --base-url http://127.0.0.1:8787

# CPU latency benchmark of the deployed pipeline -> server/.tmp/benchmark.json
# (round 7 default engine=det, new dataset images; docs/assets/benchmark.json is legacy round-1 data)
.venv\Scripts\python.exe server\scripts\benchmark.py --num 10
```

All of the above were run in this environment: **132 tests → 129 passed, 3 skipped**
(the 3 skips are the real-SAPI voice tests in the Low-Integrity Agent sandbox —
see [§11.3](#113-measured-status-honest)); the original 58 cases, the 23 voice
cases, the 40 account cases and the adapted/new inference cases pass.
`check_api.py` prints `ALL CHECKS PASSED` (against a temp instance on 8790; new
ONNX route + legacy alias 10,625,741 bytes each), `check_auth.py` prints
`AUTH CHECKS PASSED`, `deploy_eval.py` regenerates the demos. As of the last real
run (`docs/assets/WEATHER_STATUS.md`, 2026-12-14 16:59) both upstream keys are
rejected by the providers (QWeather 403 `Invalid Host`, AMap infocode `10009`) →
`check_integrations.py` exits 1 and the API returns graceful `ok:false` payloads.

## 7. Optional `engine=csp2` (custom CSP2 + GloAttn detector)

`csp2_gloattn_best.pt` contains custom modules (`CSP2`, `C2fCBAM`, `GloAttn`)
that only exist after applying
`apple_maturity_detection_v1\code\patch\ultralytics_improvements.patch`.

* The patch was applied to a **vendored copy** at `server/vendor/csp2`
  (`setup_csp2_vendor.ps1`), never to the main `.venv`, so the default engine
  cannot be destabilised.
* Against ultralytics **8.4.237** all hunks apply with small line offsets except
  `ultralytics/data/build.py` (training-only distributed sampler refactored
  upstream). It is excluded with `git apply --exclude=...`; inference does not
  use that file. 8/9 files patched, checkpoint loads, `names` match.
* Start with `-EnableCsp2`; `/api/health` then lists `csp2` and
  `POST /api/detect` accepts `engine=csp2`.
* Round-7 note: `csp2` is an **old-domain custom detector** and stays opt-in;
  the default detector is the new YOLO11n model. In the current engine contract
  `engine=csp2` runs detector-only (label fusion applies to `engine=two-stage`
  only), and `engine=two-stage` falls back to the default detector unless
  `APPLE_ENABLE_TWO_STAGE=1` + the old ResNet18 classifier are enabled.
* Verified in round 2 (old defaults): `engine=csp2` → HTTP 200, 19 detections,
  256 ms, and baseline results were bit-identical with the patched build loaded
  (conf 0.9047 on the benchmark image). Not re-verified against the new YOLO11n
  defaults in round 7.

## 8. Layout

```
server/
├── app.py                     FastAPI app (health / detect / weather / geo / poi / integrations / tts / asr / auth / avatar / onnx), CORS=*
├── requirements.txt           pinned, verified versions (weather/geo proxy + accounts add no dependency - stdlib only)
├── .env.example               QWEATHER_* / AMAP_* / HTTP_TIMEOUT / WECHAT_APPID / WECHAT_SECRET / AUTH_SECRET / AUTH_MODE
├── .gitignore                 ignores server/data/ (user DBs, avatars, .auth_secret) and server/.tmp/
├── start.ps1                  launcher (-Port, -EnableCsp2)
├── README.md                  this file
├── auth/                      accounts + per-user SQLite + sync (contract docs/ACCOUNT_SYNC.md §1)
│   ├── config.py              AUTH_MODE / WECHAT_* / AUTH_SECRET / APPLE_DATA_DIR (env + server/.env, lazy)
│   ├── tokens.py              HMAC-SHA256 bearer tokens (uid, mode, iat, exp; 30 days)
│   ├── wechat.py              jscode2session client (secret redaction, structured failures)
│   ├── store.py               app.db users table + per-user users/<uid>.db + avatars
│   └── service.py             login / me / profile / data snapshot / avatar / status / AuthError(401)
├── integrations/              upstream proxies + Windows SAPI voice (no import-time I/O)
│   ├── env.py                 server/.env loading (process env wins), Settings
│   ├── http.py                urllib + gzip + timeout -> structured HttpResult
│   ├── cache.py               thread-safe in-memory TTL cache
│   ├── status.py              configured/last_error/last_ok_at per integration
│   ├── qweather.py            和风 v7 + GeoAPI client, icon/alert/frost mappers
│   ├── amap.py                高德 place/around + regeo client, tag mapping
│   ├── service.py             aggregation, caching (10 min / 1 h / 30 min), degradation
│   └── voice.py               Windows SAPI TTS/ASR (probe, subprocess, WAV cache, graceful fallback)
├── inference/
│   ├── config.py              paths, env overrides, constants (NAMES, context…)
│   ├── detector.py            YOLO detector wrapper (YOLO11n default / YOLOv8n legacy) + ripe→mature mapping
│   ├── classifier.py          ResNet18 stage-2 + crop_square (optional, APPLE_ENABLE_TWO_STAGE=1)
│   ├── fusion.py              label fusion policy (optional two-stage)
│   ├── pipeline.py            orchestration + JSON payload builder
│   ├── letterbox.py           numpy letterbox (ONNX verification)
│   └── schema.py              pydantic contract models
├── scripts/
│   ├── export_onnx.py         ONNX export (new YOLO11n default; --weights for legacy) + onnxruntime parity
│   ├── deploy_eval.py         round-7 eval: new vs old model, latency, GT comparison, apple_ripeness_demo_*.jpg
│   ├── check_api.py           live HTTP verification + apple_ripeness_demo_*.jpg / samples (temp dirs ok)
│   ├── check_integrations.py  real QWeather/AMap connectivity check (no keys printed)
│   ├── check_voice.py         live /api/tts + /api/asr verification (WAV header, cache, ASR round-trip)
│   ├── check_auth.py          live /api/auth/* verification (login, roundtrip, isolation, 401, avatar)
│   ├── tts.ps1                System.Speech zh-CN synthesis -> RIFF/WAVE (Huihui preferred)
│   ├── asr.ps1                System.Speech zh-CN recognition (hints Choices grammar, dictation fallback)
│   ├── voice_probe.ps1        enumerate SAPI voices/recognizers (startup capability probe)
│   ├── benchmark.py           CPU latency benchmark (deployed pipeline; default out server/.tmp)
│   ├── setup_env.ps1          reproducible venv setup
│   └── setup_csp2_vendor.ps1  patched vendored ultralytics for engine=csp2
├── tests/
│   ├── test_api.py            13 inference/API pytest cases (det default, legacy two-stage fallback)
│   ├── test_weather.py        weather contract + degradation + cache + mappers
│   ├── test_geo.py            GeoAPI city search / reverse + AMap fallback
│   ├── test_poi.py            place/around contract + tags + distance sort
│   ├── test_voice.py          23 voice cases (20 hermetic + 3 real-SAPI, auto-skip)
│   ├── test_auth.py           40 account cases (temp data dir, faked WeChat upstream, no network)
│   ├── test_model_deploy.py   9 model-deploy cases (YOLO11n mapping, engine fallback, ONNX load/parity)
│   ├── fake_upstream.py       deterministic upstream HTTP fakes (no network)
│   ├── conftest.py            shared client + fake env/upstream fixtures
│   └── run_tests.ps1          one-click test runner (132 cases total)
├── models/
│   ├── apple_ripeness_best.pt  NEW YOLO11n detector checkpoint (5,495,891 B; gitignored, deployed locally)
│   ├── apple_ripeness.onnx     ONNX of the new model (10,625,741 B) — served by /models/apple_ripeness.onnx
│   ├── yolov8n_apple.onnx      legacy YOLOv8n ONNX (rollback artifact; legacy URL now aliases the new file)
│   ├── crop_cls_resnet18.onnx  exported optional classifier (42.6 MB)
│   ├── export_report.json      new-model export + parity evidence (SHA256)
│   └── export_report_yolov8n_legacy.json  archived old-model export evidence
└── vendor/csp2/ultralytics/   patched ultralytics copy for engine=csp2
```

## 9. Known limitations (honest list)

* **Domain shift of the new YOLO11n model (round 7, most important)**: it was
  trained on `apple_dataset` (369×277 close-up images, 1–3 apples per image).
  On the old 1920×1080 orchard photos it under-detects badly — a 30-image sample
  of the old val set had only 13 images with ≥1 detection; on 3 sampled old-val
  images it found 0 / 4 / 0 apples vs 34 / 20 / 39 for the old YOLOv8n (GT
  26 / 26 / 23). On new-dataset close-ups it matched GT exactly on the 3 sampled
  images (3/3, 5/5, 4/4) while the old model missed 4/4 on one noisy image.
  Use the new model for close-up photos; see
  [`MODEL_DEPLOY.md`](../docs/assets/MODEL_DEPLOY.md) §9 and §11 for rollback.
* **Optional two-stage is still the old-domain pipeline** (old YOLOv8n + old
  ResNet18): enabling it is a rollback/compatibility path, not an improvement
  for the new dataset. Default is single-stage `det`.
* **CPU only.** No CUDA in this environment; GPU would need
  `--index-url` install of a CUDA wheel and `APPLE_DEVICE=cuda`.
* **Latency grows with apple count only in the optional two-stage mode**
  (classifier runs per crop): the legacy run reached 923 ms for a 12 MP image
  with 83 apples; the new single-stage model is 24–47 ms on new-val images.
* **Requests are serialized** by a process-level lock (one shared model pair);
  run multiple uvicorn workers if concurrent uploads are expected.
* **Class confusion / rare classes**: `overripe` is rare in the old validation
  set (116 / 6040 boxes = 1.9 %) and rare in new-val samples; the new model's
  sampled predictions were mostly `mature`/`unripe`. No formal mAP/val metrics
  were computed in the backend — this deliverable verifies the serving path and
  spot-checks; the training run owns accuracy metrics.
* **No rate limiting / HTTPS** — it is a localhost helper service for the
  mini program (bind 0.0.0.0 so a phone on the LAN can reach it).
* **csp2 accuracy vs baseline was not benchmarked**; only loading, contract
  compliance and latency were verified.
* **Voice (TTS/ASR) needs a normal Windows user context**: a Low-Integrity
  sandbox (like the Agent tool sandbox) can enumerate the zh-CN voice/recognizer
  but not use them, so the backend reports `voice.tts/asr: unavailable` and the
  endpoints answer `ok:false`. See [§11.3](#113-measured-status-honest).
  Speech recognition accuracy depends on accent, microphone quality and
  background noise; the `hints` grammar is what makes the fixed question set
  reliable.
* **Accounts**: dev mode is demo-grade authentication (a `clientId` is the
  identity); logout is stateless (no server-side revocation list); there is no
  rate limiting or admin user list; `server/data/` holds personal data and must
  be backed up / excluded from git (see [§12.7](#127-known-limitations)).
  Real WeChat login needs `WECHAT_APPID` + `WECHAT_SECRET` in `server/.env`
  (only unit-verified with a faked upstream here — no real AppSecret in this
  environment).

## 10. Weather / Geo / POI upstream integrations (和风天气 + 高德地图)

```
mini program ──► this backend (/api/weather, /api/weather/geo, /api/poi) ──► 和风天气 / 高德地图
                 keys read from server/.env (backend only, never in the mini program)
```

Implementations live in [`integrations/`](integrations) and use **only the Python
standard library** (`urllib`, `gzip`, `json`) — no new dependency, no import-time
network/file side effects. Every upstream problem is converted into a structured result:

* **gzip** bodies are decoded (including gzipped error responses);
* timeouts (`HTTP_TIMEOUT`, default 8 s), HTTP 4xx/5xx, connection errors,
  truncated bodies and **non-JSON** responses are captured as `reason` strings;
* a failing weather/geo/POI route always answers **HTTP 200** with
  `{"ok": false, "source": "unavailable", "reason": "...", "upstream": {...}}`
  — never 500, so the mini program falls back to its fixtures.

### 10.1 Configuration

Copy [`server/.env.example`](.env.example) to `server/.env` (git-ignored) and fill in:

| variable | default | meaning |
|---|---|---|
| `QWEATHER_KEY` | — | 和风天气 API KEY (missing ⇒ `/api/weather*` returns `ok:false`) |
| `QWEATHER_HOST` | `devapi.qweather.com` | weather API host; **new consoles use the per-project API Host** `<id>.re.qweatherapi.com` |
| `QWEATHER_GEO_HOST` | `geoapi.qweather.com` | GeoAPI host; follows a new-format `QWEATHER_HOST` automatically (then `/geo/v2/city/lookup` is used) |
| `AMAP_KEY` | — | 高德 **Web服务** Key (missing ⇒ `/api/poi` returns `ok:false`) |
| `AMAP_HOST` | `restapi.amap.com` | AMap REST host (overridable for diagnostics/proxies) |
| `HTTP_TIMEOUT` | `8` | upstream timeout in seconds, clamped to 1–60 |
| `APPLE_ENV_FILE` | `server/.env` | process-only override of the env file path (used by tests) |

Process environment variables win over `server/.env` (the file is read once,
lazily, and never overwrites the environment). A missing key only disables **that**
integration; detection/health keep working and `/api/integrations` reports
`configured:false`.

### 10.2 Cache (in-memory, process-local)

| endpoint | TTL | cache key |
|---|---|---|
| `/api/weather` | 10 min | coordinate (~100 m) + `days` + `city` |
| `/api/weather/geo` | 1 h | query string / coordinate |
| `/api/poi` | 30 min | coordinate + `radius` + `limit` + `keywords` |

Only **successful** payloads are cached; failures are never cached, so replacing
an invalid key takes effect on the next request without a cache flush.

### 10.3 Degradation contract (what the frontend can rely on)

| situation | response |
|---|---|
| key not configured | `{"ok":false,"source":"unavailable","reason":"... not configured ..."}` |
| upstream 403 / 404 / timeout / non-JSON | `{"ok":false,...,"reason":"QWeather HTTP 403: ...","upstream":{...}}` |
| AMap `status:"0"` | `{"ok":false,...,"reason":"Amap 10009: USERKEY_PLAT_NOMATCH - ...","upstream":{"poi":10009}}` |
| weather `now`+`daily` OK, optional endpoints fail | `{"ok":true,...,"degraded":["hourly","alerts"]}` with empty/fallback fields |
| POI success | `{"ok":true,"source":"amap","pois":[...],"center":{...}}` sorted by distance; `quote` always `null` |

### 10.4 Key repair guide (console action only — no code change)

Live evidence for the current keys is in
[`docs/assets/WEATHER_STATUS.md`](../docs/assets/WEATHER_STATUS.md)
(2026-12-14: QWeather returns HTTP 403 `Invalid Host`, AMap returns
`status=0 / infocode=10009 USERKEY_PLAT_NOMATCH`).

**和风天气**
1. <https://console.qweather.com/> → project → copy the **API Host**
   (`<id>.re.qweatherapi.com`);
2. set `QWEATHER_HOST` to that API Host — for a `<id>.re.qweatherapi.com` host
   the GeoAPI host follows automatically (`QWEATHER_GEO_HOST` can still be set
   explicitly for legacy `geoapi.qweather.com` keys);
3. check the key is enabled, the project has the free/developer subscription, and
   the machine's egress IP is in the IP whitelist (if one is configured);
4. if the console only issues **JWT** credentials, create an **API KEY** — JWT
   signing is not implemented here (API KEY only);
5. restart the backend (the Lead restarts port 8787) and verify:
   `.venv\Scripts\python.exe server\scripts\check_integrations.py --weather`.

**高德地图**
1. <https://console.amap.com/> → 应用管理 → 我的应用 → 添加 Key;
2. the service platform must be **Web服务** (not Web端 JS API / iOS / Android);
3. put the new key in `AMAP_KEY`, restart, then verify:
   `.venv\Scripts\python.exe server\scripts\check_integrations.py --poi`
   (`status="1"` means OK).

### 10.5 Security

* keys exist only in `server/.env` and the process environment; they are never
  returned by `/api/*`, never printed to logs and never written to the mini program;
* logs print only `configured=true/false` + host (see the startup log line);
* some upstream bodies echo the key (AMap does) → the client redacts the configured
  key to `***` in every `reason` / `last_error` before it leaves the module
  (covered by `test_poi_error_never_echoes_key`);
* the mini program acceptance grep (`QWEATHER_KEY|AMAP_KEY|<key values>`) stays
  empty because nothing from this package is bundled into it.

### 10.6 Verification

```powershell
# contract tests: 47 weather/geo/POI cases with a faked upstream transport
server\tests\run_tests.cmd

# real upstream calls (no mocks, cache bypassed; exit 0 = all integrations OK)
.venv\Scripts\python.exe server\scripts\check_integrations.py
.venv\Scripts\python.exe server\scripts\check_integrations.py --weather
.venv\Scripts\python.exe server\scripts\check_integrations.py --poi
```

## 11. Voice: Chinese TTS / ASR (Windows SAPI, key-free)

```
mini program ──GET /api/tts?text=…──────────► tts.ps1  (System.Speech.Synthesis, Microsoft Huihui zh-CN)
             ◄── audio/wav (RIFF) ────────────  cached in server/.tmp/tts/<sha1>.wav
             ──POST /api/asr (audio, hints)───► asr.ps1  (System.Speech.Recognition, zh-CN recognizer)
             ◄── {ok,text,confidence,engine} ──
```

Voice is an **enhancement**: the mini program must degrade silently to text when
the endpoints answer `ok:false`. Nothing here needs an API key or the network.

### 11.1 Endpoints

**`GET /api/tts?text=<中文>&rate=0`** — contract `docs/ELDERLY_VOICE.md` §1.2

| case | response |
|---|---|
| success | `200`, `Content-Type: audio/wav`, real RIFF/WAVE body, `X-TTS-Cache: hit\|miss`, `X-TTS-Voice: Microsoft Huihui Desktop` |
| empty / >200 chars text, no zh-CN voice, synthesis failure | **HTTP 200** JSON `{"ok":false,"reason":"…"}` — never 4xx/5xx |

`rate` is clamped to −3…3. Identical `text` + `rate` is served from
`server/.tmp/tts/<sha1(rate\\0text)>.wav`; a corrupt cached file is regenerated.

```powershell
curl.exe -s -D - -o tts.wav "http://127.0.0.1:8787/api/tts?text=%E8%BF%99%E5%91%A8%E8%83%BD%E4%B8%8D%E8%83%BD%E6%91%98"
# HTTP/1.1 200 OK  content-type: audio/wav  x-tts-cache: miss
# second call -> x-tts-cache: hit (same bytes)
```

**`POST /api/asr`** (`multipart/form-data`)

| field | type | notes |
|---|---|---|
| `audio` | file | WAV (PCM; 16 kHz mono best), ≤2 MB |
| `hints` | string | optional JSON array, e.g. `["这周能不能摘","附近收购点"]` → restricted `Choices` grammar |

| case | response |
|---|---|
| success | HTTP 200 `{"ok":true,"text":"这周能不能摘","confidence":0.87,"engine":"sapi-zh-CN"}` (exactly these 4 keys) |
| empty / >2 MB / non-WAV / no zh-CN recognizer | **HTTP 200** `{"ok":false,"reason":"…"}` — never 4xx/5xx |

Hints are cleaned (≤20 phrases, ≤60 chars each, JSON array or a single phrase);
free dictation is the fallback when the restricted grammar yields nothing.

**Status** — `GET /api/health` and `GET /api/integrations` both expose:

```json
"voice": {"tts":"ok|unavailable","asr":"ok|unavailable","languages":["zh-CN"],
          "last_error":null,"tts_voice":"Microsoft Huihui Desktop","asr_recognizer":"MS-2052-80-DESK"}
```

`unavailable` always carries an explanatory `last_error` (e.g. no zh-CN voice
pack, non-Windows host, or a restricted sandbox that blocks SAPI). Availability
is probed **once per process** at startup — enumeration **plus** a 0.3 s real
synthesis smoke test and a recognizer-construction smoke test, because voice
enumeration can succeed while the engine is unusable. Probe cost ≈1–2 s is
included in the startup log line `voice: tts=… asr=…`.

### 11.2 Environment dependency (Windows only)

* Windows + Windows PowerShell **5.1** (`System.Speech` is .NET Framework-only;
  `powershell.exe` is invoked with `-NoProfile -ExecutionPolicy Bypass -File`);
* a zh-CN TTS voice — this machine: `Microsoft Huihui Desktop` (zh-CN);
* a zh-CN recognizer — this machine: `Microsoft Speech Recognizer 8.0 for
  Windows (Chinese Simplified - PRC)` / `MS-2052-80-DESK` (zh-CN).
  If the voice pack is missing, install *Settings → Time & Language → Language &
  region → Chinese (Simplified) → Speech*.
* On non-Windows hosts the module reports `unavailable` and both endpoints return
  `ok:false`; the rest of the backend is unaffected.

Optional env overrides (process environment; all have safe defaults):

| variable | default | meaning |
|---|---|---|
| `APPLE_VOICE_ENABLED` | `1` | `0` disables voice (endpoints answer `ok:false`) |
| `APPLE_POWERSHELL` | `powershell.exe` | PowerShell 5.1 executable |
| `APPLE_TTS_CACHE_DIR` | `server/.tmp/tts` | TTS WAV cache |
| `APPLE_VOICE_TMP_DIR` | `server/.tmp/voice` | temp text/WAV/status files |
| `APPLE_TTS_TIMEOUT` / `APPLE_ASR_TIMEOUT` | `20` / `25` s | subprocess timeouts (contract: ≤20 s) |

### 11.3 Measured status (honest)

Code and contract were verified in the Agent sandbox; real speech was verified in
a **normal-user context** (Lead, 2026-12-14 17:51):

* normal context: Huihui zh-CN synthesizes a real WAV (551,074 bytes / ≈13 s),
  zh-CN recognizer is listed and produced recognition output on synthesized
  speech (accuracy is moderate, hints grammar improves it);
* **Agent sandbox processes run at Low Mandatory Level** (`whoami /groups` →
  `S-1-16-4096`): SAPI enumeration works, but `SelectVoice`/`Speak` fail with
  *"no voice available with the current security setting"*, COM `SAPI.SpVoice`
  returns `0x80045040` and WinRT speech fails too. `/api/tts` therefore returns
  `ok:false` **in that context only**; the backend detects it automatically.
* The real-SAPI pytest cases are skipped with this exact reason in the sandbox
  and run for real when the suite is executed from a normal context.

Full evidence: [`docs/assets/VOICE_STATUS.md`](../docs/assets/VOICE_STATUS.md).

### 11.4 Verification

```powershell
# hermetic contract tests + real SAPI (auto-skip when unavailable)
server\tests\run_tests.cmd

# live end-to-end against a running backend: WAV headers, cache hit/miss,
# Text-to-speech -> ASR round-trip, writes server/.tmp/voice_report.json
.venv\Scripts\python.exe server\scripts\check_voice.py --base-url http://127.0.0.1:8787
```

`check_voice.py` prints and records the real numbers (no placeholders): HTTP
status, `Content-Type`, bytes, RIFF head, `X-TTS-Cache` miss→hit, TTS voice,
recognized text/confidence and client-measured latency.

## 12. Accounts: WeChat / dev login + per-user SQLite + data sync

Contract: [`docs/ACCOUNT_SYNC.md`](../docs/ACCOUNT_SYNC.md) §1. Implementation:
`server/auth/` (`config.py`, `tokens.py`, `wechat.py`, `store.py`, `service.py`)
+ routes in `app.py`. Pure stdlib (`sqlite3`, `hmac`, `urllib` via the existing
integration HTTP helper) + Pillow for avatar validation — **no new dependency
and no API key for dev mode**.

```
mini program ──POST /api/auth/login──► app.db (users: openid, nickname, avatar, region_key, mode, …)
             ◄── token (HMAC-SHA256, 30 d)
             ──Bearer──► /api/auth/me | profile | data | avatar | logout
                             │
                             └──► server/data/users/<uid>.db
                                  profile | plots | records | activities | settings
```

### 12.1 Login modes

| `AUTH_MODE` | `WECHAT_APPID` + `WECHAT_SECRET` | behaviour |
|---|---|---|
| `auto` (default) | both set | **WeChat**: `code` → `jscode2session` → openid (`mode:"wechat"`); upstream failure ⇒ `{ok:false,reason}` — **never** falls back to dev |
| `auto` | missing | **dev**: `clientId` → openid `dev:<clientId>` (`mode:"dev"`) |
| `dev` | any | force dev (the WeChat upstream is not called) |
| `wechat` | both set | force WeChat |
| `wechat` | missing | login fails closed: `{ok:false,reason:"wechat login is not configured …"}`; dev is **not** accepted |

* `clientId`: 8–64 chars, `[A-Za-z0-9_.-]`; `code`: non-empty string (≤256).
* First login auto-registers (`isNew:true`), default nickname `果农`
  (a valid `nickname` in the login body is used for the new user; >12 chars /
  empty / non-string ⇒ `果农`). Re-login sets `isNew:false` and **only** updates
  `last_login_at` — existing nickname / avatar / regionKey are never overwritten.
* `POST /api/auth/login` body: `{code?, clientId?, nickname?}` → success
  `{ok:true, token, mode, isNew, user:{id,nickname,avatar,regionKey,mode,createdAt,lastLoginAt}}`.
  `openid` is never returned.

### 12.2 Tokens

* `Authorization: Bearer <token>`; payload `{uid, mode, iat, exp}` (30 days),
  signature `HMAC-SHA256(secret, base64url(payload))`, base64url-encoded
  `payload.signature`.
* Secret: `AUTH_SECRET` if set, otherwise generated (`secrets.token_urlsafe(48)`)
  and persisted to `server/data/.auth_secret` (0600, git-ignored) on first use —
  tokens survive restarts. If the data dir is read-only a per-process secret is
  used (tokens then expire on restart; logged as a warning).
* Missing / malformed / bad signature / expired / user-deleted ⇒ **HTTP 401**
  `{"ok":false,"reason":"…"}` (the only non-200 auth response; tested).
* Logout is stateless: `POST /api/auth/logout` (valid token ⇒ `{ok:true}`); the
  client drops the token. There is no server-side revocation list.

### 12.3 Endpoints

| method / path | auth | success | notes |
|---|---|---|---|
| `POST /api/auth/login` | — | `{ok,token,mode,isNew,user}` | see §12.1 |
| `GET /api/auth/me` | Bearer | `{ok,user,data:{plots[],records[],activities[],settings{},voiceConfig{},updatedAt}}` | new user: empty arrays / `{}` / `""` |
| `PUT /api/auth/profile` | Bearer | `{ok,user}` | `nickname` trim ≤12 (empty ⇒ `果农`), `avatar` URL ≤512, `regionKey` ≤64; field absent ⇒ unchanged |
| `PUT /api/auth/data` | Bearer | `{ok,updatedAt,counts:{plots,records,activities}}` | full snapshot replace; each element must be an object with non-empty string `id` (≤128, unique per array); `plots≤200`, `records≤2000`, `activities≤5000`; snapshot JSON ≤4 MB; `settings`/`voiceConfig` must be objects |
| `POST /api/auth/avatar` | Bearer | `{ok,avatar:"/api/avatar/<uid>?v=<ms>"}` | multipart `image`; JPEG/PNG/WEBP, ≤500 KB, decoded to verify; stored `server/data/avatars/<uid>.<ext>`; `user.avatar` updated; re-upload replaces other formats |
| `GET /api/avatar/{uid}` | — | image bytes | public; `Cache-Control: public, max-age=604800, immutable`; 404 JSON if none |
| `POST /api/auth/logout` | Bearer | `{ok:true}` | stateless |

* **Failures are HTTP 200 `{"ok":false,"reason":"…"}`** (invalid JSON, non-object
  body, oversized body, validation, storage errors) — never 500/422; only auth
  failures are 401. The JSON body is parsed manually (64 KB limit for
  login/profile, 5 MB raw limit for the snapshot) so malformed bodies cannot
  become framework 422s.
* `/api/health` and `/api/integrations` include
  `auth: {mode:"dev"|"wechat", configured:bool, users:int}` — no openid, AppID,
  secret or user list.

### 12.4 Storage layout & privacy

```
server/data/                 (git-ignored via server/.gitignore; never commit)
├── app.db                   users(id, openid UNIQUE, nickname, avatar, region_key, mode,
│                                   created_at, updated_at, last_login_at)
├── users/<uid>.db           profile(key,value) / plots(id,payload,updated_at) /
│                            records(id,payload,created_at_ts,updated_at) /
│                            activities(id,payload,updated_at) / settings(payload)
├── avatars/<uid>.<ext>      uploaded avatar (public by uid URL)
└── .auth_secret             generated HMAC secret (only when AUTH_SECRET is empty)
```

* One SQLite connection per operation (timeout 10 s), WAL is not required; the
  snapshot replace is one transaction, so a failed `PUT /api/auth/data` leaves
  the previous snapshot untouched (tested).
* `records.created_at_ts` is derived from `createdAtTs`/`createdAt`/`ts` (ms → s).
* Row order is insertion order, so `me` returns the arrays in the same order
  that `PUT /api/auth/data` received them.
* **Isolation**: every read/write is keyed by the token's `uid`; there is no
  endpoint that accepts a foreign uid. A second user sees empty data and cannot
  read or change the first user's plot/record/activity/settings (tested).
* **Privacy**: openid exists only in `app.db`; the API never returns it; the
  WeChat AppSecret / `AUTH_SECRET` are never returned or logged (only
  `login_mode` / `wechat_configured` / `data_dir` are logged at startup; upstream
  bodies are redacted against the secret). Avatars are public by uid URL (no
  personal data besides the image), as required for `<image src>`.
* **Backup**: copy the whole `server/data/` directory while the service is
  stopped (or use `sqlite3 app.db ".backup ..."` + the same for every
  `users/*.db`). Restoring = put the directory back; tokens stay valid because
  `.auth_secret` is included.
* **Delete a user**: remove the `users` row, `users/<uid>.db` and
  `avatars/<uid>.*` (their token then gets 401). `server/data/` is runtime data,
  not code — do not commit it.

### 12.5 Configuration

Copy [`server/.env.example`](.env.example) to `server/.env` (git-ignored):

| variable | default | meaning |
|---|---|---|
| `WECHAT_APPID` | — | mini-program AppID; with the secret enables real WeChat login |
| `WECHAT_SECRET` | — | mini-program AppSecret (backend only; never shipped) |
| `AUTH_SECRET` | auto-generated | HMAC key for tokens; empty ⇒ `server/data/.auth_secret` |
| `AUTH_MODE` | `auto` | `auto` / `dev` / `wechat` (see §12.1) |
| `APPLE_DATA_DIR` | `server/data` | runtime data root (tests/self-check point this at a temp dir) |
| `WECHAT_API_BASE` | `https://api.weixin.qq.com` | override for a WeChat proxy / fake upstream |
| `HTTP_TIMEOUT` | `8` | `jscode2session` timeout (s, 1–30) |

Process env wins over `.env`; `APPLE_ENV_FILE` can point at another env file
(used by tests to avoid the real `server/.env`). Enabling real WeChat login is
purely configuration — put the AppID/secret in `server/.env`, restart, and
`/api/health` reports `auth.mode:"wechat", configured:true`. The mini program
never sees these values.

### 12.6 Verification

```powershell
# 132 cases: 40 account tests use a temp APPLE_DATA_DIR + a faked WeChat upstream
# (the other 92: 13 inference/API, 47 weather/geo/POI, 23 voice, 9 model-deploy)
server\tests\run_tests.cmd

# live HTTP check against a running backend (creates 2 throw-away users):
# dev login -> empty me -> profile -> snapshot roundtrip -> isolation -> 401
# -> avatar upload/read -> logout -> auth status
.venv\Scripts\python.exe server\scripts\check_auth.py --base-url http://127.0.0.1:8787
```

Evidence: [`docs/assets/ACCOUNT_STATUS.md`](../docs/assets/ACCOUNT_STATUS.md).
For a sandboxed self-check that never touches `server/data`, start a separate
instance on another port with a temp data root, e.g.
`APPLE_DATA_DIR=.tmp/auth-demo APPLE_ENV_FILE=.tmp/missing.env AUTH_MODE=dev uvicorn app:app --port 8790`
then run `check_auth.py --base-url http://127.0.0.1:8790`.

### 12.7 Known limitations

* **dev mode is not real authentication** — anyone who knows a `clientId` gets
  that dev account; use WeChat mode for real users. `AUTH_MODE=wechat` fails
  closed when credentials are missing.
* **No server-side token revocation** (logout is stateless, tokens live 30 days);
  deleting the user row is the way to force-invalidate.
* **No rate limiting / CAPTCHA / admin user list**; intended for a LAN helper
  service. A user can only see their own data, and avatars are public by uid.
* **Snapshot rules**: only `plots/records/activities/settings/voiceConfig` are
  stored; extra top-level keys are ignored; each array element must carry a
  unique string `id`; the limit is checked on the serialized snapshot (UTF-8
  bytes of the compact JSON), not on the HTTP envelope.
* **No data schema migration/versioning** yet; the per-user DB is a simple
  key/payload store (`PRAGMA user_version = 1`), which keeps arbitrary
  frontend-defined fields intact.
* WeChat `jscode2session` is only unit/live-verified with a faked upstream here
  (no real AppID/secret in this environment); with real credentials it uses the
  standard `GET /sns/jscode2session?appid&secret&js_code&grant_type=authorization_code`
  contract and never downgrades a failure.

### 12.8 Username / password accounts & credential binding (round 6)

Contract: [`docs/ACCOUNT_SYNC.md`](../ACCOUNT_SYNC.md) §8.1. New endpoints:
`POST /api/auth/register`, `POST /api/auth/credentials`; `POST /api/auth/login`
now also accepts `{username, password}`. Existing `{code}` / `{clientId}` login
is unchanged, and `username/password` takes priority when present in the body.

**Schema migration** — `users` gains `username`, `password_hash`,
`password_salt`. Older databases (round 5) are upgraded **in place** on the
first auth request with `ALTER TABLE ... ADD COLUMN` plus a case-insensitive
unique index `ux_users_username`; existing rows get `NULL` credentials and keep
working (their `user.username` is `""`). Verified on a copy of the real 14-user
`server/data/app.db`: 14 users preserved, columns + index added, idempotent.

**Register** — `POST /api/auth/register {username, password, nickname?}`:

| rule | value |
|---|---|
| username | 3–20 chars `[A-Za-z0-9_]`, trimmed, **unique case-insensitively** (stored/displayed as typed) |
| password | 6–32 chars (not trimmed; spaces allowed; never logged / never returned) |
| nickname | optional, ≤12 chars; empty/too long/non-string ⇒ `果农` |
| account | `mode="password"`, synthetic internal openid `password:<random>` (never returned), empty personal DB created |
| success | `{ok:true, token, mode:"password", isNew:true, user}` (token payload `mode:"password"`, 30 days) |
| failures | HTTP 200 `{ok:false, reason}` — e.g. `用户名已被注册`, `用户名需为 3~20 位字母、数字或下划线`, `密码需为 6~32 位字符` |

**Password login** — `POST /api/auth/login {username, password}`:

* success → `{ok:true, token, mode:"password", isNew:false, user}`; same uid and
  personal database as before; profile untouched; only `last_login_at` changes;
* wrong password / unknown user / missing or malformed fields / dev-only
  account → **the same** `{"ok":false,"reason":"用户名或密码错误"}` (no account
  enumeration, never auto-registers; unknown-user attempts still spend one
  PBKDF2 derivation to keep timing comparable);
* a body containing `username` or `password` never falls back to `code` /
  `clientId` — even with a wrong password.

**Credential binding** — `POST /api/auth/credentials` (Bearer)
`{username, password}`:

* binds or changes username + password **on the current account**: uid, openid,
  personal DB, plots/records/settings and the existing token all stay valid;
* username conflict with another account (case-insensitive) ⇒
  `{ok:false, reason:"用户名已被占用，请换一个"}`; same validation messages as
  register; missing/invalid token ⇒ 401;
* success → `{ok:true, user}`; the account's `user.mode` is upgraded to
  `"password"` and `user.username` is set. The original WeChat/dev login still
  resolves to the same account (top-level `mode` reports how *this* session
  authenticated: `wechat`/`dev`; `user.mode` reports the account identity).
* changing password keeps the same username; changing username is allowed when
  free (old username stops working immediately, same uid/data).

**Password storage** — `PBKDF2-HMAC-SHA256`, **200,000 iterations**, 16-byte
random salt per account, 32-byte derived key, verified with
`hmac.compare_digest`. `password_hash` stores `pbkdf2_sha256$<iterations>$<hex>`
(iterations < 120,000 are rejected on verify), `password_salt` stores the salt
hex. Same password for two accounts yields different hashes/salts. Neither the
plaintext nor the hash/salt ever appears in any API response, `user` object,
`/api/health`, `/api/integrations`, logs or error reasons (tested; only
`register uid=…`, `login mode=…`, `credentials bound uid=…` are logged).

**`user` object / profile** — `user.username` is now part of login/register/me/
profile responses (`""` when unset). `PUT /api/auth/profile` still changes only
nickname/avatar/regionKey; a `username` field there is ignored (only
`/api/auth/credentials` can change credentials). `/api/health` and
`/api/integrations` `auth:{mode,configured,users}` are unchanged; 401 behaviour
is unchanged (only missing/invalid/expired bearer tokens).

**Security guidance for production (not all enforceable in this local service)**

1. **HTTPS is mandatory** in production: passwords and bearer tokens travel in
   clear text over plain HTTP; terminate TLS at a reverse proxy (nginx/Caddy) or
   only expose the service on localhost + a tunnel.
2. **Rate-limit / lock out** password login and register (e.g. nginx
   `limit_req`, fail2ban, or a small in-app counter) — this backend has no
   built-in throttling, so online guessing is only slowed by PBKDF2 (≈70–180 ms
   per attempt).
3. Encourage **strong, unique passwords** (≥8 chars, not the username, not
   `123456`); the server enforces only length 6–32. No password-reset/email flow
   exists — a forgotten password needs an admin or a new account.
4. The password login error is deliberately uniform; registration still reveals
   whether a username is taken (by design of `{ok:false,reason:"用户名已被注册"}`).
5. Tokens are stateless for 30 days with no revocation list; binding a new
   password does not invalidate previously issued tokens. Delete the user row
   (and their DB/avatar) to force-invalidate.
6. Do not put `WECHAT_SECRET`, `AUTH_SECRET` or `server/data/` into the mini
   program package or version control (see §12.4).
7. On shared hosts restrict the data directory permissions; `server/data/` is
   personal data (openid, nickname, plots, records, avatars).

**Verification** — `server\tests\run_tests.cmd` → **132 tests: 129 passed,
3 skipped** (all 40 account cases pass; the 3 skips are the real-SAPI voice
tests; 9 new model-deploy cases in `test_model_deploy.py`). Live: `check_auth.py`
covers register, duplicate username, wrong password, password login, binding on
the dev user, dev login after binding and conflict rejection. Evidence:
[`docs/assets/ACCOUNT_STATUS.md`](../docs/assets/ACCOUNT_STATUS.md) §8.


