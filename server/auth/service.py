"""Account service: login, profile, per-user data snapshot, avatar, status.

Everything returns plain dicts shaped for the HTTP contract (``docs/ACCOUNT_SYNC.md``
§1.3): failures are ``{"ok": False, "reason": ...}``; the only exception raised is
:class:`AuthError` (HTTP 401) for missing/invalid/expired bearer tokens.
Secrets (WECHAT_SECRET / AUTH_SECRET / openid) never leave this package.
"""

from __future__ import annotations

import hashlib
import hmac
import io
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

from PIL import Image

from . import config, store, tokens, wechat

log = logging.getLogger("apple.backend.auth")

DEFAULT_NICKNAME = store.DEFAULT_NICKNAME
MAX_NICKNAME_CHARS = 12
MAX_REGION_KEY_CHARS = 64
MAX_AVATAR_URL_CHARS = 512
MAX_ID_CHARS = 128

MAX_PLOTS = 200
MAX_RECORDS = 2000
MAX_ACTIVITIES = 5000
MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024
MAX_AVATAR_BYTES = 500 * 1024
MAX_AVATAR_PIXELS = 40_000_000

CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_.-]{8,64}$")
AVATAR_FORMATS = {"JPEG": ("jpg", "image/jpeg"), "PNG": ("png", "image/png"), "WEBP": ("webp", "image/webp")}

# Username/password accounts (round 6, docs/ACCOUNT_SYNC.md §8.1).
USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,20}$")
USERNAME_HINT = "用户名需为 3~20 位字母、数字或下划线"
PASSWORD_MIN_CHARS = 6
PASSWORD_MAX_CHARS = 32
PASSWORD_HINT = "密码需为 6~32 位字符"
PASSWORD_MISMATCH_REASON = "用户名或密码错误"
# PBKDF2-HMAC-SHA256; the iteration count is stored inside password_hash so it
# can be raised later without breaking existing accounts.
PBKDF2_ALGO = "pbkdf2_sha256"
PBKDF2_ITERATIONS = 200_000
PBKDF2_MIN_ITERATIONS = 120_000
PBKDF2_SALT_BYTES = 16
PBKDF2_DKLEN = 32


class AuthError(Exception):
    """Authentication failed -> HTTP 401 ``{"ok": false, "reason": ...}``."""

    def __init__(self, reason: str = "authentication required"):
        super().__init__(reason)
        self.reason = reason


_secret_lock = threading.Lock()
_secret_cache: str | None = None


def reset_runtime() -> None:
    """Forget cached config + signing secret (tests / after changing env)."""
    global _secret_cache
    with _secret_lock:
        _secret_cache = None
    config.reset_settings()


def _fail(reason: str) -> dict[str, Any]:
    return {"ok": False, "reason": reason}


# --------------------------------------------------------------------------- #
# signing secret
# --------------------------------------------------------------------------- #
def signing_secret() -> str:
    """``AUTH_SECRET`` if configured, else a generated secret persisted in data_dir."""
    global _secret_cache
    settings = config.get_settings()
    if settings.auth_secret:
        return settings.auth_secret
    with _secret_lock:
        if _secret_cache:
            return _secret_cache
        path = settings.data_dir / ".auth_secret"
        try:
            if path.is_file():
                existing = path.read_text(encoding="utf-8").strip()
                if existing:
                    _secret_cache = existing
                    return existing
            settings.data_dir.mkdir(parents=True, exist_ok=True)
            value = secrets.token_urlsafe(48)
            try:
                fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as handle:
                    handle.write(value)
            except FileExistsError:
                value = path.read_text(encoding="utf-8").strip() or value
            _secret_cache = value
            return value
        except OSError as exc:
            # Read-only data dir: fall back to a per-process secret so login still
            # works for this process (tokens become invalid after restart).
            log.warning("cannot persist auth secret: %s", type(exc).__name__)
            _secret_cache = secrets.token_urlsafe(48)
            return _secret_cache


def make_token(user: dict[str, Any], mode: str | None = None) -> str:
    """Sign a token; ``mode`` records how this session authenticated (default: account mode)."""
    return tokens.issue(int(user["id"]), str(mode or user["mode"]), signing_secret())


def authenticate(token: str) -> dict[str, Any]:
    """Validate a bearer token and return the central user row (raises AuthError)."""
    settings = config.get_settings()
    try:
        info = tokens.verify(token, signing_secret())
    except tokens.TokenError as exc:
        raise AuthError(exc.reason) from exc
    user = store.get_user(settings.data_dir, info.uid)
    if user is None:
        raise AuthError("user not found for token")
    return user


