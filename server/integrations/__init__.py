"""External integrations package (和风天气 + 高德地图) for the backend.

Everything in this package is standard-library only and reads its keys from
``server/.env`` (process env wins).  Importing the package has **no network or
filesystem side effects**: clients are created per request and the env cache is
populated lazily.

See ``docs/WEATHER_GEO.md`` and ``server/README.md`` for the frozen JSON
contract, caching policy and key repair guide.
"""

from . import amap, cache, env, http, qweather, service, status

__all__ = ["amap", "cache", "env", "http", "qweather", "service", "status"]
