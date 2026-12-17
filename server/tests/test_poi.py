"""Contract tests for ``GET /api/poi`` (AMap place/around nearby buyers)."""

from __future__ import annotations

from fake_upstream import amap_around, amap_around_error, amap_regeo
from integrations import amap, http, service

POI_KEYS = {
    "id",
    "name",
    "address",
    "distanceM",
    "tag",
    "qtype",
    "lat",
    "lon",
    "tel",
    "quote",
}


def _get_poi(client, **params):
    query = {"lon": 120.84, "lat": 37.30}
    query.update(params)
    return client.get("/api/poi", params=query)


# --------------------------------------------------------------------------- #
# success contract
# --------------------------------------------------------------------------- #
def test_poi_success_contract(client, fake_env, upstream):
    upstream.route_json("/v3/place/around", amap_around())
    response = _get_poi(client)
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["ok"] is True
    assert body["source"] == "amap"
    assert body["sourceLabel"] == "高德地图"
    assert body["center"] == {"lon": 120.84, "lat": 37.3}

    pois = body["pois"]
    assert len(pois) == 5
    # distance ascending, regardless of the upstream order
    assert [poi["distanceM"] for poi in pois] == [300, 800, 1200, 5000, 9000]
    assert [poi["tag"] for poi in pois] == [
        "合作社",
        "苹果收购",
        "批发市场",
        "果品交易",
        "其他",
    ]
    assert [poi["name"] for poi in pois] == [
        "红富士果业合作社",
        "栖霞苹果收购站",
        "栖霞市果品批发市场",
        "烟台果品交易中心",
        "栖霞加油站",
    ]
    for poi in pois:
        assert set(poi) == POI_KEYS
        assert poi["quote"] is None, "AMap has no purchase price; must never be faked"
        assert isinstance(poi["distanceM"], int)
        assert poi["distanceM"] >= 0
    cooperative = pois[0]
    assert cooperative["lat"] == 37.28 and cooperative["lon"] == 120.81
    assert cooperative["tel"] == "0535-2222"
    assert cooperative["qtype"] == "公司企业;农林牧渔"
    # AMap returns [] for missing tel/address; the contract wants strings.
    assert isinstance(pois[1]["tel"], str)


def test_poi_default_request_parameters(client, fake_env, upstream):
    upstream.route_json("/v3/place/around", amap_around())
    assert _get_poi(client).json()["ok"] is True
    params = upstream.calls_for("/v3/place/around")[0][1]
    assert params["keywords"] == "苹果收购|果品批发市场"
    assert params["location"] == "120.840000,37.300000"
    assert params["radius"] == "8000"
    assert params["offset"] == "20"
    assert params["page"] == "1"
    assert params["sortrule"] == "distance"
    assert params["extensions"] == "base"


def test_poi_custom_keywords_are_normalized(client, fake_env, upstream):
    upstream.route_json("/v3/place/around", amap_around())
    body = _get_poi(client, keywords="果库 冷库、气调库").json()
    assert body["ok"] is True
    params = upstream.calls_for("/v3/place/around")[0][1]
    assert params["keywords"] == "果库|冷库|气调库"


def test_poi_radius_and_limit_are_clamped(client, fake_env, upstream):
    upstream.route_json("/v3/place/around", amap_around())
    body = _get_poi(client, radius=999999, limit=99).json()
    assert body["ok"] is True
    params = upstream.calls_for("/v3/place/around")[0][1]
    assert params["radius"] == "50000"
    assert params["offset"] == "20"

    _get_poi(client, lon=121.0, radius=1, limit=1).json()
    params_small = [
        call for call in upstream.calls_for("/v3/place/around") if call[1]["radius"] == "500"
    ]
    assert params_small, "radius below 500 m must be clamped up"
    assert params_small[0][1]["offset"] == "1"


def test_poi_empty_result(client, fake_env, upstream):
    upstream.route_json(
        "/v3/place/around",
        {"status": "1", "info": "OK", "infocode": "10000", "count": "0", "pois": []},
    )
    body = _get_poi(client).json()
    assert body["ok"] is True
    assert body["pois"] == []


# --------------------------------------------------------------------------- #
# graceful degradation
# --------------------------------------------------------------------------- #
def test_poi_amap_10009_degrades(client, fake_env, upstream):
    upstream.route_json("/v3/place/around", amap_around_error())
    response = _get_poi(client)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["source"] == "unavailable"
    assert "10009" in body["reason"]
    assert "USERKEY_PLAT_NOMATCH" in body["reason"]
    assert body["upstream"] == {"poi": 10009}

    integrations = client.get("/api/integrations").json()
    assert integrations["integrations"]["amap"]["last_error"] == "USERKEY_PLAT_NOMATCH(10009)"


