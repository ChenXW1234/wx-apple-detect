"""Small thread-safe in-memory TTL cache for upstream responses.

The backend serves one mini program on a LAN, so a process-local dict is enough.
Only successful upstream payloads are cached; failures are deliberately *not*
cached so that replacing an invalid key takes effect on the very next request.

TTLs (see :mod:`integrations.service`): weather 10 min, geo 1 h, POI 30 min.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable


class TTLCache:
    """Minimal TTL cache with an injectable clock (for deterministic tests)."""

    def __init__(self, clock: Callable[[], float] | None = None) -> None:
        self._clock = clock or time.monotonic
        self._data: dict[str, tuple[float, Any]] = {}
        self._lock = threading.Lock()

    @staticmethod
    def make_key(*parts: object) -> str:
        """Build a stable cache key from primitive parts."""
        return "|".join(str(part) for part in parts)

    def get(self, key: str) -> tuple[bool, Any]:
        """Return ``(hit, value)``; expired entries are evicted on access."""
        with self._lock:
            item = self._data.get(key)
            if item is None:
                return False, None
            expires_at, value = item
            if expires_at <= self._clock():
                self._data.pop(key, None)
                return False, None
            return True, value

    def set(self, key: str, value: Any, ttl: float) -> None:
        if ttl <= 0:
            return
        with self._lock:
            self._data[key] = (self._clock() + ttl, value)

    def delete(self, key: str) -> None:
        with self._lock:
            self._data.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._data)
