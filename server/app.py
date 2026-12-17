"""FastAPI service exposing the apple-maturity detection pipeline.

Run from the ``server`` directory::

    uvicorn app:app --host 0.0.0.0 --port 8787

Endpoints
---------
GET  /api/health                  service + model + integration status
POST /api/detect                  multipart image -> strict JSON contract
GET  /api/weather                 QWeather now/daily/hourly/warnings (proxy)
GET  /api/weather/geo             QWeather GeoAPI city search / reverse geocode
GET  /api/poi                     AMap nearby apple buyers / wholesale markets
GET  /api/integrations            upstream key configuration + last error + voice/auth status
GET  /api/tts                     text -> cached Chinese WAV (Windows SAPI Huihui)
POST /api/asr                     WAV clip -> Chinese text (Windows SAPI recognizer)
POST /api/auth/login              username/password, or dev (clientId) / WeChat (code) login
POST /api/auth/register           register a username/password account (mode=password)
POST /api/auth/credentials        bind/replace username+password on the current account
GET  /api/auth/me                 current user + full personal snapshot
PUT  /api/auth/profile            nickname / avatar / regionKey
PUT  /api/auth/data               replace the whole per-user snapshot
POST /api/auth/avatar             upload avatar (multipart image, <=500 KB)
GET  /api/avatar/{uid}            public avatar bytes (long cache)
POST /api/auth/logout             stateless logout
GET  /models/apple_ripeness.onnx  static ONNX detector for on-device inference (new YOLO11n model)
GET  /models/yolov8n_apple.onnx   legacy alias (now serves the same new apple_ripeness.onnx)
GET  /                            human readable service index

Weather / geo / POI keys are read from ``server/.env`` on the backend only; any
upstream failure is returned as ``{"ok": false, "source": "unavailable",
"reason": ...}`` with HTTP 200 so the mini program can fall back to fixtures.
The voice endpoints follow the same rule: failures are HTTP 200 JSON
``{"ok": false, "reason": ...}``, never 500.
"""

from __future__ import annotations

import io
import json
import logging
import os
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path

# Make ``import inference`` work no matter which directory uvicorn is started from.
SERVER_DIR = Path(__file__).resolve().parent
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse, Response  # noqa: E402
from PIL import Image, UnidentifiedImageError  # noqa: E402

from auth import config as auth_config  # noqa: E402
from auth import service as auth_service  # noqa: E402
from auth.service import AuthError  # noqa: E402
from integrations import env as integration_env  # noqa: E402
from integrations import service as weather_service  # noqa: E402
from integrations import voice as voice_service  # noqa: E402
from inference.config import (  # noqa: E402
    DEFAULT_CONF,
    DEFAULT_ENGINE,
    DEFAULT_IMGSZ,
    DEFAULT_IOU,
    DEVICE,
    DETECTOR_WEIGHTS,
    CLASSIFIER_WEIGHTS,
    ENABLE_TWO_STAGE,
    HOST,
    LEGACY_ONNX_PATH,
    ONNX_PATH,
    PORT,
)
from inference.pipeline import Pipeline  # noqa: E402
from inference.schema import DetectResponse  # noqa: E402