# --------------------------------------------------------------------------- #
# status
# --------------------------------------------------------------------------- #
def status() -> dict[str, Any]:
    """Safe ``auth`` block for /api/health + /api/integrations (no openid/secret)."""
    try:
        settings = config.get_settings()
        return {
            "mode": settings.login_mode,
            "configured": settings.wechat_configured,
            "users": store.count_users(settings.data_dir),
        }
    except Exception:  # noqa: BLE001 - status must never break health
        log.warning("auth status unavailable", exc_info=False)
        return {"mode": "dev", "configured": False, "users": 0}


# --------------------------------------------------------------------------- #
# login
# --------------------------------------------------------------------------- #
def _login_nickname(value: Any) -> str | None:
    """Nickname accepted for a *new* registration; invalid/too long -> default."""
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned or len(cleaned) > MAX_NICKNAME_CHARS:
        return None
    return cleaned


def _validate_client_id(value: Any) -> tuple[str | None, str | None]:
    if not isinstance(value, str):
        return None, "clientId is required in dev mode"
    client_id = value.strip()
    if not CLIENT_ID_RE.match(client_id):
        return None, "clientId must be 8-64 characters (letters, digits, _ . -)"
    return client_id, None


def login(payload: Any) -> dict[str, Any]:
    """Login.

    Priority: a body containing ``username``/``password`` uses the password
    flow; otherwise the existing WeChat (``code``) / dev (``clientId``) flow
    runs.  WeChat mode never silently downgrades to dev; password login never
    auto-registers.
    """
    if not isinstance(payload, dict):
        return _fail("request body must be a JSON object")
    if "username" in payload or "password" in payload:
        return _login_password(payload)

    settings = config.get_settings()
    mode = settings.login_mode

    if mode == "wechat":
        if not settings.wechat_configured:
            return _fail("wechat login is not configured (set WECHAT_APPID and WECHAT_SECRET)")
        code = payload.get("code")
        if not isinstance(code, str) or not code.strip():
            return _fail("code is required for wechat login")
        code = code.strip()
        if len(code) > 256:
            return _fail("code is too long")
        result = wechat.jscode2session(
            settings.wechat_appid,
            settings.wechat_secret,
            code,
            settings.wechat_api_base,
            settings.timeout,
        )
        if not result.ok:
            return _fail(f"wechat login failed: {result.error or 'unknown error'}")
        openid = result.openid
        if not openid or len(openid) > 200:
            return _fail("wechat login failed: invalid openid")
        auth_mode = "wechat"
    else:
        client_id, error = _validate_client_id(payload.get("clientId"))
        if error:
            return _fail(error)
        openid = f"dev:{client_id}"
        auth_mode = "dev"

    data_dir = settings.data_dir
    try:
        user, is_new = store.get_or_create_user(data_dir, openid, auth_mode, _login_nickname(payload.get("nickname")))
        uid = int(user["id"])
        store.ensure_user_db(data_dir, uid)
        store.sync_profile(
            data_dir,
            uid,
            {"nickname": user["nickname"], "avatar": user["avatar"], "regionKey": user["regionKey"]},
        )
        store.touch_login(data_dir, uid)
        user = store.get_user(data_dir, uid) or user
    except Exception as exc:  # noqa: BLE001 - storage failure must not 500
        log.exception("login storage failed")
        return _fail(f"storage error: {type(exc).__name__}")

    # ``mode`` in the response/token records how this session authenticated;
    # ``user.mode`` records the account's primary identity (a bound dev/wechat
    # account is upgraded to "password").
    token = make_token(user, auth_mode)
    log.info("login mode=%s new=%s uid=%s", auth_mode, is_new, uid)
    return {
        "ok": True,
        "token": token,
        "mode": auth_mode,
        "isNew": bool(is_new),
        "user": store.public_user(user),
    }


# --------------------------------------------------------------------------- #
# username / password accounts (round 6, docs/ACCOUNT_SYNC.md §8.1)
# --------------------------------------------------------------------------- #
def _validate_username(value: Any) -> tuple[str | None, str | None]:
    if not isinstance(value, str):
        return None, USERNAME_HINT
    name = value.strip()
    if not USERNAME_RE.match(name):
        return None, USERNAME_HINT
    return name, None


def _validate_password(value: Any) -> tuple[str | None, str | None]:
    if not isinstance(value, str) or not (PASSWORD_MIN_CHARS <= len(value) <= PASSWORD_MAX_CHARS):
        return None, PASSWORD_HINT
    return value, None


