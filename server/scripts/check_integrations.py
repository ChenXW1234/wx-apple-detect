"""Real upstream connectivity check for the QWeather / AMap integrations.

Usage (from the workspace root or ``server/``)::

    .venv\\Scripts\\python.exe server\\scripts\\check_integrations.py
    .venv\\Scripts\\python.exe server\\scripts\\check_integrations.py --weather
    .venv\\Scripts\\python.exe server\\scripts\\check_integrations.py --poi

It performs **real** HTTPS calls (no mocks, cache bypassed), prints the HTTP
status / upstream code / short error summary and the contract-shaped aggregate
payload the mini program would receive.  Key material is never printed.

Exit code: 0 when every requested integration answered successfully, 1 when at
least one did not (e.g. HTTP 403 or AMap infocode 10009) - useful after
replacing a key in ``server/.env``.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from integrations import amap, env, qweather, service  # noqa: E402

# A real apple-orchard coordinate (栖霞市, 烟台市, 山东省).
DEFAULT_LON = 120.80
DEFAULT_LAT = 37.30


def _print(label: str, payload: Any) -> None:
    print(f"\n## {label}")
    print(json.dumps(payload, ensure_ascii=False, indent=2, default=str))


def _qweather_checks(client: qweather.QWeatherClient, location: str) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    probes = (
        ("v7/weather/now", client.now),
        ("v7/weather/7d", client.daily),
        ("v7/warning/now", client.warning),
        ("v7/minutely/5m", client.minutely),
        ("v7/astronomy/sun", client.astronomy),
        ("geo/v2/city/lookup(rev)", lambda loc: client.city_lookup(loc, 1)),
    )
    for name, probe in probes:
        result = probe(location)
        checks.append(
            {
                "check": f"qweather {name}",
                "ok": result.ok,
                "upstream": result.tag,
                "reason": result.reason,
            }
        )
    return checks


def _amap_checks(client: amap.AmapClient, lon: float, lat: float) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    around = client.place_around(lon, lat, 8000, None, 5)
    checks.append(
        {
            "check": "amap v3/place/around",
            "ok": around.ok,
            "upstream": around.tag,
            "reason": around.reason,
            "poiCount": len(amap.map_pois((around.data or {}).get("pois") or [], 5))
            if around.ok
            else 0,
        }
    )
    regeo = client.regeo(lon, lat)
    checks.append(
        {
            "check": "amap v3/geocode/regeo",
            "ok": regeo.ok,
            "upstream": regeo.tag,
            "reason": regeo.reason,
        }
    )
    return checks


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Check QWeather / AMap connectivity (no keys printed).")
    parser.add_argument("--weather", action="store_true", help="check QWeather only")
    parser.add_argument("--poi", action="store_true", help="check AMap only")
    parser.add_argument("--lon", type=float, default=DEFAULT_LON, help="longitude")
    parser.add_argument("--lat", type=float, default=DEFAULT_LAT, help="latitude")
    args = parser.parse_args(argv)
    check_weather = args.weather or not (args.weather or args.poi)
    check_poi = args.poi or not (args.weather or args.poi)

    settings = env.get_settings()
    # Fresh state: do not let a previous successful call hide a broken key.
    service.reset_runtime()
    print(json.dumps({"config": settings.describe()}, ensure_ascii=False, indent=2))

    checks: list[dict[str, Any]] = []
    if check_weather:
        checks.extend(_qweather_checks(qweather.QWeatherClient(settings), f"{args.lon:.2f},{args.lat:.2f}"))
    if check_poi:
        checks.extend(_amap_checks(amap.AmapClient(settings), args.lon, args.lat))

    _print("upstream checks", {"checks": checks})
    _print("contract /api/integrations", service.get_integrations())
    if check_weather:
        _print(
            f"contract /api/weather?lon={args.lon}&lat={args.lat}",
            service.get_weather(args.lon, args.lat),
        )
        _print("contract /api/weather/geo?q=栖霞", service.get_geo(q="栖霞"))
    if check_poi:
        _print(
            f"contract /api/poi?lon={args.lon}&lat={args.lat}",
            service.get_poi(args.lon, args.lat),
        )

    failed = [check for check in checks if not check["ok"]]
    print(f"\nSUMMARY: {len(checks) - len(failed)}/{len(checks)} upstream checks OK")
    if failed:
        print("INVALID/UNAVAILABLE upstream: " + ", ".join(check["check"] for check in failed))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
