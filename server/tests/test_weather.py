"""Contract tests for ``GET /api/weather`` and the QWeather field mappers.

Upstream HTTP is always faked (``upstream`` fixture); the real ``server/.env``
keys are never used here.  The suite covers the success contract, graceful
degradation (timeout / 403 / non-JSON / missing key / partial upstream), the TTL
cache and the alert/icon/frost mappings.
"""

from __future__ import annotations

import re
from datetime import date

from fake_upstream import install_qweather_success, qw_city_lookup
from integrations import http, qweather, service

NOW_KEYS = {
    "temp",
    "feelsLike",
    "text",
    "icon",
    "humidity",
    "precip",
    "pressure",
    "vis",
    "windDir",
    "windLevel",
    "windSpeed",
    "obsTime",
}
DAILY_KEYS = {
    "date",
    "weekday",
    "dateLabel",
    "text",
    "icon",
    "tempMin",
    "tempMax",
    "rainProb",
    "rainMm",
    "windDir",
    "windLevel",
    "sunrise",
    "sunset",
    "uvIndex",
    "frostRisk",
}
HOURLY_KEYS = {
    "time",
    "dateLabel",
    "temp",
    "text",
    "icon",
    "rainProb",
    "precip",
    "windDir",
    "windLevel",
}
ALERT_KEYS = {
    "type",
    "level",
    "title",
    "date",
    "window",
    "detail",
    "color",
    "source",
    "pubTime",
}
WEEKDAYS = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")


def _get_weather(client, **params):
    query = {"lon": 120.84, "lat": 37.30}
    query.update(params)
    return client.get("/api/weather", params=query)


# --------------------------------------------------------------------------- #
# success contract
# --------------------------------------------------------------------------- #
def test_weather_success_contract(client, fake_env, upstream):
    install_qweather_success(upstream)
    response = _get_weather(client)
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["ok"] is True
    assert body["source"] == "qweather"
    assert body["sourceLabel"] == "和风天气"
    assert re.fullmatch(r"\d{2}-\d{2} \d{2}:\d{2}", body["updatedAt"])
    assert body["location"] == {
        "name": "栖霞市",
        "lat": 37.3,
        "lon": 120.84,
        "city": "烟台市",
        "adcode": "101120509",
    }
    assert "degraded" not in body

    now = body["now"]
    assert set(now) == NOW_KEYS
    assert now["temp"] == 6 and now["feelsLike"] == 4
    assert now["text"] == "晴" and now["icon"] == "sunny"
    assert now["humidity"] == 56 and now["precip"] == 0.0
    assert now["pressure"] == 1021 and now["vis"] == 16
    assert now["windDir"] == "西北风" and now["windLevel"] == 3 and now["windSpeed"] == 12
    assert re.fullmatch(r"\d{2}-\d{2} \d{2}:\d{2}", now["obsTime"])
    assert body["updatedAt"] == now["obsTime"]

    daily = body["daily"]
    assert len(daily) == 7
    today = date.today()
    first = daily[0]
    assert set(first) == DAILY_KEYS
    assert first["date"] == today.strftime("%Y-%m-%d")
    assert first["weekday"] == WEEKDAYS[today.weekday()]
    assert first["dateLabel"] == "今天"
    assert first["text"] == "晴" and first["icon"] == "sunny"
    assert first["tempMin"] == -3 and first["tempMax"] == 6
    assert first["rainProb"] == 0 and first["rainMm"] == 0.0
    assert first["sunrise"] == "07:05" and first["sunset"] == "16:48"
    assert first["uvIndex"] == 2
    assert first["frostRisk"] is True
    assert first["windDir"] == "西北风" and first["windLevel"] == 3

    rainy = daily[2]
    assert rainy["dateLabel"] == "后天"
    assert rainy["rainMm"] == 2.5 and rainy["rainProb"] == 80
    assert rainy["icon"] == "overcast" and rainy["text"] == "阴"
    assert rainy["frostRisk"] is False

    hourly = body["hourly"]
    assert len(hourly) == 24
    assert set(hourly[0]) == HOURLY_KEYS
    assert hourly[0]["dateLabel"] == "今天"
    assert hourly[0]["icon"] == "sunny" and hourly[0]["rainProb"] == 10
    assert hourly[0]["precip"] == 0.0 and hourly[0]["windLevel"] == 3
    assert re.fullmatch(r"\d{2}:\d{2}", hourly[0]["time"])
    assert hourly[6]["icon"] == "light-rain"
    assert hourly[6]["rainProb"] == 70 and hourly[6]["precip"] == 0.6
    assert hourly[-1]["dateLabel"] in {"今天", "明天"}

    minutely = body["minutely"]
    assert minutely["summary"] == "未来两小时无降水"
    assert len(minutely["precip"]) == 12
    assert all(point == 0.0 for point in minutely["precip"])
    assert re.fullmatch(r"\d{2}-\d{2} \d{2}:\d{2}", minutely["updateTime"])

    assert body["astronomy"] == {"sunrise": "07:05", "sunset": "16:48", "moonPhase": "残月"}

    alerts = body["alerts"]
    assert len(alerts) == 4
    for alert in alerts:
        assert set(alert) == ALERT_KEYS
        assert alert["source"] == "和风天气"
        assert alert["type"] == alert["color"]
    frost, wind, rain, snow = alerts
    assert frost["type"] == "frost" and frost["level"] == "预警"
    assert frost["title"].startswith("栖霞市气象台发布霜冻")
    assert frost["date"] == "12-14" and frost["window"] == "未来 24 小时"
    assert frost["pubTime"] == "12-14 15:40"
    assert "最低气温" in frost["detail"]
    assert wind["type"] == "wind" and wind["level"] == "红色预警"
    assert wind["window"] == "未来 5 小时"
    assert rain["type"] == "rain" and rain["level"] == "提示"
    assert rain["window"] == "当前生效"
    assert snow["type"] == "snow" and snow["level"] == "注意"
    assert snow["window"] == "未来 12 小时"


