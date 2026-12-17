"""Aggregated weather / geo / POI service used by the FastAPI routes.

Responsibilities:

* fan out to QWeather / AMap through the stdlib clients;
* enforce the frozen JSON contract of ``docs/WEATHER_GEO.md`` §2;
* degrade gracefully: every upstream problem becomes ``{ok:false, source:
  "unavailable", reason, upstream?}`` with HTTP 200 -- never an exception/500;
* cache only **successful** payloads (weather 10 min / geo 1 h / POI 30 min) so
  that fixing a key takes effect immediately on the next request.
"""

from __future__ import annotations

import copy
import logging
import math
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Any

from . import amap, cache, env, qweather, status

log = logging.getLogger("apple.backend.integrations")

# Cache TTLs in seconds (contract §2.5).
TTL_WEATHER = 10 * 60
TTL_GEO = 60 * 60
TTL_POI = 30 * 60

DEFAULT_DAYS = 7
MAX_DAYS = 7
DEFAULT_POI_LIMIT = amap.DEFAULT_LIMIT
DEFAULT_POI_RADIUS = amap.DEFAULT_RADIUS_M
MAX_POI_RADIUS = amap.MAX_RADIUS_M

_cache = cache.TTLCache()


def reset_runtime() -> None:
    """Drop cached settings/upstream results and integration state (tests)."""
    env.reset_settings()
    status.reset()
    _cache.clear()


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _fail(reason: str, upstream: dict[str, Any] | None = None) -> dict[str, Any]:
    """Contract-shaped failure payload; always served with HTTP 200."""
    payload: dict[str, Any] = {"ok": False, "source": "unavailable", "reason": reason}
    if upstream:
        payload["upstream"] = upstream
    return payload


def _clamp_int(value: Any, low: int, high: int, default: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, parsed))


def _valid_coords(lon: Any, lat: Any) -> bool:
    try:
        lon_f, lat_f = float(lon), float(lat)
    except (TypeError, ValueError):
        return False
    return (
        math.isfinite(lon_f)
        and math.isfinite(lat_f)
        and -180.0 <= lon_f <= 180.0
        and -90.0 <= lat_f <= 90.0
    )


def _coord_key(lon: float, lat: float) -> tuple[str, str]:
    # ~100 m granularity is more than enough for a weather cache key.
    return f"{lon:.3f}", f"{lat:.3f}"


# --------------------------------------------------------------------------- #
# /api/weather
# --------------------------------------------------------------------------- #
def get_weather(
    lon: float,
    lat: float,
    days: int = DEFAULT_DAYS,
    city: str | None = None,
) -> dict[str, Any]:
    """Aggregate ``/api/weather`` (cached for 10 minutes per coordinate)."""
    days = _clamp_int(days, 1, MAX_DAYS, DEFAULT_DAYS)
    if not _valid_coords(lon, lat):
        return _fail("lon/lat must be finite decimal degrees (lon -180..180, lat -90..90)")
    lon_f, lat_f = float(lon), float(lat)
    lon_key, lat_key = _coord_key(lon_f, lat_f)
    key = _cache.make_key("weather", lon_key, lat_key, days, (city or "").strip())
    hit, value = _cache.get(key)
    if hit:
        return copy.deepcopy(value)
    payload = _build_weather(lon_f, lat_f, days, city)
    if payload.get("ok"):
        _cache.set(key, payload, TTL_WEATHER)
    return payload