def test_poi_timeout_degrades(client, fake_env, upstream):
    upstream.route_result("/v3/place/around", http.HttpResult.failure("timeout after 8s"))
    body = _get_poi(client).json()
    assert body["ok"] is False
    assert "timeout" in body["reason"]
    assert body["upstream"]["poi"] is None


def test_poi_http_403_degrades(client, fake_env, upstream):
    upstream.route_result(
        "/v3/place/around", http.HttpResult.failure("HTTP 403: restricted", status=403)
    )
    body = _get_poi(client).json()
    assert body["ok"] is False
    assert "403" in body["reason"]


def test_poi_non_json_degrades(client, fake_env, upstream):
    upstream.route_result(
        "/v3/place/around",
        http.HttpResult.failure("non-JSON response (HTTP 200): <html>gateway</html>", status=200),
    )
    body = _get_poi(client).json()
    assert body["ok"] is False
    assert "non-JSON" in body["reason"]


def test_poi_error_never_echoes_key(client, fake_env, upstream):
    """AMap bodies may echo the ``key`` field: it must be redacted everywhere."""
    upstream.route_result(
        "/v3/place/around",
        http.HttpResult.failure(
            'non-JSON response (HTTP 200): {"key": "test-amap-key-not-real"}', status=200
        ),
    )
    body = _get_poi(client).json()
    assert body["ok"] is False
    assert "test-amap-key-not-real" not in body["reason"]
    assert "***" in body["reason"]
    integrations = client.get("/api/integrations").json()
    assert "test-amap-key-not-real" not in str(integrations)


def test_poi_unconfigured_key(client, fake_env, upstream, monkeypatch):
    monkeypatch.delenv("AMAP_KEY", raising=False)
    service.reset_runtime()
    response = _get_poi(client)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert "not configured" in body["reason"]
    assert upstream.calls == []
    assert client.get("/api/integrations").json()["integrations"]["amap"]["configured"] is False


def test_poi_requires_coordinates(client, fake_env, upstream):
    body = client.get("/api/poi").json()
    assert body["ok"] is False
    assert "lon and lat" in body["reason"]
    assert upstream.calls == []


# --------------------------------------------------------------------------- #
# caching
# --------------------------------------------------------------------------- #
def test_poi_cache_hit(client, fake_env, upstream):
    upstream.route_json("/v3/place/around", amap_around())
    first = _get_poi(client).json()
    assert first["ok"] is True
    assert upstream.count("/v3/place/around") == 1

    second = _get_poi(client).json()
    assert second == first
    assert upstream.count("/v3/place/around") == 1

    # Different radius/keywords must be different cache keys.
    _get_poi(client, radius=10000).json()
    assert upstream.count("/v3/place/around") == 2
    _get_poi(client, keywords="果库").json()
    assert upstream.count("/v3/place/around") == 3


def test_poi_cache_not_used_for_failures(client, fake_env, upstream):
    upstream.route_json("/v3/place/around", amap_around_error())
    assert _get_poi(client).json()["ok"] is False
    assert _get_poi(client).json()["ok"] is False
    assert upstream.count("/v3/place/around") == 2


# --------------------------------------------------------------------------- #
# pure mapper unit tests
# --------------------------------------------------------------------------- #
def test_map_tag():
    assert amap.map_tag("栖霞市果品批发市场", "购物服务;市场") == "批发市场"
    assert amap.map_tag("栖霞苹果收购站") == "苹果收购"
    assert amap.map_tag("红富士果业合作社") == "合作社"
    assert amap.map_tag("烟台果品交易中心") == "果品交易"
    assert amap.map_tag("栖霞加油站", "汽车服务;加油站") == "其他"
    assert amap.map_tag("") == "其他"


def test_normalize_keywords():
    assert amap.normalize_keywords(None) == "苹果收购|果品批发市场"
    assert amap.normalize_keywords("") == "苹果收购|果品批发市场"
    assert amap.normalize_keywords("苹果收购 果品批发市场") == "苹果收购|果品批发市场"
    assert amap.normalize_keywords("果库、冷库，气调库") == "果库|冷库|气调库"
    assert amap.normalize_keywords("苹果收购|果品批发市场") == "苹果收购|果品批发市场"


def test_map_pois_sorts_limits_and_never_quotes():
    mapped = amap.map_pois(amap_around()["pois"], limit=20)
    assert [poi["distanceM"] for poi in mapped] == [300, 800, 1200, 5000, 9000]
    assert all(poi["quote"] is None for poi in mapped)
    limited = amap.map_pois(amap_around()["pois"], limit=2)
    assert len(limited) == 2
    assert [poi["tag"] for poi in limited] == ["合作社", "苹果收购"]


def test_map_regeo():
    assert amap.map_regeo(amap_regeo(), 120.8421, 37.3052) == {
        "name": "栖霞市",
        "adm1": "山东省",
        "adm2": "烟台市",
        "lat": 37.3052,
        "lon": 120.8421,
    }
