"""QWeather (和风天气) v7 + GeoAPI client and contract mappers.

Endpoints used (``docs/WEATHER_GEO.md`` §2.1/§2.2):

* ``/v7/weather/now``         current conditions
* ``/v7/weather/7d``          daily forecast (incl. sunrise/sunset/uvIndex)
* ``/v7/weather/24h``         hourly forecast (incl. ``pop`` precipitation probability)
* ``/v7/warning/now``         weather warnings (frost / rain / wind / snow)
* ``/v7/minutely/5m``         5-minute precipitation for the next two hours
* ``/v7/astronomy/sun``       sunrise / sunset / moon phase
* GeoAPI ``/v2/city/lookup``  city search **and** reverse geocoding

All field mapping into the frozen mini-program contract lives in the ``map_*``
functions below so they can be unit-tested without any network access.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Sequence

from . import env, http, status

SOURCE = "qweather"
SOURCE_LABEL = "和风天气"

# --------------------------------------------------------------------------- #
# Weather icon codes -> the icon keys already used by the mini program:
# sunny/cloudy/overcast/light-rain/rain/heavy-rain/thunder/snow/sleet/windy/fog
# --------------------------------------------------------------------------- #
def _icon_by_code(code: int) -> str:
    """Map a QWeather numeric icon code (https://dev.qweather.com/docs/resource/icons/)."""
    if code == 100 or code == 150:
        return "sunny"
    if code in (101, 102, 103, 151, 152, 153):
        return "cloudy"
    if code in (104, 154):
        return "overcast"
    if 300 <= code <= 399:  # rain family
        if code in (302, 303):
            return "thunder"
        if code == 313:  # 冻雨 (freezing rain)
            return "sleet"
        if code in (300, 305, 309, 350, 351, 399):
            return "light-rain"
        if code in (306, 314, 315, 316, 317, 318):
            return "rain"
        if code in (307, 308, 310, 311, 312):
            return "heavy-rain"
        return "rain"
    if 400 <= code <= 499:  # snow family
        if code in (404, 405, 406, 456, 457):
            return "sleet"
        return "snow"
    if 500 <= code <= 515:  # fog / haze / sand
        if code in (503, 504, 507, 508):
            return "windy"
        return "fog"
    if code == 900:
        return "sunny"
    if code == 901:
        return "cloudy"
    return "cloudy"


# Text hints used when only ``text``/``textDay`` is available (icon missing).
_ICON_TEXT_HINTS: tuple[tuple[str, str], ...] = (
    ("晴间多云", "cloudy"),
    ("雷阵雨", "thunder"),
    ("雷", "thunder"),
    ("暴雨", "heavy-rain"),
    ("大雨", "heavy-rain"),
    ("中雨", "rain"),
    ("小雨", "light-rain"),
    ("阵雨", "light-rain"),
    ("毛毛雨", "light-rain"),
    ("冻雨", "sleet"),
    ("雨夹雪", "sleet"),
    ("雨", "rain"),
    ("暴雪", "snow"),
    ("大雪", "snow"),
    ("中雪", "snow"),
    ("小雪", "snow"),
    ("阵雪", "snow"),
    ("雪", "snow"),
    ("沙尘", "windy"),
    ("浮尘", "fog"),
    ("扬沙", "windy"),
    ("雾", "fog"),
    ("霾", "fog"),
    ("大风", "windy"),
    ("风", "windy"),
    ("阴", "overcast"),
    ("多云", "cloudy"),
    ("晴", "sunny"),
)


def map_icon(value: Any) -> str:
    """Map a QWeather icon code (numeric string) or Chinese text to a frontend key."""
    text = str(value or "").strip()
    if not text:
        return "cloudy"
    if text.isdigit():
        return _icon_by_code(int(text))
    for hint, icon in _ICON_TEXT_HINTS:
        if hint in text:
            return icon
    return "cloudy"


# --------------------------------------------------------------------------- #
# Alert classification / level mapping
# --------------------------------------------------------------------------- #
_ALERT_TYPE_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "frost",
        ("霜冻", "防霜", "霜", "寒潮", "低温", "寒冷", "冰冻", "冻害", "冻雨", "严寒"),
    ),
    (
        "wind",
        ("大风", "台风", "沙尘", "龙卷", "风暴", "飑", "强对流"),
    ),
    (
        "snow",
        ("暴雪", "大雪", "中雪", "小雪", "降雪", "积雪", "道路结冰", "冰雪", "雪灾", "结冰"),
    ),
    (
        "rain",
        ("暴雨", "大雨", "中雨", "小雨", "降雨", "降水", "洪水", "渍涝", "雷电", "雷暴", "冰雹", "内涝"),
    ),
)