def _build_weather(lon: float, lat: float, days: int, city: str | None) -> dict[str, Any]:
    settings = env.get_settings()
    client = qweather.QWeatherClient(settings)
    if not client.configured:
        return _fail("QWeather key not configured (set QWEATHER_KEY in server/.env)")

    location_param = f"{lon:.2f},{lat:.2f}"
    upstream: dict[str, Any] = {}

    # Optional GeoAPI reverse lookup: display name/city/adcode for the payload.
    geo_raw: dict[str, Any] | None = None
    geo_result = client.city_lookup(location_param, number=1)
    upstream["geo"] = geo_result.tag
    if geo_result.ok and isinstance(geo_result.data, dict):
        locations = geo_result.data.get("location")
        if isinstance(locations, list) and locations and isinstance(locations[0], dict):
            geo_raw = locations[0]

    now_result = client.now(location_param)
    upstream["now"] = now_result.tag
    if not now_result.ok:
        return _fail(now_result.reason or "QWeather current weather unavailable", upstream)
    now_raw = (now_result.data or {}).get("now")
    if not isinstance(now_raw, dict) or not now_raw:
        return _fail("QWeather current weather: empty payload", upstream)

    # The remaining endpoints are optional in parallel: one slow call must not
    # multiply the request latency by five.
    with ThreadPoolExecutor(max_workers=5) as pool:
        futures = {
            "daily": pool.submit(client.daily, location_param, days),
            "hourly": pool.submit(client.hourly, location_param),
            "warning": pool.submit(client.warning, location_param),
            "minutely": pool.submit(client.minutely, location_param),
            "astronomy": pool.submit(client.astronomy, location_param),
        }
        results: dict[str, qweather.QWeatherResult] = {}
        for name, future in futures.items():
            try:
                results[name] = future.result()
            except Exception as exc:  # noqa: BLE001 - worker bug must degrade, not 500
                log.warning("qweather %s worker failed: %s", name, type(exc).__name__)
                results[name] = qweather.QWeatherResult(ok=False, reason="request worker failed")
            upstream[name] = results[name].tag

    daily_result = results["daily"]
    if not daily_result.ok:
        return _fail(daily_result.reason or "QWeather daily forecast unavailable", upstream)
    raw_daily = (daily_result.data or {}).get("daily")
    if not isinstance(raw_daily, list) or not raw_daily:
        return _fail("QWeather daily forecast: empty payload", upstream)
    raw_daily_items = [item for item in raw_daily if isinstance(item, dict)]
    daily = qweather.map_daily(raw_daily_items, days)
    if not daily:
        return _fail("QWeather daily forecast: no usable entries", upstream)

    degraded: list[str] = []

    hourly: list[dict[str, Any]] = []
    hourly_result = results["hourly"]
    if hourly_result.ok and isinstance((hourly_result.data or {}).get("hourly"), list):
        hourly = qweather.map_hourly((hourly_result.data or {}).get("hourly") or [])
    else:
        degraded.append("hourly")

    minutely: dict[str, Any]
    minutely_result = results["minutely"]
    if minutely_result.ok and isinstance(minutely_result.data, dict):
        minutely = qweather.map_minutely(minutely_result.data)
    else:
        minutely = {"summary": "暂无分钟级降水数据", "updateTime": "", "precip": []}
        degraded.append("minutely")

    alerts: list[dict[str, Any]] = []
    warning_result = results["warning"]
    if warning_result.ok and isinstance((warning_result.data or {}).get("warning"), list):
        alerts = qweather.map_alerts(
            [item for item in (warning_result.data or {}).get("warning") or [] if isinstance(item, dict)]
        )
    else:
        degraded.append("alerts")

    astronomy_result = results["astronomy"]
    astronomy = qweather.map_astronomy(
        astronomy_result.data if (astronomy_result.ok and isinstance(astronomy_result.data, dict)) else {},
        fallback_daily_raw=raw_daily_items[0] if raw_daily_items else None,
    )
    if not astronomy_result.ok:
        degraded.append("astronomy")

    now = qweather.map_now(now_raw)
    payload: dict[str, Any] = {
        "ok": True,
        "source": qweather.SOURCE,
        "sourceLabel": qweather.SOURCE_LABEL,
        "updatedAt": now.get("obsTime") or "",
        "location": _location_payload(lon, lat, city, geo_raw),
        "now": now,
        "daily": daily,
        "hourly": hourly,
        "minutely": minutely,
        "astronomy": astronomy,
        "alerts": alerts,
    }
    if degraded:
        payload["degraded"] = degraded
    return payload


def _location_payload(
    lon: float,
    lat: float,
    city: str | None,
    geo_raw: dict[str, Any] | None,
) -> dict[str, Any]:
    city_name = (city or "").strip()
    name = ""
    adcode = ""
    if geo_raw:
        name = str(geo_raw.get("name") or "")
        city_name = city_name or str(geo_raw.get("adm2") or "")
        adcode = str(geo_raw.get("id") or "")
    if not name:
        name = city_name or f"{lat:.2f},{lon:.2f}"
    return {
        "name": name,
        "lat": round(float(lat), 4),
        "lon": round(float(lon), 4),
        "city": city_name,
        "adcode": adcode,
    }


# --------------------------------------------------------------------------- #
# /api/weather/geo
# --------------------------------------------------------------------------- #
def get_geo(
    q: str | None = None,
    lon: float | None = None,
    lat: float | None = None,
) -> dict[str, Any]:
    """City search (``q``) or reverse geocoding (``lon``/``lat``), cached for 1 h."""
    query = (q or "").strip()
    if query:
        key = _cache.make_key("geo", "search", query.lower())
        hit, value = _cache.get(key)
        if hit:
            return copy.deepcopy(value)
        payload = _build_city_search(query)
        if payload.get("ok"):
            _cache.set(key, payload, TTL_GEO)
        return payload

    if lon is None or lat is None:
        return _fail("provide q=<city name> or lon=&lat=")
    if not _valid_coords(lon, lat):
        return _fail("lon/lat must be finite decimal degrees (lon -180..180, lat -90..90)")
    lon_f, lat_f = float(lon), float(lat)
    lon_key, lat_key = _coord_key(lon_f, lat_f)
    key = _cache.make_key("geo", "reverse", lon_key, lat_key)
    hit, value = _cache.get(key)
    if hit:
        return copy.deepcopy(value)
    payload = _build_reverse_geo(lon_f, lat_f)
    if payload.get("ok"):
        _cache.set(key, payload, TTL_GEO)
    return payload