MAX_UPLOAD_BYTES = 30 * 1024 * 1024
MAX_ASR_UPLOAD_BYTES = 2 * 1024 * 1024
MAX_IMGSZ = 1280
MIN_IMGSZ = 64

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
log = logging.getLogger("apple.backend")


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.started_at = time.time()
    app.state.pipeline = None
    app.state.load_error = None
    enable_csp2 = os.environ.get("APPLE_ENABLE_CSP2", "0").lower() in ("1", "true", "yes")
    log.info(
        "loading models (device=%s, two_stage=%s, default_engine=%s, csp2=%s)",
        DEVICE,
        ENABLE_TWO_STAGE,
        DEFAULT_ENGINE,
        enable_csp2,
    )
    log.info("detector   : %s", DETECTOR_WEIGHTS)
    if ENABLE_TWO_STAGE:
        log.info("classifier : %s (optional stage 2, APPLE_ENABLE_TWO_STAGE=1)", CLASSIFIER_WEIGHTS)
    else:
        log.info("classifier : disabled (APPLE_ENABLE_TWO_STAGE=0 -> single-stage detector only)")
    try:
        t0 = time.perf_counter()
        app.state.pipeline = Pipeline(enable_csp2=enable_csp2)
        log.info(
            "models ready in %.1fs (warmup %.0f ms); engines=%s",
            time.perf_counter() - t0,
            app.state.pipeline.warmup_ms,
            app.state.pipeline.available_engines(),
        )
    except Exception as exc:  # noqa: BLE001 - keep the API up to report the failure
        app.state.load_error = f"{type(exc).__name__}: {exc}"
        log.error("model loading failed: %s", app.state.load_error)

    # Integration configuration is logged as booleans/hosts only - never keys.
    try:
        settings = integration_env.get_settings()
        log.info(
            "integrations: qweather configured=%s host=%s; amap configured=%s host=%s; timeout=%ss",
            settings.qweather_configured,
            settings.qweather_host,
            settings.amap_configured,
            settings.amap_host,
            settings.timeout,
        )
    except Exception as exc:  # noqa: BLE001 - diagnostics must never block startup
        log.warning("integration settings unavailable: %s", type(exc).__name__)

    # Voice (Windows SAPI) is optional: probe once at startup so the first
    # /api/tts or /api/asr call does not pay for it. Failures are non-fatal.
    try:
        voice_state = voice_service.availability()
        log.info(
            "voice: tts=%s asr=%s languages=%s%s",
            voice_state["tts"],
            voice_state["asr"],
            voice_state["languages"],
            f"; reason={voice_state['last_error']}" if voice_state.get("last_error") else "",
        )
    except Exception as exc:  # noqa: BLE001 - voice is an enhancement, never fatal
        log.warning("voice probe unavailable: %s", type(exc).__name__)

    # Accounts: log only the resolved mode / configured flag (never AppSecret / AUTH_SECRET).
    try:
        auth_settings = auth_config.get_settings()
        log.info(
            "auth: login_mode=%s wechat_configured=%s data_dir=%s",
            auth_settings.login_mode,
            auth_settings.wechat_configured,
            auth_settings.data_dir,
        )
    except Exception as exc:  # noqa: BLE001
        log.warning("auth settings unavailable: %s", type(exc).__name__)

    yield
    app.state.pipeline = None
    log.info("shutdown")


app = FastAPI(
    title="Apple Maturity Detection API",
    version="1.0.0",
    description=(
        "Apple-maturity detection: YOLO11n single-stage detector (default, classes "
        "unripe/ripe/overripe) with an optional legacy ResNet18 two-stage fusion."
    ),
    lifespan=lifespan,
)

# The WeChat mini program calls the local service from a different origin.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=False,
)


@app.exception_handler(HTTPException)
async def http_exception_handler(request, exc: HTTPException):
    """Keep error bodies JSON-parsable and machine readable for the frontend."""
    return JSONResponse(
        status_code=exc.status_code,
        content={"ok": False, "status": exc.status_code, "error": str(exc.detail)},
        headers=getattr(exc, "headers", None),
    )


@app.exception_handler(AuthError)
async def auth_error_handler(request, exc: AuthError):
    """Bearer failures are the only non-200 auth response: 401 ``{ok:false, reason}``."""
    return JSONResponse(status_code=401, content={"ok": False, "reason": str(exc)})


def _versions() -> dict:
    out = {}
    try:
        import torch

        out["torch"] = torch.__version__
    except Exception:  # noqa: BLE001
        pass
    try:
        import ultralytics

        out["ultralytics"] = ultralytics.__version__
    except Exception:  # noqa: BLE001
        pass
    try:
        import onnxruntime

        out["onnxruntime"] = onnxruntime.__version__
    except Exception:  # noqa: BLE001
        pass
    out["python"] = sys.version.split()[0]
    return out