def hash_password(password: str, salt: bytes | None = None) -> tuple[str, str]:
    """PBKDF2-HMAC-SHA256 (200k iterations) -> ``(password_hash, password_salt_hex)``.

    The hash string stores the algorithm + iteration count so it can be raised
    later without invalidating existing accounts.
    """
    salt = salt if salt is not None else secrets.token_bytes(PBKDF2_SALT_BYTES)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS, dklen=PBKDF2_DKLEN)
    return f"{PBKDF2_ALGO}${PBKDF2_ITERATIONS}${digest.hex()}", salt.hex()


def verify_password(password: str, stored_hash: str, salt_hex: str) -> bool:
    """Constant-time verification of a password against stored PBKDF2 material."""
    try:
        algo, iterations_text, digest_hex = str(stored_hash).split("$", 2)
        if algo != PBKDF2_ALGO:
            return False
        iterations = int(iterations_text)
        if iterations < PBKDF2_MIN_ITERATIONS:
            return False
        salt = bytes.fromhex(str(salt_hex))
        expected = bytes.fromhex(digest_hex)
        if not expected or not salt:
            return False
    except (ValueError, TypeError):
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations, dklen=len(expected))
    return hmac.compare_digest(actual, expected)


def _burn_password_time(password: str) -> None:
    """Spend comparable PBKDF2 work when the username is unknown (timing equalisation)."""
    try:
        hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), b"timing-equalisation-salt", PBKDF2_ITERATIONS, dklen=PBKDF2_DKLEN
        )
    except Exception:  # noqa: BLE001 - timing only
        pass


def _password_input(value: Any) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    if len(value) > 256:  # reject absurd inputs before hashing
        return None
    return value


def _login_password(payload: dict[str, Any]) -> dict[str, Any]:
    """Username/password login.  Wrong user, wrong password and malformed values
    all return the same ``用户名或密码错误`` (no account enumeration, no auto-register)."""
    username_raw = payload.get("username")
    username = username_raw.strip() if isinstance(username_raw, str) else ""
    password = _password_input(payload.get("password"))
    if not username or password is None:
        return _fail(PASSWORD_MISMATCH_REASON)

    settings = config.get_settings()
    data_dir = settings.data_dir
    try:
        user = store.get_user_by_username(data_dir, username)
        material = store.get_password_material(data_dir, int(user["id"])) if user is not None else None
        if user is None or material is None:
            _burn_password_time(password)
            return _fail(PASSWORD_MISMATCH_REASON)
        if not verify_password(password, material[0], material[1]):
            return _fail(PASSWORD_MISMATCH_REASON)
        uid = int(user["id"])
        store.ensure_user_db(data_dir, uid)
        store.touch_login(data_dir, uid)
        user = store.get_user(data_dir, uid) or user
    except Exception as exc:  # noqa: BLE001 - storage failure must never 500
        log.exception("password login failed")
        return _fail(f"storage error: {type(exc).__name__}")

    log.info("login mode=password new=False uid=%s", uid)
    return {
        "ok": True,
        "token": make_token(user, "password"),
        "mode": "password",
        "isNew": False,
        "user": store.public_user(user),
    }


def register(payload: Any) -> dict[str, Any]:
    """Create a username/password account (mode='password'); the password is never logged."""
    if not isinstance(payload, dict):
        return _fail("request body must be a JSON object")
    username, error = _validate_username(payload.get("username"))
    if error:
        return _fail(error)
    password, error = _validate_password(payload.get("password"))
    if error:
        return _fail(error)

    settings = config.get_settings()
    data_dir = settings.data_dir
    try:
        if store.get_user_by_username(data_dir, username) is not None:
            return _fail("用户名已被注册")
        password_hash, password_salt = hash_password(password)
        user, created = store.create_password_user(
            data_dir, username, password_hash, password_salt, _login_nickname(payload.get("nickname"))
        )
        if user is None or not created:
            return _fail("用户名已被注册")
        uid = int(user["id"])
        store.ensure_user_db(data_dir, uid)
        store.sync_profile(
            data_dir,
            uid,
            {"nickname": user["nickname"], "avatar": user["avatar"], "regionKey": user["regionKey"]},
        )
        user = store.get_user(data_dir, uid) or user
    except Exception as exc:  # noqa: BLE001
        log.exception("register failed")
        return _fail(f"storage error: {type(exc).__name__}")

    log.info("register uid=%s", uid)
    return {
        "ok": True,
        "token": make_token(user, "password"),
        "mode": "password",
        "isNew": True,
        "user": store.public_user(user),
    }