def _build_city_search(query: str) -> dict[str, Any]:
    client = qweather.QWeatherClient(env.get_settings())
    if not client.configured:
        return _fail("QWeather key not configured (set QWEATHER_KEY in server/.env)")
    result = client.city_lookup(query, number=10)
    if not result.ok:
        return _fail(result.reason or "QWeather GeoAPI unavailable", {"geo": result.tag})
    locations = (result.data or {}).get("location")
    if not isinstance(locations, list):
        return _fail("QWeather GeoAPI: unexpected payload", {"geo": result.tag})
    cities = [qweather.map_city(item) for item in locations if isinstance(item, dict)]
    return {"ok": True, "source": qweather.SOURCE, "cities": cities}


def _build_reverse_geo(lon: float, lat: float) -> dict[str, Any]:
    settings = env.get_settings()
    upstream: dict[str, Any] = {}
    reason = ""

    client = qweather.QWeatherClient(settings)
    if client.configured:
        result = client.city_lookup(f"{lon:.2f},{lat:.2f}", number=1)
        upstream["geo"] = result.tag
        if result.ok:
            locations = (result.data or {}).get("location")
            if isinstance(locations, list) and locations and isinstance(locations[0], dict):
                return {
                    "ok": True,
                    "source": qweather.SOURCE,
                    "city": qweather.map_city_point(locations[0]),
                }
            reason = "QWeather GeoAPI returned no city for these coordinates"
        else:
            reason = result.reason or "QWeather GeoAPI unavailable"
    else:
        reason = "QWeather key not configured (set QWEATHER_KEY in server/.env)"

    # Optional AMap regeo fallback (documented in docs/WEATHER_GEO.md §2.2).
    amap_client = amap.AmapClient(settings)
    if amap_client.configured:
        fallback = amap_client.regeo(lon, lat)
        upstream["regeo"] = fallback.tag
        if fallback.ok and isinstance(fallback.data, dict):
            return {
                "ok": True,
                "source": amap.SOURCE,
                "city": amap.map_regeo(fallback.data, lon, lat),
            }
        return _fail(f"{reason}; Amap regeo fallback failed: {fallback.reason}", upstream)

    return _fail(reason, upstream)


# --------------------------------------------------------------------------- #
# /api/poi
# --------------------------------------------------------------------------- #
def get_poi(
    lon: float,
    lat: float,
    radius: int = DEFAULT_POI_RADIUS,
    keywords: str | None = None,
    limit: int = DEFAULT_POI_LIMIT,
) -> dict[str, Any]:
    """Nearby apple buyers/wholesale markets (cached for 30 minutes)."""
    if not _valid_coords(lon, lat):
        return _fail("lon/lat must be finite decimal degrees (lon -180..180, lat -90..90)")
    lon_f, lat_f = float(lon), float(lat)
    radius_value = _clamp_int(radius, 500, MAX_POI_RADIUS, DEFAULT_POI_RADIUS)
    limit_value = _clamp_int(limit, 1, amap.MAX_LIMIT, DEFAULT_POI_LIMIT)
    keyword_value = (keywords or "").strip() or amap.DEFAULT_KEYWORDS
    lon_key, lat_key = _coord_key(lon_f, lat_f)
    key = _cache.make_key("poi", lon_key, lat_key, radius_value, limit_value, keyword_value)
    hit, value = _cache.get(key)
    if hit:
        return copy.deepcopy(value)
    payload = _build_poi(lon_f, lat_f, radius_value, keyword_value, limit_value)
    if payload.get("ok"):
        _cache.set(key, payload, TTL_POI)
    return payload


def _build_poi(
    lon: float,
    lat: float,
    radius: int,
    keywords: str,
    limit: int,
) -> dict[str, Any]:
    client = amap.AmapClient(env.get_settings())
    if not client.configured:
        return _fail("AMap key not configured (set AMAP_KEY in server/.env)")
    result = client.place_around(lon, lat, radius, keywords, limit)
    if not result.ok:
        return _fail(result.reason or "AMap place/around unavailable", {"poi": result.tag})
    raw_pois = (result.data or {}).get("pois")
    if not isinstance(raw_pois, list):
        return _fail("AMap place/around: unexpected payload", {"poi": result.tag})
    pois = amap.map_pois([item for item in raw_pois if isinstance(item, dict)], limit)
    return {
        "ok": True,
        "source": amap.SOURCE,
        "sourceLabel": amap.SOURCE_LABEL,
        "center": {"lon": round(lon, 6), "lat": round(lat, 6)},
        "pois": pois,
    }


# --------------------------------------------------------------------------- #
# /api/integrations (+ /api/health summary)
# --------------------------------------------------------------------------- #
def integrations_snapshot() -> dict[str, Any]:
    """Configured flags + last upstream error per integration (no network I/O)."""
    settings = env.get_settings()
    status.ensure("qweather", settings.qweather_configured, host=settings.qweather_host)
    status.ensure("amap", settings.amap_configured, host=settings.amap_host)
    return {"integrations": status.snapshot(), "checkedAt": _now_iso()}


def get_integrations() -> dict[str, Any]:
    """``GET /api/integrations`` contract payload."""
    snapshot = integrations_snapshot()
    return {
        "ok": True,
        "integrations": snapshot["integrations"],
        "checkedAt": snapshot["checkedAt"],
    }