@app.get("/")
def index():
    return {
        "service": "apple-maturity-detection",
        "version": app.version,
        "device": DEVICE,
        "endpoints": [
            "/api/health",
            "/api/detect",
            "/api/weather",
            "/api/weather/geo",
            "/api/poi",
            "/api/integrations",
            "/api/tts",
            "/api/asr",
            "/api/auth/login",
            "/api/auth/register",
            "/api/auth/credentials",
            "/api/auth/me",
            "/api/auth/profile",
            "/api/auth/data",
            "/api/auth/avatar",
            "/api/auth/logout",
            "/api/avatar/{uid}",
            "/models/apple_ripeness.onnx",
            "/models/yolov8n_apple.onnx",
        ],
        "docs": "/docs",
    }


def _voice_status() -> dict:
    """Contract-shaped voice status; never raises (health/integrations stay 200)."""
    try:
        return voice_service.availability()
    except Exception as exc:  # noqa: BLE001
        log.warning("voice status unavailable: %s", type(exc).__name__)
        return {
            "tts": "unavailable",
            "asr": "unavailable",
            "languages": ["zh-CN"],
            "last_error": f"{type(exc).__name__}",
        }


def _auth_status() -> dict:
    """Safe ``auth`` block for health/integrations: mode, configured, user count."""
    try:
        return auth_service.status()
    except Exception as exc:  # noqa: BLE001
        log.warning("auth status unavailable: %s", type(exc).__name__)
        return {"mode": "dev", "configured": False, "users": 0}


@app.get("/api/health")
def health():
    pipeline = app.state.pipeline
    onnx_ok = ONNX_PATH.is_file()
    integrations = None
    try:
        integrations = weather_service.integrations_snapshot()["integrations"]
    except Exception as exc:  # noqa: BLE001 - health must stay 200 even if this fails
        log.warning("integration status unavailable: %s", type(exc).__name__)
    return {
        "ok": pipeline is not None,
        "status": "ok" if pipeline is not None else "degraded",
        "device": DEVICE,
        "host": HOST,
        "port": PORT,
        "uptime_s": round(time.time() - getattr(app.state, "started_at", time.time()), 1),
        "versions": _versions(),
        "models": pipeline.info() if pipeline is not None else None,
        "load_error": app.state.load_error,
        "integrations": integrations,
        "voice": _voice_status(),
        "auth": _auth_status(),
        "onnx": {
            "available": onnx_ok,
            "path": str(ONNX_PATH),
            "size_bytes": ONNX_PATH.stat().st_size if onnx_ok else 0,
            "endpoint": "/models/apple_ripeness.onnx",
            "legacyEndpoint": "/models/yolov8n_apple.onnx",
            "legacyAlias": True,
            "legacyFile": str(LEGACY_ONNX_PATH),
            "legacyFileAvailable": LEGACY_ONNX_PATH.is_file(),
        },
    }


def _guard(fn, *args, **kwargs):
    """Run an integration service call; upstream problems must never 500 the API."""
    try:
        return fn(*args, **kwargs)
    except Exception as exc:  # noqa: BLE001 - final safety net around proxy code
        log.error("integration endpoint failed: %s", type(exc).__name__)
        return {
            "ok": False,
            "source": "unavailable",
            "reason": f"internal error: {type(exc).__name__}",
        }


def _coordinate_error() -> dict:
    return {
        "ok": False,
        "source": "unavailable",
        "reason": "lon and lat are required as decimal degrees, e.g. ?lon=120.84&lat=37.30",
    }


@app.get("/api/weather")
def api_weather(
    lon: float | None = Query(default=None, description="longitude, decimal degrees"),
    lat: float | None = Query(default=None, description="latitude, decimal degrees"),
    days: int | None = Query(default=7, description="forecast days, clamped to 1..7"),
    city: str | None = Query(default=None, description="optional display city name"),
):
    """Proxied QWeather forecast; always HTTP 200 (degrade via ``ok:false``)."""
    if lon is None or lat is None:
        return _coordinate_error()
    return _guard(weather_service.get_weather, lon, lat, days=days, city=city)


@app.get("/api/weather/geo")
def api_weather_geo(
    q: str | None = Query(default=None, description="city name to search"),
    lon: float | None = Query(default=None, description="longitude for reverse lookup"),
    lat: float | None = Query(default=None, description="latitude for reverse lookup"),
):
    """QWeather GeoAPI city search / reverse geocode (AMap regeo as fallback)."""
    if q and q.strip():
        return _guard(weather_service.get_geo, q=q)
    if lon is None or lat is None:
        return {
            "ok": False,
            "source": "unavailable",
            "reason": "provide ?q=<city name> or ?lon=&lat=",
        }
    return _guard(weather_service.get_geo, lon=lon, lat=lat)