def update_credentials(user: dict[str, Any], payload: Any) -> dict[str, Any]:
    """Bind/replace username+password on the current account (uid & personal DB kept).

    The openid is untouched, so an existing WeChat/dev login keeps working; the
    account's primary identity is upgraded to ``mode="password"`` and it can
    now also log in with username + password.
    """
    if not isinstance(payload, dict):
        return _fail("request body must be a JSON object")
    username, error = _validate_username(payload.get("username"))
    if error:
        return _fail(error)
    password, error = _validate_password(payload.get("password"))
    if error:
        return _fail(error)

    settings = config.get_settings()
    data_dir = settings.data_dir
    uid = int(user["id"])
    try:
        existing = store.get_user_by_username(data_dir, username)
        if existing is not None and int(existing["id"]) != uid:
            return _fail("用户名已被占用，请换一个")
        password_hash, password_salt = hash_password(password)
        updated = store.set_credentials(data_dir, uid, username, password_hash, password_salt, mode="password")
        if updated is None:
            return _fail("用户不存在")
    except sqlite3.IntegrityError:
        return _fail("用户名已被占用，请换一个")
    except Exception as exc:  # noqa: BLE001
        log.exception("credential binding failed")
        return _fail(f"storage error: {type(exc).__name__}")

    log.info("credentials bound uid=%s", uid)
    return {"ok": True, "user": store.public_user(updated)}


# --------------------------------------------------------------------------- #
# me / profile
# --------------------------------------------------------------------------- #
def get_me(user: dict[str, Any]) -> dict[str, Any]:
    settings = config.get_settings()
    try:
        data = store.get_user_data(settings.data_dir, int(user["id"]))
    except Exception as exc:  # noqa: BLE001
        log.exception("me storage failed")
        return _fail(f"storage error: {type(exc).__name__}")
    return {"ok": True, "user": store.public_user(user), "data": data}


