"""WeChat mini-program login (``jscode2session``) via the stdlib HTTP helper.

``WECHAT_APPID`` + ``WECHAT_SECRET`` are used only here.  Request URLs (which
carry the secret) are never echoed in errors; upstream bodies are redacted.
"""

from __future__ import annotations

from dataclasses import dataclass

from integrations import http

CODE2SESSION_PATH = "/sns/jscode2session"


@dataclass
class WechatResult:
    ok: bool
    openid: str = ""
    unionid: str = ""
    error: str = ""
    errcode: int | None = None
    # session_key is deliberately NOT stored or logged by this backend.


def jscode2session(appid: str, secret: str, code: str, api_base: str, timeout: float = 8.0) -> WechatResult:
    """Exchange a ``wx.login`` code for an openid; never raises, never leaks secrets."""
    if not appid or not secret:
        return WechatResult(ok=False, error="wechat credentials not configured")
    url = f"{api_base.rstrip('/')}{CODE2SESSION_PATH}"
    result = http.get_json(
        url,
        params={
            "appid": appid,
            "secret": secret,
            "js_code": code,
            "grant_type": "authorization_code",
        },
        timeout=timeout,
    )
    if not result.ok:
        error = http.redact(result.error or "wechat request failed", [secret]) or "wechat request failed"
        return WechatResult(ok=False, error=error)

    data = result.data
    if not isinstance(data, dict):
        return WechatResult(ok=False, error="wechat returned an unexpected response")

    errcode_raw = data.get("errcode")
    try:
        errcode = int(errcode_raw) if errcode_raw not in (None, "") else 0
    except (TypeError, ValueError):
        errcode = None
    openid = str(data.get("openid") or "").strip()
    errmsg = http.redact(str(data.get("errmsg") or ""), [secret]) or ""

    if errcode not in (0, None):
        detail = f"wechat error {errcode}" + (f": {errmsg}" if errmsg else "")
        return WechatResult(ok=False, error=detail[:240], errcode=errcode)
    if not openid:
        return WechatResult(ok=False, error="wechat response did not include an openid")
    return WechatResult(
        ok=True,
        openid=openid,
        unionid=str(data.get("unionid") or ""),
        errcode=0,
    )