@app.get("/api/poi")
def api_poi(
    lon: float | None = Query(default=None, description="longitude, decimal degrees"),
    lat: float | None = Query(default=None, description="latitude, decimal degrees"),
    radius: int | None = Query(default=8000, description="search radius in metres (<=50000)"),
    keywords: str | None = Query(
        default=None,
        description="keywords, default 苹果收购 果品批发市场",
    ),
    limit: int | None = Query(default=20, description="max POIs (<=20)"),
):
    """Nearby apple buyers / wholesale markets via AMap place/around."""
    if lon is None or lat is None:
        return _coordinate_error()
    return _guard(
        weather_service.get_poi,
        lon,
        lat,
        radius=radius,
        keywords=keywords,
        limit=limit,
    )


@app.get("/api/integrations")
def api_integrations():
    """Which upstream keys are configured and the last real call error."""
    payload = _guard(weather_service.get_integrations)
    if isinstance(payload, dict):
        payload = dict(payload)
        payload["voice"] = _voice_status()
        payload["auth"] = _auth_status()
    return payload


# --------------------------------------------------------------------------- #
# Accounts / per-user data (contract: docs/ACCOUNT_SYNC.md §1)
#
# Only bearer failures return 401 ({ok:false, reason}); every other failure is
# HTTP 200 {"ok": false, "reason": ...}.  JSON bodies are parsed manually so a
# malformed body can never turn into a 422/500.
# --------------------------------------------------------------------------- #
AUTH_JSON_LIMIT = 64 * 1024
SNAPSHOT_RAW_LIMIT = 5 * 1024 * 1024  # 4 MB snapshot + envelope + margin
MAX_AVATAR_READ = 500 * 1024 + 1


def _auth_user(request: Request) -> dict:
    """Resolve ``Authorization: Bearer <token>`` to the central user row (or 401)."""
    header = request.headers.get("authorization") or ""
    parts = header.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise AuthError("missing bearer token")
    return auth_service.authenticate(parts[1].strip())


def _auth_fail(message: str) -> dict:
    return {"ok": False, "reason": message}


async def _read_json_object(request: Request, limit: int):
    """Read a JSON object body -> ``(payload, error)``; never raises."""
    try:
        raw = await request.body()
    except Exception as exc:  # noqa: BLE001
        return None, f"cannot read request body: {type(exc).__name__}"
    if len(raw) > limit:
        return None, f"request body too large (max {limit // 1024} KB)"
    if not raw.strip():
        return {}, None
    try:

        def _reject_constant(value: str):
            raise ValueError(f"invalid JSON constant {value}")

        payload = json.loads(raw.decode("utf-8"), parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError):
        return None, "invalid JSON body"
    if not isinstance(payload, dict):
        return None, "JSON body must be an object"
    return payload, None


def _auth_guard(fn, *args, **kwargs):
    """Run an auth service call: AuthError -> 401, anything else -> ok:false (never 500)."""
    try:
        return fn(*args, **kwargs)
    except AuthError:
        raise
    except Exception as exc:  # noqa: BLE001
        log.error("auth endpoint failed: %s", type(exc).__name__)
        return {"ok": False, "reason": "internal error"}


@app.post("/api/auth/login")
async def api_auth_login(request: Request):
    """Username/password login, or dev (clientId) / WeChat (code) login.

    A body with ``username``/``password`` takes priority; otherwise the existing
    WeChat/dev flow runs.  WeChat never downgrades; password login never
    auto-registers.
    """
    payload, error = await _read_json_object(request, AUTH_JSON_LIMIT)
    if error:
        return _auth_fail(error)
    return _auth_guard(auth_service.login, payload)


@app.post("/api/auth/register")
async def api_auth_register(request: Request):
    """Register a username/password account (username 3-20, password 6-32)."""
    payload, error = await _read_json_object(request, AUTH_JSON_LIMIT)
    if error:
        return _auth_fail(error)
    return _auth_guard(auth_service.register, payload)