_LEVEL_BY_COLOR = {
    "blue": "提示",
    "yellow": "注意",
    "orange": "预警",
    "red": "红色预警",
}
_LEVEL_BY_SEVERITY = {
    "minor": "提示",
    "moderate": "注意",
    "severe": "预警",
    "extreme": "红色预警",
}
_LEVEL_BY_CN = {
    "蓝色": "提示",
    "黄色": "注意",
    "橙色": "预警",
    "红色": "红色预警",
    "白色": "提示",
}


def _classify_text(text: Any) -> str | None:
    value = str(text or "")
    if not value:
        return None
    for alert_type, keywords in _ALERT_TYPE_RULES:
        if any(keyword in value for keyword in keywords):
            return alert_type
    return None


def classify_alert_type(type_name: Any = None, title: Any = None, text: Any = None) -> str:
    """Classify a warning as ``frost|rain|wind|snow|other`` (typeName first)."""
    for candidate in (type_name, title, text):
        alert_type = _classify_text(candidate)
        if alert_type:
            return alert_type
    return "other"


def map_alert_level(
    severity_color: Any = None,
    severity: Any = None,
    level: Any = None,
) -> str:
    """Map upstream ``severityColor``/``severity``/Chinese ``level`` to 提示|注意|预警|红色预警."""
    for value in (severity_color, severity, level):
        raw = str(value or "").strip()
        if not raw:
            continue
        if raw in _LEVEL_BY_CN:
            return _LEVEL_BY_CN[raw]
        lowered = raw.lower()
        if lowered in _LEVEL_BY_COLOR:
            return _LEVEL_BY_COLOR[lowered]
        if lowered in _LEVEL_BY_SEVERITY:
            return _LEVEL_BY_SEVERITY[lowered]
    return "预警"


# --------------------------------------------------------------------------- #
# Time / number helpers (defensive: upstream values are strings and may be empty)
# --------------------------------------------------------------------------- #
_WEEKDAYS = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")
_DT_PATTERN = re.compile(r"(\d{2})-(\d{2})[T ](\d{2}):(\d{2})")


def _parse_dt(value: Any) -> datetime | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    candidates = (text, text.replace("Z", "+00:00"))
    for candidate in candidates:
        try:
            return datetime.fromisoformat(candidate)
        except ValueError:
            continue
    match = _DT_PATTERN.search(text)
    if match:
        month, day, hour, minute = (int(part) for part in match.groups())
        try:
            return datetime(2000, month, day, hour, minute)
        except ValueError:
            return None
    return None


def format_mmdd_hhmm(value: Any) -> str:
    """``2026-12-14T16:20+08:00`` -> ``12-14 16:20``."""
    parsed = _parse_dt(value)
    if parsed is not None:
        return parsed.strftime("%m-%d %H:%M")
    text = str(value or "").strip()
    return text[:16]


def format_hm(value: Any) -> str:
    """``07:05`` / ISO datetime -> ``HH:MM``."""
    text = str(value or "").strip()
    match = re.search(r"(\d{1,2}):(\d{2})", text)
    if match:
        return f"{int(match.group(1)):02d}:{match.group(2)}"
    return text[:5]


def _date_mmdd(value: Any) -> str:
    parsed = _parse_dt(value)
    if parsed is not None:
        return parsed.strftime("%m-%d")
    match = re.search(r"(\d{2})-(\d{2})", str(value or ""))
    return f"{match.group(1)}-{match.group(2)}" if match else ""


def weekday_label(date_text: Any) -> str:
    text = str(date_text or "")
    try:
        parsed = datetime.strptime(text[:10], "%Y-%m-%d").date()
    except ValueError:
        return ""
    return _WEEKDAYS[parsed.weekday()]


def _date_label(index: int, date_text: Any = None) -> str:
    if index == 0:
        return "今天"
    if index == 1:
        return "明天"
    if index == 2:
        return "后天"
    return weekday_label(date_text)


def _relative_day_label(value: Any, today: date | None = None) -> str:
    parsed = _parse_dt(value)
    if parsed is None or today is None:
        return ""
    delta = (parsed.date() - today).days
    if delta == 0:
        return "今天"
    if delta == 1:
        return "明天"
    if delta == 2:
        return "后天"
    return _WEEKDAYS[parsed.date().weekday()]


def _to_int(value: Any, default: int = 0) -> int:
    try:
        return int(round(float(value)))
    except (TypeError, ValueError):
        return default


def _to_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        return _text(value[0]) if value else ""
    return str(value).strip()


