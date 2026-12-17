"""Environment / ``server/.env`` loading for external integrations.

The two upstream services (和风天气 / 高德地图) are enabled only when their key is
present in the process environment **or** in ``server/.env``.  Keys live on the
backend only and are never returned by the HTTP API nor written to logs.

Reading the file is side-effect free: values from ``server/.env`` are parsed into
a mapping, existing process environment variables always win and are never
overwritten.  Nothing here performs network I/O.
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from pathlib import Path

# ``server/integrations/env.py`` -> ``server/``
SERVER_DIR = Path(__file__).resolve().parents[1]
DEFAULT_ENV_PATH = SERVER_DIR / ".env"

DEFAULT_QWEATHER_HOST = "devapi.qweather.com"
DEFAULT_QWEATHER_GEO_HOST = "geoapi.qweather.com"
DEFAULT_AMAP_HOST = "restapi.amap.com"
DEFAULT_TIMEOUT = 8.0


def parse_env_text(text: str) -> dict[str, str]:
    """Parse ``KEY=VALUE`` lines (``#`` comments, optional quotes / ``export``)."""
    values: dict[str, str] = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if key:
            values[key] = value
    return values


def read_env_file(path: str | Path | None = None) -> dict[str, str]:
    """Read an env file, returning ``{}`` for a missing/unreadable file."""
    if path is None:
        return {}
    env_path = Path(path)
    try:
        if not env_path.is_file():
            return {}
        return parse_env_text(env_path.read_text(encoding="utf-8-sig", errors="replace"))
    except OSError:
        return {}


def _clean_host(value: str | None, default: str) -> str:
    host = (value or "").strip()
    for scheme in ("https://", "http://"):
        if host.lower().startswith(scheme):
            host = host[len(scheme) :]
    host = host.strip().strip("/")
    return host or default


def _clean_key(value: str | None) -> str | None:
    key = (value or "").strip()
    return key or None


def _parse_timeout(value: str | None) -> float:
    try:
        timeout = float(value) if value not in (None, "") else DEFAULT_TIMEOUT
    except (TypeError, ValueError):
        timeout = DEFAULT_TIMEOUT
    # Keep a sane range: too small breaks HTTPS handshakes, too large hangs the app.
    return min(60.0, max(1.0, timeout))


@dataclass(frozen=True)
class Settings:
    """Resolved integration configuration (never contains log-friendly secrets)."""

    qweather_key: str | None
    qweather_host: str
    qweather_geo_host: str
    amap_key: str | None
    amap_host: str
    timeout: float
    env_path: str

    @property
    def qweather_configured(self) -> bool:
        return bool(self.qweather_key)

    @property
    def amap_configured(self) -> bool:
        return bool(self.amap_key)

    def describe(self) -> dict[str, object]:
        """Safe diagnostic view: configuration flags only, no key material."""
        return {
            "envPath": self.env_path,
            "qweather": {
                "configured": self.qweather_configured,
                "host": self.qweather_host,
                "geoHost": self.qweather_geo_host,
            },
            "amap": {"configured": self.amap_configured, "host": self.amap_host},
            "timeout": self.timeout,
        }


def load_settings(env_path: str | Path | None = None) -> Settings:
    """Build :class:`Settings` from the process env, falling back to ``.env``.

    ``APPLE_ENV_FILE`` can point at an alternative env file (used by tests).
    Process environment variables always take precedence over file values.
    """
    configured_path = env_path or os.environ.get("APPLE_ENV_FILE")
    path = Path(configured_path) if configured_path else DEFAULT_ENV_PATH
    file_values = read_env_file(path)

    def value(name: str, default: str | None = None) -> str | None:
        env_value = os.environ.get(name)
        if env_value not in (None, ""):
            return env_value
        file_value = file_values.get(name)
        if file_value not in (None, ""):
            return file_value
        return default

    weather_host = _clean_host(value("QWEATHER_HOST"), DEFAULT_QWEATHER_HOST)
    # 2024+ QWeather consoles hand out one per-project API Host that also serves
    # GeoAPI (/geo/v2/city/lookup), so follow it unless a geo host was set.
    if weather_host.lower().endswith("qweatherapi.com"):
        default_geo_host = weather_host
    else:
        default_geo_host = DEFAULT_QWEATHER_GEO_HOST

    return Settings(
        qweather_key=_clean_key(value("QWEATHER_KEY")),
        qweather_host=weather_host,
        qweather_geo_host=_clean_host(value("QWEATHER_GEO_HOST"), default_geo_host),
        amap_key=_clean_key(value("AMAP_KEY")),
        amap_host=_clean_host(value("AMAP_HOST"), DEFAULT_AMAP_HOST),
        timeout=_parse_timeout(value("HTTP_TIMEOUT")),
        env_path=str(path),
    )


_settings_lock = threading.Lock()
_cached_settings: Settings | None = None


def get_settings() -> Settings:
    """Cached settings, loaded lazily on first use (no import-time file reads)."""
    global _cached_settings
    with _settings_lock:
        if _cached_settings is None:
            _cached_settings = load_settings()
        return _cached_settings


def reset_settings() -> None:
    """Drop the cache so the next :func:`get_settings` re-reads env/``.env``."""
    global _cached_settings
    with _settings_lock:
        _cached_settings = None


def key_hint(key: str | None) -> str:
    """Return a short, non-reversible hint about a key for diagnostics/logs."""
    if not key:
        return "not set"
    return f"set({len(key)} chars)"