@app.post("/api/auth/credentials")
async def api_auth_credentials(request: Request):
    """Bind/replace username+password on the current account (uid & personal DB kept)."""
    user = _auth_user(request)
    payload, error = await _read_json_object(request, AUTH_JSON_LIMIT)
    if error:
        return _auth_fail(error)
    return _auth_guard(auth_service.update_credentials, user, payload)


@app.get("/api/auth/me")
def api_auth_me(request: Request):
    """Current user + full personal snapshot (empty structures for a new user)."""
    user = _auth_user(request)
    return _auth_guard(auth_service.get_me, user)


@app.put("/api/auth/profile")
async def api_auth_profile(request: Request):
    """Update nickname (trim, <=12, empty -> 「果农」), avatar URL, regionKey."""
    user = _auth_user(request)
    payload, error = await _read_json_object(request, AUTH_JSON_LIMIT)
    if error:
        return _auth_fail(error)
    return _auth_guard(auth_service.update_profile, user, payload)


@app.put("/api/auth/data")
async def api_auth_data(request: Request):
    """Replace the whole personal snapshot: plots/records/activities/settings/voiceConfig."""
    user = _auth_user(request)
    payload, error = await _read_json_object(request, SNAPSHOT_RAW_LIMIT)
    if error:
        if error.startswith("request body too large"):
            error = "data too large (max 4 MB JSON)"
        return _auth_fail(error)
    return _auth_guard(auth_service.save_data, user, payload)


@app.post("/api/auth/avatar")
async def api_auth_avatar(
    request: Request,
    image: UploadFile | None = File(default=None, description="JPEG/PNG/WEBP, max 500 KB"),
):
    """Upload an avatar (multipart field ``image``); stored under data/avatars/<uid>.<ext>."""
    user = _auth_user(request)
    if image is None:
        return _auth_fail("image field is required (multipart field name: image)")
    try:
        raw = image.file.read(MAX_AVATAR_READ)
    except Exception as exc:  # noqa: BLE001
        log.warning("avatar upload read failed: %s", type(exc).__name__)
        return _auth_fail("cannot read image upload")
    if not raw:
        return _auth_fail("empty image")
    if len(raw) > auth_service.MAX_AVATAR_BYTES:
        return _auth_fail(f"image too large (max {auth_service.MAX_AVATAR_BYTES // 1024} KB)")
    return _auth_guard(auth_service.save_avatar, user, raw)


@app.get("/api/avatar/{uid}")
def api_avatar(uid: str):
    """Public avatar bytes with a long cache; 404 JSON when there is none."""
    try:
        uid_value = int(uid)
    except (TypeError, ValueError):
        uid_value = 0
    found = auth_service.get_avatar(uid_value) if uid_value > 0 else None
    if found is None:
        return JSONResponse(status_code=404, content={"ok": False, "reason": "avatar not found"})
    path, media, _ext = found
    return FileResponse(
        path=str(path),
        media_type=media,
        headers={"Cache-Control": "public, max-age=604800, immutable"},
    )


@app.post("/api/auth/logout")
def api_auth_logout(request: Request):
    """Stateless logout (client drops the token); requires a valid bearer token."""
    user = _auth_user(request)
    return _auth_guard(auth_service.logout, user)


@app.get("/api/tts")
def api_tts(
    text: str = Query("", description="Chinese text to speak (1..200 characters)"),
    rate: int = Query(0, description="speech rate -3..3 (clamped)"),
):
    """Windows SAPI Chinese TTS -> audio/wav, or HTTP 200 JSON ``ok:false``.

    The response also carries ``X-TTS-Cache: hit|miss`` (identical text+rate is
    served from ``server/.tmp/tts``) and ``X-TTS-Voice``.
    """
    try:
        result = voice_service.synthesize(text, rate=rate)
    except Exception as exc:  # noqa: BLE001 - voice must never 500
        log.error("tts endpoint failed: %s", type(exc).__name__)
        return JSONResponse(status_code=200, content={"ok": False, "reason": "internal error"})

    if not result.get("ok"):
        return JSONResponse(status_code=200, content={"ok": False, "reason": result.get("reason", "tts unavailable")})

    try:
        data = Path(result["wav_path"]).read_bytes()
    except (KeyError, OSError):
        return JSONResponse(status_code=200, content={"ok": False, "reason": "tts output missing"})
    headers = {
        "X-TTS-Cache": str(result.get("cache", "miss")),
        "Cache-Control": "public, max-age=86400",
    }
    voice_name = str(result.get("voice") or "").strip()
    if voice_name:
        headers["X-TTS-Voice"] = voice_name
    return Response(content=data, media_type="audio/wav", headers=headers)


