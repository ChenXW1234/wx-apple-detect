"""Runtime health bookkeeping for upstream integrations.

Tracks whether each integration is configured and the summary of its most recent
real upstream call, so ``GET /api/integrations`` (and the ``integrations`` field
of ``/api/health``) can explain *why* the mini program is on fallback data.

Only short error summaries are stored -- never keys or full URLs.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import datetime
from typing import Any


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _short(text: str | None, limit: int = 160) -> str | None:
    if text is None:
        return None
    collapsed = " ".join(str(text).split())
    return collapsed[:limit] or None


@dataclass
class IntegrationState:
    configured: bool = False
    host: str | None = None
    last_error: str | None = None
    last_ok_at: str | None = None


_lock = threading.Lock()
_states: dict[str, IntegrationState] = {
    "qweather": IntegrationState(),
    "amap": IntegrationState(),
}


def ensure(name: str, configured: bool, host: str | None = None) -> None:
    """Update the configuration flags without forgetting the last call result."""
    with _lock:
        state = _states.setdefault(name, IntegrationState())
        state.configured = bool(configured)
        if host is not None:
            state.host = host


def record_ok(name: str) -> None:
    """A real upstream call succeeded: clear the last error."""
    with _lock:
        state = _states.setdefault(name, IntegrationState())
        state.last_error = None
        state.last_ok_at = _now_iso()


def record_error(name: str, error: str | None) -> None:
    """A real upstream call failed: keep a short, key-free summary."""
    with _lock:
        state = _states.setdefault(name, IntegrationState())
        state.last_error = _short(error)


def snapshot() -> dict[str, dict[str, Any]]:
    """Contract-shaped snapshot for ``/api/integrations`` and ``/api/health``."""
    with _lock:
        out: dict[str, dict[str, Any]] = {}
        for name, state in _states.items():
            item: dict[str, Any] = {
                "configured": state.configured,
                "last_error": state.last_error,
                "last_ok_at": state.last_ok_at,
            }
            if state.host:
                item["host"] = state.host
            out[name] = item
        return out


def reset() -> None:
    """Reset every integration to its initial state (used by tests)."""
    with _lock:
        _states.clear()
        _states["qweather"] = IntegrationState()
        _states["amap"] = IntegrationState()