# --------------------------------------------------------------------------- #
# Derived agronomy fields
# --------------------------------------------------------------------------- #
_RAIN_PROB_BY_ICON = {
    "sunny": 0,
    "cloudy": 20,
    "overcast": 35,
    "light-rain": 70,
    "rain": 80,
    "heavy-rain": 90,
    "thunder": 90,
    "snow": 75,
    "sleet": 75,
    "windy": 10,
    "fog": 10,
}


def rain_prob(icon: str, precip_mm: float = 0.0) -> int:
    """Derive a daily rain probability (QWeather's 7d payload has no ``pop``)."""
    probability = _RAIN_PROB_BY_ICON.get(icon, 20)
    if precip_mm and precip_mm > 0:
        probability = max(probability, 80)
    return max(0, min(100, int(probability)))


def frost_risk(temp_min: Any, text: str = "") -> bool:
    """True when the night minimum can damage apple buds/fruit (or frost is forecast)."""
    if any(keyword in str(text or "") for keyword in ("霜", "冰冻", "冻害", "冻雨")):
        return True
    return _to_int(temp_min, 99) <= 2


# --------------------------------------------------------------------------- #
# Contract mappers
# --------------------------------------------------------------------------- #
def map_now(raw: dict[str, Any]) -> dict[str, Any]:
    """Map ``/v7/weather/now`` ``now`` object to ``Weather.now``."""
    return {
        "temp": _to_int(raw.get("temp")),
        "feelsLike": _to_int(raw.get("feelsLike")),
        "text": _text(raw.get("text")),
        "icon": map_icon(raw.get("icon") or raw.get("text")),
        "humidity": _to_int(raw.get("humidity")),
        "precip": _to_float(raw.get("precip")),
        "pressure": _to_int(raw.get("pressure")),
        "vis": _to_int(raw.get("vis")),
        "windDir": _text(raw.get("windDir")),
        "windLevel": _to_int(raw.get("windScale")),
        "windSpeed": _to_int(raw.get("windSpeed")),
        "obsTime": format_mmdd_hhmm(raw.get("obsTime")),
    }


def map_daily(items: Sequence[dict[str, Any]], days: int = 7) -> list[dict[str, Any]]:
    """Map ``/v7/weather/7d`` ``daily`` array to ``Weather.daily``."""
    out: list[dict[str, Any]] = []
    for index, raw in enumerate(items[: max(1, days)]):
        if not isinstance(raw, dict):
            continue
        date_text = _text(raw.get("fxDate"))
        icon = map_icon(raw.get("iconDay") or raw.get("icon") or raw.get("textDay"))
        rain_mm = _to_float(raw.get("precip"))
        text = _text(raw.get("textDay"))
        out.append(
            {
                "date": date_text,
                "weekday": weekday_label(date_text),
                "dateLabel": _date_label(index, date_text),
                "text": text,
                "icon": icon,
                "tempMin": _to_int(raw.get("tempMin")),
                "tempMax": _to_int(raw.get("tempMax")),
                "rainProb": rain_prob(icon, rain_mm),
                "rainMm": rain_mm,
                "windDir": _text(raw.get("windDirDay")),
                "windLevel": _to_int(raw.get("windScaleDay")),
                "sunrise": format_hm(raw.get("sunrise")),
                "sunset": format_hm(raw.get("sunset")),
                "uvIndex": _to_int(raw.get("uvIndex")),
                "frostRisk": frost_risk(raw.get("tempMin"), text),
            }
        )
    return out


def map_hourly(
    items: Sequence[dict[str, Any]],
    limit: int = 24,
    today: date | None = None,
) -> list[dict[str, Any]]:
    """Map ``/v7/weather/24h`` ``hourly`` array to ``Weather.hourly``."""
    day = today or date.today()
    out: list[dict[str, Any]] = []
    for raw in items[: max(1, limit)]:
        if not isinstance(raw, dict):
            continue
        icon = map_icon(raw.get("icon") or raw.get("text"))
        precip = _to_float(raw.get("precip"))
        pop = _to_int(raw.get("pop"), -1)
        out.append(
            {
                "time": format_hm(raw.get("fxTime")),
                "dateLabel": _relative_day_label(raw.get("fxTime"), day),
                "temp": _to_int(raw.get("temp")),
                "text": _text(raw.get("text")),
                "icon": icon,
                "rainProb": pop if pop >= 0 else rain_prob(icon, precip),
                "precip": precip,
                "windDir": _text(raw.get("windDir")),
                "windLevel": _to_int(raw.get("windScale")),
            }
        )
    return out


