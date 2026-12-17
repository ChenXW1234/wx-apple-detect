"""AMap (高德地图) Web-service client for nearby apple-buyer POI search.

``GET /api/poi`` proxies ``/v3/place/around`` (around a plot coordinate) and the
optional ``/v3/geocode/regeo`` reverse-geocode fallback used when the QWeather
GeoAPI is not configured/unavailable.

Only the **Web服务 (Web Service)** key type works for these REST endpoints; a
JS/iOS/Android key returns ``status=0`` with ``infocode=10009``
``USERKEY_PLAT_NOMATCH`` (documented in ``docs/WEATHER_GEO.md`` §1).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Sequence

from . import env, http, status

SOURCE = "amap"
SOURCE_LABEL = "高德地图"

DEFAULT_KEYWORDS = "苹果收购 果品批发市场"
DEFAULT_RADIUS_M = 8000
MAX_RADIUS_M = 50000
DEFAULT_LIMIT = 20
MAX_LIMIT = 20

# AMap infocode -> human hint (kept short, never contains key material).
_AMAP_CODE_HINTS = {
    "10001": "invalid key",
    "10003": "daily quota exceeded",
    "10004": "requests too frequent",
    "10005": "IP whitelist restriction",
    "10006": "invalid signature",
    "10007": "unknown key type",
    "10008": "platform mismatch",
    "10009": "service platform mismatch - create a Web服务 (Web Service) key",
    "10010": "invalid IP",
    "10011": "invalid signature",
    "10012": "key quota exceeded",
    "10013": "invalid key platform",
    "10020": "too many requests",
    "10026": "request blocked",
    "10044": "daily quota exceeded",
}


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        return _text(value[0]) if value else ""
    return str(value).strip()


def _to_int(value: Any, default: int = 0) -> int:
    try:
        return int(round(float(value)))
    except (TypeError, ValueError):
        return default


def _split_location(value: Any) -> tuple[float | None, float | None]:
    """Parse an AMap ``"lon,lat"`` string into ``(lon, lat)``."""
    match = re.match(
        r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$",
        str(value or ""),
    )
    if not match:
        return None, None
    return float(match.group(1)), float(match.group(2))


def normalize_keywords(keywords: str | None) -> str:
    """Accept ``空格``/``，``/``、``/``|`` separated keywords; AMap uses ``|`` for OR."""
    text = (keywords or "").strip() or DEFAULT_KEYWORDS
    parts = [part for part in re.split(r"[\s,，、|;；/]+", text) if part]
    if not parts:
        return "|".join(DEFAULT_KEYWORDS.split())
    return "|".join(parts)


def map_tag(name: Any, qtype: Any = None) -> str:
    """Map POI name/type to ``苹果收购|批发市场|果品交易|合作社|其他``."""
    poi_name = _text(name)
    poi_type = _text(qtype)
    text = f"{poi_name} {poi_type}"
    if "合作社" in text:
        return "合作社"
    if "苹果" in poi_name or "收购" in poi_name or "果业" in poi_name:
        return "苹果收购"
    if "批发" in poi_name or "市场" in poi_name:
        return "批发市场"
    if "果品" in text or "水果" in text or "交易" in text:
        return "果品交易"
    return "其他"


def map_pois(pois: Sequence[dict[str, Any]], limit: int = DEFAULT_LIMIT) -> list[dict[str, Any]]:
    """Map AMap ``pois`` to the contract list, distance-ascending, ``quote=None``."""
    out: list[dict[str, Any]] = []
    for raw in pois:
        if not isinstance(raw, dict):
            continue
        lon, lat = _split_location(raw.get("location"))
        distance = _to_int(raw.get("distance"), -1)
        out.append(
            {
                "id": _text(raw.get("id")),
                "name": _text(raw.get("name")),
                "address": _text(raw.get("address")),
                "distanceM": max(0, distance),
                "tag": map_tag(raw.get("name"), raw.get("type")),
                "qtype": _text(raw.get("type")),
                "lat": lat,
                "lon": lon,
                "tel": _text(raw.get("tel")),
                # AMap has no apple purchase price; never fabricate one.
                "quote": None,
            }
        )
    out.sort(key=lambda item: item["distanceM"])
    return out[: max(0, limit)]


def map_regeo(data: dict[str, Any], lon: float, lat: float) -> dict[str, Any]:
    """Map ``/v3/geocode/regeo`` to the reverse-geocode ``city`` contract object."""
    regeocode = data.get("regeocode") or {}
    component = regeocode.get("addressComponent") or {}
    name = (
        _text(component.get("district"))
        or _text(component.get("city"))
        or _text(component.get("township"))
        or _text(component.get("province"))
    )
    return {
        "name": name,
        "adm1": _text(component.get("province")),
        "adm2": _text(component.get("city")) or _text(component.get("province")),
        "lat": round(float(lat), 6),
        "lon": round(float(lon), 6),
    }


@dataclass
class AmapResult:
    """One AMap call result with a contract-independent error summary."""

    ok: bool
    data: dict[str, Any] | None = None
    reason: str | None = None
    tag: int | None = None  # HTTP status or AMap infocode, for diagnostics


class AmapClient:
    """Stdlib client for the AMap Web-service REST API."""

    def __init__(self, settings: env.Settings) -> None:
        self.settings = settings
        self.timeout = settings.timeout

    @property
    def configured(self) -> bool:
        return bool(self.settings.amap_key)

    def _get(self, path: str, params: dict[str, Any]) -> AmapResult:
        if not self.settings.amap_key:
            return AmapResult(
                ok=False,
                reason="AMap key not configured (set AMAP_KEY in server/.env)",
            )
        query: dict[str, Any] = {"key": self.settings.amap_key, "output": "json"}
        query.update({key: value for key, value in params.items() if value is not None})
        url = f"https://{self.settings.amap_host}/{path.lstrip('/')}"
        result = http.get_json(url, params=query, timeout=self.timeout)
        # AMap echoes the ``key`` in some bodies/errors: never let it through.
        result.error = http.redact(result.error, (self.settings.amap_key,))

        if not result.ok:
            status.record_error("amap", http.summarize_failure(result))
            if result.status is not None and result.status >= 400:
                reason = f"Amap HTTP {result.status}"
                hint = _AMAP_CODE_HINTS.get(str(result.status), "")
                if hint:
                    reason = f"{reason}: {hint}"
            else:
                reason = f"Amap {result.error or 'request failed'}"
            return AmapResult(ok=False, reason=reason, tag=result.status)

        data = result.data
        if not isinstance(data, dict):
            status.record_error("amap", "unexpected JSON shape")
            return AmapResult(
                ok=False,
                reason="Amap unexpected JSON payload (expected an object)",
                tag=result.status,
            )

        if str(data.get("status")) != "1":
            info = _text(data.get("info"))
            infocode = _text(data.get("infocode"))
            hint = _AMAP_CODE_HINTS.get(infocode, "")
            summary = f"{info}({infocode})" if info and infocode else (info or "unknown error")
            reason = f"Amap {infocode}: {info}" if infocode else f"Amap error: {info or summary}"
            if hint:
                reason = f"{reason} - {hint}"
            status.record_error("amap", summary)
            tag = int(infocode) if infocode.isdigit() else result.status
            return AmapResult(ok=False, reason=reason, tag=tag)

        status.record_ok("amap")
        return AmapResult(ok=True, data=data, tag=result.status)

    def place_around(
        self,
        lon: float,
        lat: float,
        radius: int = DEFAULT_RADIUS_M,
        keywords: str | None = None,
        limit: int = DEFAULT_LIMIT,
    ) -> AmapResult:
        """Search nearby apple buyers / wholesale markets around ``lon,lat``."""
        params = {
            "location": f"{lon:.6f},{lat:.6f}",
            "radius": str(int(radius)),
            "keywords": normalize_keywords(keywords),
            "offset": str(int(limit)),
            "page": "1",
            "sortrule": "distance",
            "extensions": "base",
        }
        return self._get("/v3/place/around", params)

    def regeo(self, lon: float, lat: float) -> AmapResult:
        """Reverse geocode a coordinate (fallback when QWeather GeoAPI is down)."""
        return self._get(
            "/v3/geocode/regeo",
            {"location": f"{lon:.6f},{lat:.6f}", "extensions": "base"},
        )
