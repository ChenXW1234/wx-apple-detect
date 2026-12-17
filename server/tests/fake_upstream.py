"""Deterministic upstream fakes for the weather / geo / POI contract tests.

These helpers never touch the network: ``FakeUpstream`` is a callable with the
same signature as :func:`integrations.http.get_json` and is monkeypatched in by
the ``upstream`` fixture in ``conftest.py``.
"""

from __future__ import annotations

import threading
from datetime import date, datetime, timedelta
from typing import Any, Callable

from integrations import http


def _base_dt() -> datetime:
    """Current local time truncated to the hour (makes hourly labels stable)."""
    return datetime.now().astimezone().replace(minute=0, second=0, microsecond=0)


def _iso(moment: datetime) -> str:
    return moment.isoformat(timespec="seconds")


# --------------------------------------------------------------------------- #
# QWeather payloads
# --------------------------------------------------------------------------- #
def qw_now() -> dict[str, Any]:
    return {
        "code": "200",
        "now": {
            "temp": "6",
            "feelsLike": "4",
            "text": "晴",
            "icon": "100",
            "humidity": "56",
            "precip": "0.0",
            "pressure": "1021",
            "vis": "16",
            "windDir": "西北风",
            "windScale": "3",
            "windSpeed": "12",
            "obsTime": _iso(_base_dt() - timedelta(minutes=20)),
        },
    }


def qw_daily(days: int = 7) -> dict[str, Any]:
    today = date.today()
    items: list[dict[str, Any]] = []
    for index in range(days):
        day = today + timedelta(days=index)
        items.append(
            {
                "fxDate": day.strftime("%Y-%m-%d"),
                "sunrise": "07:05",
                "sunset": "16:48",
                "uvIndex": "2",
                "tempMax": str(6 - index),
                "tempMin": "-3" if index == 0 else "4",
                "iconDay": "100" if index == 0 else "104",
                "textDay": "晴" if index == 0 else "阴",
                "windDirDay": "西北风",
                "windScaleDay": "3",
                "precip": "2.5" if index == 2 else "0.0",
                "moonPhase": "残月",
            }
        )
    return {"code": "200", "daily": items}


def qw_hourly(hours: int = 24) -> dict[str, Any]:
    base = _base_dt()
    items: list[dict[str, Any]] = []
    for index in range(hours):
        moment = base + timedelta(hours=index)
        rainy = index >= 6
        items.append(
            {
                "fxTime": _iso(moment),
                "temp": str(6 - index % 5),
                "icon": "305" if rainy else "100",
                "text": "小雨" if rainy else "晴",
                "windDir": "西北风",
                "windScale": "3",
                "pop": "70" if rainy else "10",
                "precip": "0.6" if rainy else "0.0",
            }
        )
    return {"code": "200", "hourly": items}


def qw_warning() -> dict[str, Any]:
    return {
        "code": "200",
        "warning": [
            {
                "id": "10112050920261214154000",
                "sender": "栖霞市气象台",
                "pubTime": "2026-12-14T15:40+08:00",
                "title": "栖霞市气象台发布霜冻橙色预警",
                "startTime": "2026-12-14T16:00+08:00",
                "endTime": "2026-12-15T16:00+08:00",
                "status": "预警",
                "level": "橙色",
                "severity": "Severe",
                "severityColor": "Orange",
                "type": "1011",
                "typeName": "霜冻",
                "text": "栖霞市气象台发布霜冻橙色预警：最低气温将降至 -3℃…",
            },
            {
                "id": "wind-red",
                "pubTime": "2026-12-14T17:30+08:00",
                "title": "大风红色预警",
                "startTime": "2026-12-14T18:00+08:00",
                "endTime": "2026-12-14T23:00+08:00",
                "status": "预警",
                "level": "红色",
                "severity": "Extreme",
                "severityColor": "Red",
                "type": "1006",
                "typeName": "大风",
                "text": "预计未来 5 小时阵风可达 10 级，请加固棚架。",
            },
            {
                "id": "rain-blue",
                "pubTime": "2026-12-14T20:00+08:00",
                "title": "暴雨蓝色预警",
                "status": "预警",
                "level": "蓝色",
                "severity": "Minor",
                "severityColor": "Blue",
                "type": "1003",
                "typeName": "暴雨",
                "text": "预计 6 小时内降雨量将达 50 毫米以上。",
            },
            {
                "id": "snow-yellow",
                "pubTime": "2026-12-14T05:00+08:00",
                "title": "暴雪黄色预警",
                "startTime": "2026-12-14T06:00+08:00",
                "endTime": "2026-12-14T18:00+08:00",
                "status": "预警",
                "level": "黄色",
                "severity": "Moderate",
                "severityColor": "Yellow",
                "type": "1002",
                "typeName": "暴雪",
                "text": "预计 12 小时内降雪量将达 6 毫米以上。",
            },
        ],
    }


def qw_minutely(points: int = 12) -> dict[str, Any]:
    base = _base_dt()
    return {
        "code": "200",
        "summary": "未来两小时无降水",
        "updateTime": _iso(base),
        "minutely": [
            {
                "fxTime": _iso(base + timedelta(minutes=5 * index)),
                "precip": "0.0",
                "type": "rain",
            }
            for index in range(points)
        ],
    }


def qw_astronomy() -> dict[str, Any]:
    return {
        "code": "200",
        "sunrise": "2026-12-14T07:05+08:00",
        "sunset": "2026-12-14T16:48+08:00",
        "moonrise": "2026-12-14T18:02+08:00",
        "moonset": "2026-12-15T07:30+08:00",
        "moonPhase": {
            "fxTime": "2026-12-14T00:00+08:00",
            "value": "0.82",
            "name": "残月",
            "icon": "800",
        },
    }