def test_weather_days_clamped(client, fake_env, upstream):
    install_qweather_success(upstream)
    three = _get_weather(client, days=3).json()
    assert three["ok"] is True
    assert [item["dateLabel"] for item in three["daily"]] == ["今天", "明天", "后天"]

    many = _get_weather(client, lon=121.0, days=99).json()
    assert many["ok"] is True
    assert len(many["daily"]) == 7


# --------------------------------------------------------------------------- #
# graceful degradation: never a 500
# --------------------------------------------------------------------------- #
def test_weather_timeout_degrades(client, fake_env, upstream):
    upstream.route_result("/v7/weather/now", http.HttpResult.failure("timeout after 8s"))
    response = _get_weather(client)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["source"] == "unavailable"
    assert "timeout" in body["reason"]
    assert body["upstream"]["now"] is None

    integrations = client.get("/api/integrations").json()
    assert integrations["integrations"]["qweather"]["last_error"] == "timeout after 8s"


def test_weather_http_403_degrades(client, fake_env, upstream):
    upstream.route_result(
        "/v2/city/lookup", http.HttpResult.failure("HTTP 404: not found", status=404)
    )
    upstream.route_result(
        "/v7/weather/now", http.HttpResult.failure("HTTP 403: gzip error body", status=403)
    )
    response = _get_weather(client)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert "403" in body["reason"]
    assert body["upstream"] == {"geo": 404, "now": 403}

    integrations = client.get("/api/integrations").json()
    assert integrations["ok"] is True
    assert "checkedAt" in integrations
    qweather_state = integrations["integrations"]["qweather"]
    assert qweather_state["configured"] is True
    assert qweather_state["last_error"] == "HTTP 403"


def test_weather_non_json_degrades(client, fake_env, upstream):
    upstream.route_result(
        "/v7/weather/now",
        http.HttpResult.failure("non-JSON response (HTTP 200): <html>gateway</html>", status=200),
    )
    body = _get_weather(client).json()
    assert body["ok"] is False
    assert "non-JSON" in body["reason"]
    assert body["upstream"]["now"] == 200


def test_weather_unconfigured_key(client, fake_env, upstream, monkeypatch):
    monkeypatch.delenv("QWEATHER_KEY", raising=False)
    service.reset_runtime()
    response = _get_weather(client)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["source"] == "unavailable"
    assert "not configured" in body["reason"]
    assert upstream.calls == []
    assert client.get("/api/integrations").json()["integrations"]["qweather"]["configured"] is False


def test_weather_partial_degradation(client, fake_env, upstream):
    install_qweather_success(upstream)
    upstream.route_result("/v7/weather/24h", http.HttpResult.failure("timeout after 8s"))
    upstream.route_result("/v7/warning/now", http.HttpResult.failure("HTTP 500: boom", status=500))
    upstream.route_result("/v7/minutely/5m", http.HttpResult.failure("HTTP 500: boom", status=500))

    body = _get_weather(client).json()
    assert body["ok"] is True
    assert len(body["daily"]) == 7
    assert body["hourly"] == []
    assert body["alerts"] == []
    assert body["minutely"] == {"summary": "暂无分钟级降水数据", "updateTime": "", "precip": []}
    assert set(body["degraded"]) == {"hourly", "minutely", "alerts"}
    assert body["astronomy"]["sunrise"] == "07:05"


# --------------------------------------------------------------------------- #
# caching
# --------------------------------------------------------------------------- #
def test_weather_cache_hit(client, fake_env, upstream):
    install_qweather_success(upstream)
    first = _get_weather(client).json()
    assert first["ok"] is True
    calls_after_first = upstream.count("/v7/weather/now")
    assert calls_after_first == 1

    second = _get_weather(client).json()
    assert second == first
    assert upstream.count("/v7/weather/now") == calls_after_first

    # A different coordinate must bypass the cache.
    other = _get_weather(client, lon=121.0, lat=37.40).json()
    assert other["ok"] is True
    assert upstream.count("/v7/weather/now") == calls_after_first + 1


