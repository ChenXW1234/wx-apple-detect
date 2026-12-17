"""Contract tests for ``GET /api/weather/geo`` (QWeather GeoAPI + AMap fallback)."""

from __future__ import annotations

from fake_upstream import amap_regeo, qw_city_lookup
from integrations import http, service

CITY_SEARCH_BODY = {
    "ok": True,
    "source": "qweather",
    "cities": [
        {
            "id": "101120509",
            "name": "栖霞市",
            "adm1": "山东省",
            "adm2": "烟台市",
            "lat": 37.32,
            "lon": 120.83,
            "district": "栖霞市",
        }
    ],
}


def test_geo_city_search_success(client, fake_env, upstream):
    upstream.route_json("/v2/city/lookup", qw_city_lookup())
    response = client.get("/api/weather/geo", params={"q": "栖霞"})
    assert response.status_code == 200, response.text
    assert response.json() == CITY_SEARCH_BODY
    assert upstream.calls[0][1]["location"] == "栖霞"
    assert upstream.calls[0][0].startswith("https://geoapi.qweather.com/v2/city/lookup")


def test_geo_new_api_host_uses_geo_prefix(client, fake_env, upstream, monkeypatch):
    """2024+ QWeather consoles expose one per-project API host serving /geo/v2/..."""
    monkeypatch.setenv("QWEATHER_HOST", "abc123.re.qweatherapi.com")
    monkeypatch.setenv("QWEATHER_GEO_HOST", "abc123.re.qweatherapi.com")
    service.reset_runtime()
    upstream.route_json("/geo/v2/city/lookup", qw_city_lookup())
    body = client.get("/api/weather/geo", params={"q": "栖霞"}).json()
    assert body["ok"] is True
    url = upstream.calls[0][0]
    assert url.startswith("https://abc123.re.qweatherapi.com/geo/v2/city/lookup")


def test_geo_host_follows_new_api_host_when_geo_host_unset(
    client, fake_env, upstream, monkeypatch
):
    """Setting only QWEATHER_HOST to a new API Host must also fix GeoAPI."""
    monkeypatch.setenv("QWEATHER_HOST", "abc123.re.qweatherapi.com")
    monkeypatch.delenv("QWEATHER_GEO_HOST", raising=False)
    service.reset_runtime()
    upstream.route_json("/geo/v2/city/lookup", qw_city_lookup())
    body = client.get("/api/weather/geo", params={"q": "栖霞"}).json()
    assert body["ok"] is True
    assert upstream.calls[0][0].startswith("https://abc123.re.qweatherapi.com/geo/v2/city/lookup")


def test_geo_reverse_success(client, fake_env, upstream):
    upstream.route_json("/v2/city/lookup", qw_city_lookup())
    body = client.get(
        "/api/weather/geo", params={"lon": 120.8421, "lat": 37.3052}
    ).json()
    assert body == {
        "ok": True,
        "source": "qweather",
        "city": {
            "name": "栖霞市",
            "adm1": "山东省",
            "adm2": "烟台市",
            "lat": 37.32,
            "lon": 120.83,
        },
    }
    # GeoAPI expects at most two decimals: "lon,lat".
    assert upstream.calls[0][1]["location"] == "120.84,37.31"


def test_geo_search_empty_result(client, fake_env, upstream):
    upstream.route_json("/v2/city/lookup", {"code": "200", "location": []})
    body = client.get("/api/weather/geo", params={"q": "不存在的地名"}).json()
    assert body == {"ok": True, "source": "qweather", "cities": []}


def test_geo_http_404_degrades(client, fake_env, upstream):
    upstream.route_result(
        "/v2/city/lookup", http.HttpResult.failure("HTTP 404: not found", status=404)
    )
    response = client.get("/api/weather/geo", params={"q": "栖霞"})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["source"] == "unavailable"
    assert "404" in body["reason"]
    assert body["upstream"] == {"geo": 404}


def test_geo_timeout_degrades(client, fake_env, upstream):
    upstream.route_result("/v2/city/lookup", http.HttpResult.failure("timeout after 8s"))
    body = client.get("/api/weather/geo", params={"q": "栖霞"}).json()
    assert body["ok"] is False
    assert "timeout" in body["reason"]


def test_geo_requires_parameters(client, fake_env, upstream):
    body = client.get("/api/weather/geo").json()
    assert body["ok"] is False
    assert "provide" in body["reason"]
    only_lon = client.get("/api/weather/geo", params={"lon": 120.84}).json()
    assert only_lon["ok"] is False
    assert upstream.calls == []


def test_geo_cache_hit(client, fake_env, upstream):
    upstream.route_json("/v2/city/lookup", qw_city_lookup())
    first = client.get("/api/weather/geo", params={"q": "栖霞"}).json()
    second = client.get("/api/weather/geo", params={"q": "栖霞"}).json()
    assert first == second
    assert upstream.count("/v2/city/lookup") == 1

    # Reverse geocoding has its own key and must also be cached.
    client.get("/api/weather/geo", params={"lon": 120.84, "lat": 37.30})
    client.get("/api/weather/geo", params={"lon": 120.84, "lat": 37.30})
    assert upstream.count("/v2/city/lookup") == 2


def test_geo_reverse_uses_amap_when_qweather_missing(client, fake_env, upstream, monkeypatch):
    monkeypatch.delenv("QWEATHER_KEY", raising=False)
    service.reset_runtime()
    upstream.route_json("/v3/geocode/regeo", amap_regeo())
    body = client.get("/api/weather/geo", params={"lon": 120.84, "lat": 37.30}).json()
    assert body == {
        "ok": True,
        "source": "amap",
        "city": {
            "name": "栖霞市",
            "adm1": "山东省",
            "adm2": "烟台市",
            "lat": 37.3,
            "lon": 120.84,
        },
    }
    assert upstream.count("/v2/city/lookup") == 0
    assert upstream.count("/v3/geocode/regeo") == 1


def test_geo_reverse_amap_fallback_failure_is_reported(client, fake_env, upstream, monkeypatch):
    monkeypatch.delenv("QWEATHER_KEY", raising=False)
    service.reset_runtime()
    upstream.route_result(
        "/v3/geocode/regeo", http.HttpResult.failure("HTTP 500: boom", status=500)
    )
    body = client.get("/api/weather/geo", params={"lon": 120.84, "lat": 37.30}).json()
    assert body["ok"] is False
    assert "Amap" in body["reason"]
    assert body["upstream"] == {"regeo": 500}


def test_geo_unconfigured(client, fake_env, upstream, monkeypatch):
    monkeypatch.delenv("QWEATHER_KEY", raising=False)
    monkeypatch.delenv("AMAP_KEY", raising=False)
    service.reset_runtime()
    body = client.get("/api/weather/geo", params={"lon": 120.84, "lat": 37.30}).json()
    assert body["ok"] is False
    assert "not configured" in body["reason"]
    assert upstream.calls == []
