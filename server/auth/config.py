"""Configuration for accounts / auth (lazy, env + ``server/.env``).

Secrets (``WECHAT_SECRET``, ``AUTH_SECRET``) are only ever read here and are
never returned by the API or written to logs.  Process environment variables win
over ``server/.env``; ``APPLE_ENV_FILE`` can point at an alternative env file
(tests).  Nothing is read at import time.
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from pathlib import Path

from integrations import env as integration_env

SERVER_DIR = Path(__file__).resolve().parents[1]
DEFAULT_DATA_DIR = SERVER_DIR / "data"
TOKEN_TTL_DAYS = 30
DEFAULT_WECHAT_API_BASE = "https://api.weixin.qq.com"
DEFAULT_WECHAT_TIMEOUT = 8.0

VALID_AUTH_MODES = ("auto", "dev", "wechat")


@dataclass(frozen=True)
class AuthSettings:
    data_dir: Path
    auth_mode: str  # auto | dev | wechat (as configured)
    wechat_appid: str
    wechat_secret: str
    wechat_api_base: str
    auth_secret: str  # empty => generate + persist to <data_dir>/.auth_secret
    timeout: float
    env_path: str

    @property
    def wechat_configured(self) -> bool:
        return bool(self.wechat_appid and self.wechat_secret)

    @property
    def login_mode(self) -> str:
        """Effective login mode for the next login attempt (``wechat`` | ``dev``)."""
        if self.auth_mode == "dev":
            return "dev"
        if self.auth_mode == "wechat":
            return "wechat"
        return "wechat" if self.wechat_configured else "dev"

    def describe(self) -> dict:
        """Safe diagnostic view: no appid/secret values."""
        return {
            "auth_mode": self.auth_mode,
            "login_mode": self.login_mode,
            "wechat_configured": self.wechat_configured,
            "data_dir": str(self.data_dir),
            "env_path": self.env_path,
        }


def _resolve_data_dir(value: str | None) -> Path:
    raw = (value or "").strip()
    if not raw:
        return DEFAULT_DATA_DIR
    path = Path(raw)
    if not path.is_absolute():
        path = SERVER_DIR / path
    return path


def load_settings(env_path: str | Path | None = None) -> AuthSettings:
    configured_path = env_path or os.environ.get("APPLE_ENV_FILE")
    path = Path(configured_path) if configured_path else integration_env.DEFAULT_ENV_PATH
    file_values = integration_env.read_env_file(path)

    def value(name: str) -> str | None:
        env_value = os.environ.get(name)
        if env_value not in (None, ""):
            return env_value
        file_value = file_values.get(name)
        if file_value not in (None, ""):
            return file_value
        return None

    mode_raw = (value("AUTH_MODE") or "auto").strip().lower()
    auth_mode = mode_raw if mode_raw in VALID_AUTH_MODES else "auto"

    api_base = (value("WECHAT_API_BASE") or DEFAULT_WECHAT_API_BASE).strip().rstrip("/")
    if not api_base.startswith(("http://", "https://")):
        api_base = DEFAULT_WECHAT_API_BASE

    try:
        timeout = float(value("HTTP_TIMEOUT") or DEFAULT_WECHAT_TIMEOUT)
    except ValueError:
        timeout = DEFAULT_WECHAT_TIMEOUT
    timeout = min(30.0, max(1.0, timeout))

    return AuthSettings(
        data_dir=_resolve_data_dir(value("APPLE_DATA_DIR")),
        auth_mode=auth_mode,
        wechat_appid=(value("WECHAT_APPID") or "").strip(),
        wechat_secret=(value("WECHAT_SECRET") or "").strip(),
        wechat_api_base=api_base,
        auth_secret=(value("AUTH_SECRET") or "").strip(),
        timeout=timeout,
        env_path=str(path),
    )


_lock = threading.Lock()
_cached: AuthSettings | None = None


def get_settings() -> AuthSettings:
    """Cached settings, loaded lazily on first use."""
    global _cached
    with _lock:
        if _cached is None:
            _cached = load_settings()
        return _cached


def reset_settings() -> None:
    """Drop the cache so the next call re-reads env / ``.env``."""
    global _cached
    with _lock:
        _cached = None
