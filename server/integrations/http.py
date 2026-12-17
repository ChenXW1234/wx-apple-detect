"""Tiny stdlib-only JSON-over-HTTPS client with structured failures.

Requirements covered (``docs/WEATHER_GEO.md`` §2.5):

* ``urllib`` + configurable timeout (``HTTP_TIMEOUT``);
* transparent **gzip** decoding (and gzip-magic sniffing for error bodies);
* HTTP 4xx/5xx, timeouts, network errors, truncated bodies and **non-JSON**
  responses all become a :class:`HttpResult` with ``ok=False`` and a short
  human-readable ``error`` -- nothing is allowed to escape as an exception;
* request URLs (which carry the API key) are never echoed in errors or logs.

No module-level network activity: importing this module is side-effect free.
"""

from __future__ import annotations

import gzip
import http.client
import json
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

USER_AGENT = "apple-maturity-backend/1.0 (weather-geo integration)"
DEFAULT_TIMEOUT = 8.0
_SNIPPET_LIMIT = 200


def redact(text: str | None, secrets: Sequence[str | None] = ()) -> str | None:
    """Replace any configured key inside ``text`` (upstream may echo it back)."""
    if not text:
        return text
    out = str(text)
    for secret in secrets:
        if secret:
            out = out.replace(str(secret), "***")
    return out


@dataclass
class HttpResult:
    """Outcome of one upstream JSON request (never raises to the caller)."""

    ok: bool
    data: Any = None
    status: int | None = None
    error: str | None = None
    elapsed_ms: int = 0
    content_type: str | None = None

    @classmethod
    def success(cls, data: Any, status: int = 200) -> "HttpResult":
        return cls(ok=True, data=data, status=status)

    @classmethod
    def failure(cls, error: str, status: int | None = None) -> "HttpResult":
        return cls(ok=False, data=None, status=status, error=error)

    @property
    def is_timeout(self) -> bool:
        return bool(self.error) and "timeout" in (self.error or "").lower()


def _collapse(text: str, limit: int = _SNIPPET_LIMIT) -> str:
    return " ".join(str(text).split())[:limit]


def _snippet(text: str) -> str:
    """Short, single-line body excerpt for error messages."""
    stripped = _collapse(text)
    return stripped


def _decode_body(raw: bytes, headers: Mapping[str, str] | None) -> str:
    """Decode a body that may be gzip-compressed (some gateways gzip errors)."""
    body = raw
    encoding = ""
    if headers is not None:
        try:
            encoding = str(headers.get("Content-Encoding") or "").lower()
        except (AttributeError, TypeError):
            encoding = ""
    if body[:2] == b"\x1f\x8b" or "gzip" in encoding:
        try:
            body = gzip.decompress(body)
        except (OSError, EOFError, ValueError):
            # Truncated gzip stream: keep the raw bytes, the snippet still helps.
            body = raw
    return body.decode("utf-8", errors="replace")


def _build_url(url: str, params: Mapping[str, Any] | None) -> str:
    if not params:
        return url
    query = {str(key): value for key, value in params.items() if value is not None}
    if not query:
        return url
    encoded = urllib.parse.urlencode(query)
    separator = "&" if urllib.parse.urlsplit(url).query else "?"
    return f"{url}{separator}{encoded}"


def get_json(
    url: str,
    params: Mapping[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    headers: Mapping[str, str] | None = None,
) -> HttpResult:
    """GET ``url`` (with ``params``) and parse the body as JSON.

    The returned :class:`HttpResult` carries either ``data`` (parsed JSON) or a
    structured ``error`` string; the function itself never raises for expected
    upstream/network problems.
    """
    started = time.perf_counter()
    full_url = _build_url(url, params)
    request_headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        "Accept-Encoding": "gzip",
    }
    if headers:
        request_headers.update(headers)
    request = urllib.request.Request(full_url, headers=request_headers)

    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            status = int(getattr(response, "status", 200) or 200)
            headers_map = response.headers
            content_type = headers_map.get("Content-Type") if headers_map is not None else None
    except urllib.error.HTTPError as exc:
        status = int(exc.code)
        body = b""
        try:
            body = exc.read() or b""
        except Exception:  # noqa: BLE001 - body already lost, status is enough
            body = b""
        text = _decode_body(body, getattr(exc, "headers", None))
        snippet = _snippet(text)
        reason = snippet or str(getattr(exc, "reason", "") or "")
        error = f"HTTP {status}: {reason}" if reason else f"HTTP {status}"
        return HttpResult.failure(error, status=status)
    except (TimeoutError, socket.timeout):
        return HttpResult.failure(f"timeout after {timeout:g}s")
    except urllib.error.URLError as exc:
        reason = exc.reason
        if isinstance(reason, (TimeoutError, socket.timeout)) or "timed out" in str(reason).lower():
            return HttpResult.failure(f"timeout after {timeout:g}s")
        return HttpResult.failure(f"network error: {reason}")
    except (OSError, http.client.HTTPException) as exc:
        return HttpResult.failure(f"network error: {type(exc).__name__}: {exc}")
    except Exception as exc:  # noqa: BLE001 - never let an upstream bug 500 a route
        return HttpResult.failure(f"unexpected HTTP error: {type(exc).__name__}")

    elapsed_ms = int((time.perf_counter() - started) * 1000)
    if status >= 400:  # defensive: urlopen normally raises before reaching here
        return HttpResult.failure(f"HTTP {status}", status=status)

    text = _decode_body(raw, headers_map)
    try:
        data = json.loads(text)
    except (json.JSONDecodeError, ValueError):
        snippet = _snippet(text)
        error = f"non-JSON response (HTTP {status})"
        if snippet:
            error = f"{error}: {snippet}"
        return HttpResult.failure(error, status=status)

    return HttpResult(
        ok=True,
        data=data,
        status=status,
        elapsed_ms=elapsed_ms,
        content_type=content_type,
    )


def summarize_failure(result: HttpResult) -> str:
    """Short key-free summary for ``/api/integrations.last_error``."""
    if result.status is not None and result.status >= 400:
        return f"HTTP {result.status}"
    return _collapse(result.error or "request failed", limit=120)
