"""Stateless HMAC-SHA256 bearer tokens.

Format: ``base64url(payload_json) + "." + base64url(hmac_sha256(payload_b64))``
with payload ``{"uid": int, "mode": "dev"|"wechat"|"password", "iat": int, "exp": int, "jti": str}``
(epoch seconds, 30 days by default).  No server-side session table: logout is a
client-side token drop, and verification is purely signature + expiry.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass

TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60
MAX_TOKEN_LENGTH = 4096


class TokenError(Exception):
    """Token missing / malformed / badly signed / expired."""

    def __init__(self, reason: str, expired: bool = False):
        super().__init__(reason)
        self.reason = reason
        self.expired = expired


@dataclass(frozen=True)
class TokenInfo:
    uid: int
    mode: str
    issued_at: int
    expires_at: int


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64decode(text: str) -> bytes:
    padded = text + "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(padded.encode("ascii"))


def _sign(secret: str, payload_b64: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256).digest()
    return _b64encode(digest)


def encode(payload: dict, secret: str) -> str:
    """Sign an arbitrary payload dict (used by :func:`issue` and tests)."""
    if not secret:
        raise ValueError("token secret must not be empty")
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False, sort_keys=True).encode("utf-8")
    payload_b64 = _b64encode(body)
    return f"{payload_b64}.{_sign(secret, payload_b64)}"


def issue(uid: int, mode: str, secret: str, ttl: int = TOKEN_TTL_SECONDS, now: int | None = None) -> str:
    """Create a signed token for ``uid`` valid for ``ttl`` seconds."""
    issued = int(now if now is not None else time.time())
    return encode(
        {"uid": int(uid), "mode": str(mode), "iat": issued, "exp": issued + int(ttl), "jti": secrets.token_urlsafe(9)},
        secret,
    )


def verify(token: str, secret: str, now: int | None = None) -> TokenInfo:
    """Validate signature + expiry; raises :class:`TokenError` with a short reason."""
    if not isinstance(token, str) or not token.strip():
        raise TokenError("missing token")
    token = token.strip()
    if len(token) > MAX_TOKEN_LENGTH or token.count(".") != 1:
        raise TokenError("malformed token")
    payload_b64, signature = token.split(".", 1)
    if not payload_b64 or not signature:
        raise TokenError("malformed token")
    try:
        expected = _sign(secret, payload_b64)
    except (UnicodeEncodeError, ValueError):
        raise TokenError("malformed token")
    if not hmac.compare_digest(expected, signature):
        raise TokenError("invalid token signature")
    try:
        payload = json.loads(_b64decode(payload_b64).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise TokenError("malformed token payload")
    if not isinstance(payload, dict):
        raise TokenError("malformed token payload")
    try:
        uid = int(payload["uid"])
        mode = str(payload.get("mode") or "")
        iat = int(payload.get("iat") or 0)
        exp = int(payload.get("exp") or 0)
    except (KeyError, TypeError, ValueError):
        raise TokenError("malformed token payload")
    if uid <= 0 or mode not in ("dev", "wechat", "password") or exp <= 0:
        raise TokenError("invalid token payload")
    current = int(now if now is not None else time.time())
    if exp <= current:
        raise TokenError("token expired", expired=True)
    if iat > current + 300:  # tolerate small clock skew
        raise TokenError("invalid token payload")
    return TokenInfo(uid=uid, mode=mode, issued_at=iat, expires_at=exp)