def test_weather_cache_not_used_for_failures(client, fake_env, upstream):
    upstream.route_result("/v7/weather/now", http.HttpResult.failure("HTTP 403: nope", status=403))
    first = _get_weather(client).json()
    assert first["ok"] is False
    second = _get_weather(client).json()
    assert second["ok"] is False
    assert upstream.count("/v7/weather/now") == 2


# --------------------------------------------------------------------------- #
# health integration summary
# --------------------------------------------------------------------------- #
def test_health_includes_integrations(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    integrations = body["integrations"]
    assert isinstance(integrations, dict)
    assert set(integrations) >= {"qweather", "amap"}
    for name in ("qweather", "amap"):
        state = integrations[name]
        assert set(state) >= {"configured", "last_error", "last_ok_at"}
        assert isinstance(state["configured"], bool)
    assert isinstance(integrations["qweather"]["host"], str)
    assert integrations["qweather"]["host"]


# --------------------------------------------------------------------------- #
# pure mapper unit tests (no HTTP, no app)
# --------------------------------------------------------------------------- #
def test_icon_mapping():
    assert qweather.map_icon("100") == "sunny"
    assert qweather.map_icon("101") == "cloudy"
    assert qweather.map_icon("104") == "overcast"
    assert qweather.map_icon("302") == "thunder"
    assert qweather.map_icon("305") == "light-rain"
    assert qweather.map_icon("307") == "heavy-rain"
    assert qweather.map_icon("313") == "sleet"
    assert qweather.map_icon("400") == "snow"
    assert qweather.map_icon("404") == "sleet"
    assert qweather.map_icon("501") == "fog"
    assert qweather.map_icon("503") == "windy"
    assert qweather.map_icon("900") == "sunny"
    assert qweather.map_icon("999") == "cloudy"
    assert qweather.map_icon("") == "cloudy"
    assert qweather.map_icon("中雨") == "rain"
    assert qweather.map_icon("晴间多云") == "cloudy"


def test_alert_type_classification():
    assert qweather.classify_alert_type("霜冻") == "frost"
    assert qweather.classify_alert_type("寒潮") == "frost"
    assert qweather.classify_alert_type("大风") == "wind"
    assert qweather.classify_alert_type("台风") == "wind"
    assert qweather.classify_alert_type("暴雪") == "snow"
    assert qweather.classify_alert_type("道路结冰") == "snow"
    assert qweather.classify_alert_type("暴雨") == "rain"
    assert qweather.classify_alert_type("雷电") == "rain"
    # typeName wins over the free text of the title
    assert qweather.classify_alert_type("大风", "大风蓝色预警") == "wind"
    assert qweather.classify_alert_type(None, None, "果园注意防霜") == "frost"
    assert qweather.classify_alert_type() == "other"


def test_alert_level_mapping():
    assert qweather.map_alert_level("Blue", "Minor") == "提示"
    assert qweather.map_alert_level("Yellow", "Moderate") == "注意"
    assert qweather.map_alert_level("Orange", "Severe") == "预警"
    assert qweather.map_alert_level("Red", "Extreme") == "红色预警"
    assert qweather.map_alert_level(None, "extreme") == "红色预警"
    assert qweather.map_alert_level(None, None, "橙色") == "预警"
    assert qweather.map_alert_level(None, None, "红色") == "红色预警"
    assert qweather.map_alert_level("unknown") == "预警"


def test_frost_risk():
    assert qweather.frost_risk(-3) is True
    assert qweather.frost_risk(1) is True
    assert qweather.frost_risk(3) is False
    assert qweather.frost_risk("10", "晴") is False
    assert qweather.frost_risk(10, "霜冻") is True


def test_time_helpers():
    assert qweather.format_mmdd_hhmm("2026-12-14T16:20+08:00") == "12-14 16:20"
    assert qweather.format_mmdd_hhmm("") == ""
    assert qweather.format_hm("2026-12-14T07:05+08:00") == "07:05"
    assert qweather.format_hm("07:05") == "07:05"
    assert qweather.weekday_label("2026-12-14") == "周一"
    assert qweather.weekday_label("bad-date") == ""


def test_city_mapping():
    city = qweather.map_city(qw_city_lookup()["location"][0])
    assert city == {
        "id": "101120509",
        "name": "栖霞市",
        "adm1": "山东省",
        "adm2": "烟台市",
        "lat": 37.32,
        "lon": 120.83,
        "district": "栖霞市",
    }


def test_key_redaction_helper():
    assert http.redact("key=abc123&x=1", ("abc123",)) == "key=***&x=1"
    assert http.redact(None, ("abc123",)) is None
    assert http.redact("nothing secret", ("", None)) == "nothing secret"