@app.post("/api/asr")
def api_asr(
    audio: UploadFile = File(..., description="WAV recording (PCM; 16 kHz mono recommended, <=2 MB)"),
    hints: str | None = Form(None, description='optional JSON array, e.g. ["这周能不能摘","附近收购点"]'),
):
    """Windows SAPI Chinese ASR -> ``{ok,text,confidence,engine}`` (always HTTP 200)."""
    try:
        raw = audio.file.read(MAX_ASR_UPLOAD_BYTES + 1)
    except Exception as exc:  # noqa: BLE001
        log.warning("asr upload read failed: %s", type(exc).__name__)
        return {"ok": False, "reason": "cannot read audio upload"}
    if not raw:
        return {"ok": False, "reason": "empty audio"}
    if len(raw) > MAX_ASR_UPLOAD_BYTES:
        return {"ok": False, "reason": f"audio too large (max {MAX_ASR_UPLOAD_BYTES // 1024} KB)"}

    try:
        result = voice_service.transcribe(raw, hints=hints)
    except Exception as exc:  # noqa: BLE001 - voice must never 500
        log.error("asr endpoint failed: %s", type(exc).__name__)
        return {"ok": False, "reason": "internal error"}
    if not result.get("ok"):
        return {"ok": False, "reason": result.get("reason", "speech not recognized")}
    return {
        "ok": True,
        "text": result.get("text", ""),
        "confidence": float(result.get("confidence", 0.0)),
        "engine": result.get("engine", voice_service.ENGINE),
    }


@app.post("/api/detect", response_model=DetectResponse)
def detect(
    image: UploadFile = File(..., description="JPEG/PNG photo of apples"),
    conf: float = Form(DEFAULT_CONF, description="detector confidence threshold"),
    iou: float = Form(DEFAULT_IOU, description="NMS IoU threshold"),
    imgsz: int = Form(DEFAULT_IMGSZ, description="detector letterbox size"),
    engine: str = Form(
        DEFAULT_ENGINE,
        description=(
            "det (default; single-stage YOLO11n) | two-stage (only when APPLE_ENABLE_TWO_STAGE=1; "
            "legacy requests fall back to det) | csp2 (if enabled)"
        ),
    ),
):
    pipeline = app.state.pipeline
    if pipeline is None:
        raise HTTPException(status_code=503, detail=f"models not loaded: {app.state.load_error}")

    if not (0.0 < conf < 1.0):
        raise HTTPException(status_code=400, detail="conf must be in (0, 1)")
    if not (0.0 < iou <= 1.0):
        raise HTTPException(status_code=400, detail="iou must be in (0, 1]")
    if not (MIN_IMGSZ <= imgsz <= MAX_IMGSZ) or imgsz % 32 != 0:
        raise HTTPException(status_code=400, detail="imgsz must be a multiple of 32 in [64, 1280]")
    # Engine contract (round 7): default is single-stage "det"; a legacy
    # "two-stage" request falls back to "det" when the optional classifier is
    # not enabled (the response reports the engine that actually ran).
    resolved_engine = pipeline.resolve_engine(engine)
    if resolved_engine not in pipeline.available_engines():
        raise HTTPException(
            status_code=400,
            detail=f"engine {engine!r} not available; supported: {pipeline.available_engines()}",
        )

    raw = image.file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="empty upload")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="image larger than 30 MB")
    try:
        with Image.open(io.BytesIO(raw)) as im:
            img = im.convert("RGB")
    except (UnidentifiedImageError, OSError) as exc:
        raise HTTPException(status_code=400, detail="cannot decode image: invalid or corrupt payload") from exc
    except Exception as exc:  # noqa: BLE001 - ultralytics' HEIF opener may raise ImportError here
        raise HTTPException(status_code=400, detail=f"cannot decode image: {exc}") from exc

    try:
        payload = pipeline.run(img, conf=conf, iou=iou, imgsz=imgsz, engine=resolved_engine)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return payload