def update_profile(user: dict[str, Any], payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return _fail("request body must be a JSON object")
    fields: dict[str, Any] = {}

    if "nickname" in payload:
        value = payload["nickname"]
        if not isinstance(value, str):
            return _fail("nickname must be a string")
        value = value.strip()
        if not value:
            value = DEFAULT_NICKNAME  # empty -> fall back to the default nickname
        if len(value) > MAX_NICKNAME_CHARS:
            return _fail(f"nickname too long (max {MAX_NICKNAME_CHARS} characters)")
        fields["nickname"] = value

    if "avatar" in payload:
        value = payload["avatar"]
        if value is None:
            value = ""
        if not isinstance(value, str):
            return _fail("avatar must be a URL string")
        value = value.strip()
        if len(value) > MAX_AVATAR_URL_CHARS:
            return _fail("avatar URL is too long")
        fields["avatar"] = value

    if "regionKey" in payload:
        value = payload["regionKey"]
        if value is None:
            value = ""
        if not isinstance(value, str):
            return _fail("regionKey must be a string")
        value = value.strip()
        if len(value) > MAX_REGION_KEY_CHARS:
            return _fail("regionKey is too long")
        fields["regionKey"] = value

    settings = config.get_settings()
    data_dir = settings.data_dir
    uid = int(user["id"])
    if not fields:
        return {"ok": True, "user": store.public_user(user)}
    try:
        updated = store.update_user(data_dir, uid, fields)
        if updated is None:
            return _fail("user not found")
        store.sync_profile(data_dir, uid, {key: updated[key] for key in fields})
    except Exception as exc:  # noqa: BLE001
        log.exception("profile update failed")
        return _fail(f"storage error: {type(exc).__name__}")
    return {"ok": True, "user": store.public_user(updated)}


# --------------------------------------------------------------------------- #
# data snapshot
# --------------------------------------------------------------------------- #
def _validate_items(name: str, items: list, limit: int) -> str | None:
    if len(items) > limit:
        return f"{name} too many items (max {limit})"
    seen: set[str] = set()
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            return f"{name}[{index}] must be an object"
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id.strip():
            return f"{name}[{index}].id is required and must be a non-empty string"
        if len(item_id) > MAX_ID_CHARS:
            return f"{name}[{index}].id is too long (max {MAX_ID_CHARS})"
        if item_id in seen:
            return f"duplicate id in {name}: {item_id}"
        seen.add(item_id)
    return None


def save_data(user: dict[str, Any], payload: Any) -> dict[str, Any]:
    """Full-snapshot replace (``PUT /api/auth/data``) with strict validation."""
    if not isinstance(payload, dict):
        return _fail("request body must be a JSON object")

    plots = payload.get("plots", [])
    records = payload.get("records", [])
    activities = payload.get("activities", [])
    settings_value = payload.get("settings", {})
    voice_value = payload.get("voiceConfig", {})

    for name, value in (("plots", plots), ("records", records), ("activities", activities)):
        if not isinstance(value, list):
            return _fail(f"{name} must be an array")
    for name, value in (("settings", settings_value), ("voiceConfig", voice_value)):
        if not isinstance(value, dict):
            return _fail(f"{name} must be an object")

    for name, items, limit in (
        ("plots", plots, MAX_PLOTS),
        ("records", records, MAX_RECORDS),
        ("activities", activities, MAX_ACTIVITIES),
    ):
        error = _validate_items(name, items, limit)
        if error:
            return _fail(error)

    snapshot = {
        "plots": plots,
        "records": records,
        "activities": activities,
        "settings": settings_value,
        "voiceConfig": voice_value,
    }
    try:
        encoded = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (TypeError, ValueError):
        return _fail("data is not valid JSON")
    if len(encoded) > MAX_SNAPSHOT_BYTES:
        return _fail("data too large (max 4 MB JSON)")

    settings = config.get_settings()
    try:
        stamp = store.replace_user_data(
            settings.data_dir,
            int(user["id"]),
            plots,
            records,
            activities,
            settings_value,
            voice_value,
        )
    except Exception as exc:  # noqa: BLE001
        log.exception("data save failed")
        return _fail(f"storage error: {type(exc).__name__}")

    return {
        "ok": True,
        "updatedAt": stamp,
        "counts": {"plots": len(plots), "records": len(records), "activities": len(activities)},
    }


# --------------------------------------------------------------------------- #
# avatar
# --------------------------------------------------------------------------- #
def _sniff_image(raw: bytes) -> str | None:
    if raw[:3] == b"\xff\xd8\xff":
        return "JPEG"
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "PNG"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "WEBP"
    return None


def save_avatar(user: dict[str, Any], raw: bytes) -> dict[str, Any]:
    """Validate + store an uploaded avatar (``POST /api/auth/avatar``)."""
    if not raw:
        return _fail("empty image")
    if len(raw) > MAX_AVATAR_BYTES:
        return _fail(f"image too large (max {MAX_AVATAR_BYTES // 1024} KB)")
    sniffed = _sniff_image(raw)
    if sniffed is None:
        return _fail("image must be JPEG, PNG or WEBP")
    try:
        with Image.open(io.BytesIO(raw)) as im:
            fmt = str(im.format or "")
            width, height = im.size
            if width * height > MAX_AVATAR_PIXELS:
                return _fail("image dimensions are too large")
            im.verify()
        with Image.open(io.BytesIO(raw)) as im2:  # verify() leaves the image unusable
            im2.load()
    except Exception:  # noqa: BLE001 - malformed image data
        return _fail("invalid image data")
    if fmt not in AVATAR_FORMATS:
        return _fail("image must be JPEG, PNG or WEBP")

    ext, _media = AVATAR_FORMATS[fmt]
    uid = int(user["id"])
    settings = config.get_settings()
    data_dir = settings.data_dir
    try:
        store.save_avatar(data_dir, uid, raw, ext)
        url = f"/api/avatar/{uid}?v={int(time.time() * 1000)}"
        store.update_user(data_dir, uid, {"avatar": url})
        store.sync_profile(data_dir, uid, {"avatar": url})
    except Exception as exc:  # noqa: BLE001
        log.exception("avatar save failed")
        return _fail(f"storage error: {type(exc).__name__}")
    return {"ok": True, "avatar": url}


def get_avatar(uid: int) -> tuple[Path, str, str] | None:
    """Return ``(path, media_type, ext)`` for a public avatar file, or None."""
    try:
        settings = config.get_settings()
        found = store.find_avatar(settings.data_dir, int(uid))
    except Exception:  # noqa: BLE001
        return None
    if found is None:
        return None
    path, ext = found
    media = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}.get(ext, "application/octet-stream")
    return path, media, ext


# --------------------------------------------------------------------------- #
# logout
# --------------------------------------------------------------------------- #
def logout(user: dict[str, Any]) -> dict[str, Any]:
    """Stateless logout: the client drops the token; the server just acknowledges."""
    return {"ok": True}