def qw_city_lookup() -> dict[str, Any]:
    return {
        "code": "200",
        "location": [
            {
                "name": "栖霞市",
                "id": "101120509",
                "lat": "37.32",
                "lon": "120.83",
                "adm2": "烟台市",
                "adm1": "山东省",
                "country": "中国",
                "tz": "Asia/Shanghai",
                "utcOffset": "+08:00",
                "isDst": "0",
                "type": "city",
                "rank": "45",
            }
        ],
    }


# --------------------------------------------------------------------------- #
# AMap payloads
# --------------------------------------------------------------------------- #
def amap_around() -> dict[str, Any]:
    return {
        "status": "1",
        "info": "OK",
        "infocode": "10000",
        "count": "5",
        "pois": [
            {
                "id": "B0FF1",
                "name": "栖霞市果品批发市场",
                "address": "山东省烟台市栖霞市庄园路 1 号",
                "location": "120.850000,37.310000",
                "type": "购物服务;市场",
                "distance": "1200",
                "tel": "0535-1111",
            },
            {
                "id": "B0FF2",
                "name": "栖霞苹果收购站",
                "address": "山东省烟台市栖霞市桃村镇",
                "location": "120.820000,37.290000",
                "type": "购物服务;市场",
                "distance": "800",
                "tel": [],
            },
            {
                "id": "B0FF3",
                "name": "红富士果业合作社",
                "address": "山东省烟台市栖霞市杨础镇",
                "location": "120.810000,37.280000",
                "type": "公司企业;农林牧渔",
                "distance": "300",
                "tel": "0535-2222",
            },
            {
                "id": "B0FF4",
                "name": "烟台果品交易中心",
                "address": "山东省烟台市芝罘区",
                "location": "120.900000,37.350000",
                "type": "购物服务;市场",
                "distance": "5000",
                "tel": "0535-3333",
            },
            {
                "id": "B0FF5",
                "name": "栖霞加油站",
                "address": "山东省烟台市栖霞市",
                "location": "120.950000,37.400000",
                "type": "汽车服务;加油站",
                "distance": "9000",
                "tel": "",
            },
        ],
    }


def amap_around_error() -> dict[str, Any]:
    return {
        "status": "0",
        "info": "USERKEY_PLAT_NOMATCH",
        "infocode": "10009",
        "count": "0",
        "pois": [],
    }


def amap_regeo() -> dict[str, Any]:
    return {
        "status": "1",
        "info": "OK",
        "infocode": "10000",
        "regeocode": {
            "formatted_address": "山东省烟台市栖霞市庄园街道",
            "addressComponent": {
                "province": "山东省",
                "city": "烟台市",
                "district": "栖霞市",
                "township": "庄园街道",
                "adcode": "370686",
            },
        },
    }


# --------------------------------------------------------------------------- #
# Fake HTTP transport
# --------------------------------------------------------------------------- #
Handler = Callable[[dict[str, Any]], http.HttpResult]


class FakeUpstream:
    """Callable stand-in for :func:`integrations.http.get_json`."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any], float]] = []
        self._routes: list[tuple[str, Handler]] = []
        self._lock = threading.Lock()

    # -- route registration ------------------------------------------------ #
    def route(self, path_fragment: str, handler: Handler) -> "FakeUpstream":
        """Register a handler for URLs containing ``path_fragment`` (last wins)."""
        self._routes.insert(0, (path_fragment, handler))
        return self

    def route_json(self, path_fragment: str, payload: dict[str, Any]) -> "FakeUpstream":
        return self.route(
            path_fragment,
            lambda _params, payload=payload: http.HttpResult.success(payload),
        )

    def route_result(self, path_fragment: str, result: http.HttpResult) -> "FakeUpstream":
        return self.route(path_fragment, lambda _params, result=result: result)

    # -- callable transport ----------------------------------------------- #
    def __call__(
        self,
        url: str,
        params: dict[str, Any] | None = None,
        timeout: float = 8.0,
        headers: dict[str, str] | None = None,
    ) -> http.HttpResult:
        captured = dict(params or {})
        with self._lock:
            self.calls.append((url, captured, timeout))
            routes = list(self._routes)
        for fragment, handler in routes:
            if fragment in url:
                return handler(captured)
        return http.HttpResult.failure(f"unmatched fake URL: {url}")

    # -- assertions helpers ------------------------------------------------ #
    def calls_for(self, fragment: str) -> list[tuple[str, dict[str, Any], float]]:
        with self._lock:
            return [call for call in self.calls if fragment in call[0]]

    def count(self, fragment: str) -> int:
        return len(self.calls_for(fragment))


def install_qweather_success(upstream: FakeUpstream) -> FakeUpstream:
    """Register a full, successful QWeather + GeoAPI route set."""
    upstream.route_json("/v7/weather/now", qw_now())
    upstream.route_json("/v7/weather/7d", qw_daily())
    upstream.route_json("/v7/weather/24h", qw_hourly())
    upstream.route_json("/v7/warning/now", qw_warning())
    upstream.route_json("/v7/minutely/5m", qw_minutely())
    upstream.route_json("/v7/astronomy/sun", qw_astronomy())
    upstream.route_json("/v2/city/lookup", qw_city_lookup())
    return upstream


def install_amap_success(upstream: FakeUpstream, payload: dict[str, Any] | None = None) -> FakeUpstream:
    upstream.route_json("/v3/place/around", payload or amap_around())
    upstream.route_json("/v3/geocode/regeo", amap_regeo())
    return upstream