def _onnx_file_response(filename: str):
    """Serve the current detector ONNX (new apple-ripeness model)."""
    if not ONNX_PATH.is_file():
        raise HTTPException(status_code=404, detail="ONNX model not exported yet")
    return FileResponse(
        path=str(ONNX_PATH),
        media_type="application/octet-stream",
        filename=filename,
    )


@app.get("/models/apple_ripeness.onnx")
def get_onnx_model():
    """New YOLO11n apple-ripeness detector ONNX (imgsz 640, opset 12, 3 classes)."""
    return _onnx_file_response("apple_ripeness.onnx")


@app.get("/models/yolov8n_apple.onnx")
def get_legacy_onnx_model():
    """Legacy URL kept for old mini-program builds: serves the NEW apple_ripeness.onnx.

    The old YOLOv8n ONNX is still kept on disk as a rollback artifact
    (LEGACY_ONNX_PATH) but is no longer served; see docs/assets/MODEL_DEPLOY.md.
    """
    return _onnx_file_response("apple_ripeness.onnx")


@app.get("/api/market/meta")
def api_market_meta():
    """User-provided wholesale apple price CSV metadata (real records only)."""
    try:
        from market import service as market_service

        return market_service.meta()
    except Exception as exc:  # noqa: BLE001 - optional data source must not 500
        log.warning("market meta unavailable: %s: %s", type(exc).__name__, exc)
        return {"ok": False, "source": "user_csv", "reason": "行情 CSV 暂不可用：" + str(exc)}


@app.get("/api/market/quotes")
def api_market_quotes(
    region: str = Query("", description="optional config regionKey (e.g. yantai)"),
    variety: str = Query("fuji", description="config key (fuji/gala/...) or CSV variety name"),
    city: str = Query("", description="actual location city (overrides region city when present)"),
    province: str = Query("", description="optional province"),
    address: str = Query("", description="free-form address text, used for city/province tokens"),
    limit: int = Query(10, description="max nearby markets (1..50)"),
):
    """Real apple wholesale quotes from the user-provided CSV, matched to location.

    Honest data only: wholesale market prices in 元/公斤, actual CSV dates
    2020-05-01..2023-07-05; no forecast or synthetic values. Business empty
    results are ``ok: true`` with ``selected: null`` + ``reason``.
    """
    try:
        from market import service as market_service

        return market_service.quotes(
            region=region,
            variety=variety,
            city=city,
            province=province,
            address=address,
            limit=limit,
        )
    except FileNotFoundError:
        return {"ok": False, "source": "user_csv", "reason": "行情 CSV 文件未找到，请检查 server/data/market/apple_prices.csv"}
    except Exception as exc:  # noqa: BLE001
        log.warning("market quotes unavailable: %s: %s", type(exc).__name__, exc)
        return {"ok": False, "source": "user_csv", "reason": "行情数据读取失败：" + str(exc)}


@app.get("/api/market/live")
def api_market_live(force: bool = Query(False, description="bypass the 20-minute cache")):
    """Recent apple wholesale quotes from Beijing Xinfadi (public website API).

    The user's xlsx history ends at 2023-07-05; this live endpoint returns
    today's (or the most recent available day's) Xinfadi apple quotes in
    元/斤 so the app can show a genuinely recent date. It is a Beijing
    wholesale reference, not the user's local farm-gate price. Upstream
    failures return ``ok: false`` (never fabricated data).
    """
    try:
        from market import live as market_live

        return market_live.live_quotes(force=force)
    except Exception as exc:  # noqa: BLE001
        log.warning("market live unavailable: %s: %s", type(exc).__name__, exc)
        return {"ok": False, "source": "xinfadi", "reason": "新发地最新行情暂不可用：" + str(exc)}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host=HOST, port=PORT, log_level="info")