def map_minutely(data: dict[str, Any], max_points: int = 24) -> dict[str, Any]:
    """Map ``/v7/minutely/5m`` to ``Weather.minutely``."""
    points = data.get("minutely") or []
    precip = [
        _to_float(point.get("precip"))
        for point in points
        if isinstance(point, dict)
    ]
    return {
        "summary": _text(data.get("summary")),
        "updateTime": format_mmdd_hhmm(data.get("updateTime")),
        "precip": precip[:max_points],
    }


def map_astronomy(
    data: dict[str, Any],
    fallback_daily_raw: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Map ``/v7/astronomy/sun``; falls back to the 7d daily sunrise/sunset."""
    fallback = fallback_daily_raw or {}
    sunrise = format_hm(data.get("sunrise")) or format_hm(fallback.get("sunrise"))
    sunset = format_hm(data.get("sunset")) or format_hm(fallback.get("sunset"))
    moon = data.get("moonPhase")
    if isinstance(moon, dict):
        moon_name = _text(moon.get("name")) or _text(moon.get("value"))
    else:
        moon_name = _text(moon) or _text(fallback.get("moonPhase"))
    return {"sunrise": sunrise, "sunset": sunset, "moonPhase": moon_name}


def _alert_window(raw: dict[str, Any]) -> str:
    start = _parse_dt(raw.get("startTime"))
    end = _parse_dt(raw.get("endTime"))
    if start is not None and end is not None and end > start:
        hours = (end - start).total_seconds() / 3600.0
        if 23 <= hours <= 25:
            return "未来 24 小时"
        if 11 <= hours <= 13:
            return "未来 12 小时"
        if hours <= 6:
            return f"未来 {max(1, round(hours))} 小时"
        return f"{format_mmdd_hhmm(raw.get('startTime'))} 至 {format_mmdd_hhmm(raw.get('endTime'))}"
    return "当前生效"


def map_alerts(warnings: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """Map ``/v7/warning/now`` ``warning`` array to ``Weather.alerts``."""
    out: list[dict[str, Any]] = []
    for raw in warnings:
        if not isinstance(raw, dict):
            continue
        alert_type = classify_alert_type(raw.get("typeName"), raw.get("title"), raw.get("text"))
        start = raw.get("startTime") or raw.get("pubTime")
        out.append(
            {
                "type": alert_type,
                "level": map_alert_level(
                    raw.get("severityColor"), raw.get("severity"), raw.get("level")
                ),
                "title": _text(raw.get("title")),
                "date": _date_mmdd(start),
                "window": _alert_window(raw),
                "detail": _text(raw.get("text")),
                "color": alert_type,
                "source": SOURCE_LABEL,
                "pubTime": format_mmdd_hhmm(raw.get("pubTime")),
            }
        )
    return out


def map_city(raw: dict[str, Any]) -> dict[str, Any]:
    """GeoAPI city search item -> ``{id,name,adm1,adm2,lat,lon,district}``."""
    return {
        "id": _text(raw.get("id")),
        "name": _text(raw.get("name")),
        "adm1": _text(raw.get("adm1")),
        "adm2": _text(raw.get("adm2")),
        "lat": round(_to_float(raw.get("lat")), 6),
        "lon": round(_to_float(raw.get("lon")), 6),
        "district": _text(raw.get("district")) or _text(raw.get("name")),
    }


def map_city_point(raw: dict[str, Any]) -> dict[str, Any]:
    """GeoAPI location -> reverse-geocode ``city`` contract object."""
    return {
        "name": _text(raw.get("name")),
        "adm1": _text(raw.get("adm1")),
        "adm2": _text(raw.get("adm2")),
        "lat": round(_to_float(raw.get("lat")), 6),
        "lon": round(_to_float(raw.get("lon")), 6),
    }


# --------------------------------------------------------------------------- #
# Upstream result + client
# --------------------------------------------------------------------------- #
@dataclass
class QWeatherResult:
    """One QWeather call result with a contract-independent error summary."""

    ok: bool
    data: dict[str, Any] | None = None
    reason: str | None = None
    tag: int | None = None  # HTTP status or QWeather response code, for diagnostics


_CODE_HINTS = {
    "204": "no data for this location",
    "400": "bad request (check the location format)",
    "401": "authentication failed (invalid/disabled key)",
    "402": "quota exceeded",
    "403": "forbidden (invalid key, disabled project, IP whitelist or wrong host)",
    "404": "not found (wrong host or API not enabled for this key)",
    "429": "too many requests",
    "500": "upstream server error",
    "503": "upstream service unavailable",
}


def _reason_for_result(result: http.HttpResult) -> str:
    """Compose ``QWeather ...`` reason text without ever echoing the request URL."""
    if result.status is not None and result.status >= 400:
        hint = _CODE_HINTS.get(str(result.status), "")
        base = f"QWeather HTTP {result.status}"
        return f"{base}: {hint}" if hint else base
    return f"QWeather {result.error or 'request failed'}"


class QWeatherClient:
    """Stdlib client for QWeather v7 + GeoAPI.

    Instances are cheap; build one per request.  Configuration is injected via
    :class:`integrations.env.Settings` so tests can fake keys/hosts.
    """

    def __init__(self, settings: env.Settings) -> None:
        self.settings = settings
        self.timeout = settings.timeout

    @property
    def configured(self) -> bool:
        return bool(self.settings.qweather_key)

    # -- internals -------------------------------------------------------- #
    def _geo_path(self) -> str:
        """GeoAPI path depends on the API host generation.

        * legacy hosts (``devapi.qweather.com`` / ``api.qweather.com``) use the
          separate ``geoapi.qweather.com`` host with ``/v2/city/lookup``;
        * the 2024+ console gives every project its own API Host
          (``<id>.re.qweatherapi.com``) which serves GeoAPI at
          ``/geo/v2/city/lookup`` on the same host.
        """
        geo_host = self.settings.qweather_geo_host.lower()
        if geo_host.endswith("qweatherapi.com") or geo_host == self.settings.qweather_host.lower():
            return "/geo/v2/city/lookup"
        return "/v2/city/lookup"

    def _get(
        self,
        host: str,
        path: str,
        params: dict[str, Any] | None = None,
    ) -> QWeatherResult:
        if not self.settings.qweather_key:
            return QWeatherResult(
                ok=False,
                reason="QWeather key not configured (set QWEATHER_KEY in server/.env)",
            )
        query: dict[str, Any] = {"key": self.settings.qweather_key}
        if params:
            query.update({key: value for key, value in params.items() if value is not None})
        url = f"https://{host}/{path.lstrip('/')}"
        result = http.get_json(url, params=query, timeout=self.timeout)
        # Upstream error bodies can echo query parameters: never let a key through.
        result.error = http.redact(result.error, (self.settings.qweather_key,))

        if not result.ok:
            status.record_error("qweather", http.summarize_failure(result))
            return QWeatherResult(ok=False, reason=_reason_for_result(result), tag=result.status)

        data = result.data
        if not isinstance(data, dict):
            status.record_error("qweather", "unexpected JSON shape")
            return QWeatherResult(
                ok=False,
                reason="QWeather unexpected JSON payload (expected an object)",
                tag=result.status,
            )

        code = str(data.get("code", "")).strip()
        if code and code != "200":
            hint = _CODE_HINTS.get(code, "")
            reason = f"QWeather code {code}" + (f": {hint}" if hint else "")
            status.record_error("qweather", f"code {code}")
            tag = int(code) if code.isdigit() else result.status
            return QWeatherResult(ok=False, reason=reason, tag=tag)

        status.record_ok("qweather")
        return QWeatherResult(ok=True, data=data, tag=result.status)

    # -- v7 weather ------------------------------------------------------- #
    def now(self, location: str) -> QWeatherResult:
        return self._get(self.settings.qweather_host, "/v7/weather/now", {"location": location})

    def daily(self, location: str, days: int = 7) -> QWeatherResult:
        # QWeather offers 3d/7d/10d/15d/30d; the contract needs at most 7 days,
        # always fetch 7d so the payload is stable regardless of ``days``.
        return self._get(self.settings.qweather_host, "/v7/weather/7d", {"location": location})

    def hourly(self, location: str) -> QWeatherResult:
        return self._get(self.settings.qweather_host, "/v7/weather/24h", {"location": location})

    def warning(self, location: str) -> QWeatherResult:
        return self._get(self.settings.qweather_host, "/v7/warning/now", {"location": location})

    def minutely(self, location: str) -> QWeatherResult:
        return self._get(self.settings.qweather_host, "/v7/minutely/5m", {"location": location})

    def astronomy(self, location: str) -> QWeatherResult:
        return self._get(self.settings.qweather_host, "/v7/astronomy/sun", {"location": location})

    # -- GeoAPI ----------------------------------------------------------- #
    def city_lookup(self, location: str, number: int = 10) -> QWeatherResult:
        """City search (``location=栖霞``) or reverse lookup (``location=lon,lat``)."""
        return self._get(
            self.settings.qweather_geo_host,
            self._geo_path(),
            {"location": location, "number": max(1, min(20, number))},
        )
