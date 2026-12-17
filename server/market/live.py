"""Live/recent apple wholesale quotes from Beijing Xinfadi (public website API).

The user's xlsx/CSV history ends at 2023-07-05.  To show a genuinely recent
date (today), this module reads the public Xinfadi daily price endpoint
(``getPriceData.html``, POST form) and returns today's apple quotes in
元/斤.  It is a *Beijing Xinfadi wholesale market* reference, not the user's
local farm-gate purchase price.  Upstream failures are returned as
``ok: false`` and never fabricate data.

No third-party dependency: stdlib urllib only.  Results cached in memory.
"""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from typing import Any

XINFADI_URL = "http://www.xinfadi.com.cn/getPriceData.html"
SOURCE_LABEL = "北京新发地官网"
MARKET = "北京新发地农产品批发市场"
UNIT = "元/斤"
NOTE = (
    "北京新发地农产品批发市场公开报价（元/斤，批发价，每日更新）；"
    "属于北京批发市场参考价，不是用户所在地的果园收购价。"
)
CACHE_TTL_SECONDS = 20 * 60

_APPLE_WORDS = (
    "苹果",
    "富士",
    "花牛",
    "嘎啦",
    "国光",
    "元帅",
    "蛇果",
    "阿克苏",
    "寒富",
    "秦冠",
    "金帅",
    "香蕉",
    "沙果",
    "乔纳金",
    "姬娜",
    "王林",
    "瑞雪",
    "维纳斯",
    "红星",
    "青",
)
_PRIORITY = [
    "富士",
    "红富士",
    "花牛",
    "嘎啦",
    "国光",
    "黄元帅",
    "寒富",
    "新疆阿克苏",
    "阿克苏",
    "丑苹果",
    "秦冠",
    "金帅",
    "黄香蕉",
    "蛇果",
    "红星",
    "瑞雪",
    "维纳斯黄金",
]
_cache: dict[str, Any] = {"at": 0.0, "date": "", "value": None}


def _is_apple(row: dict[str, Any]) -> bool:
    pcat = str(row.get("prodPcat") or "").strip()
    name = str(row.get("prodName") or "").strip()
    if pcat == "苹果类":
        return True
    # Some rows omit prodPcat; fall back to well-known apple variety names but
    # exclude obvious non-apple products (bananas, pears, fish "红星斑", ...).
    if any(bad in name for bad in ("香蕉", "梨", "斑", "桃", "葡萄", "橙", "柚", "莓")):
        return False
    return any(word in name for word in _APPLE_WORDS if word not in ("青", "红星"))


def _price(value: Any) -> float | None:
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    if number != number or number < 0:
        return None
    return round(number, 2)


def _http_post(form: dict[str, str], timeout: float = 12.0) -> dict[str, Any]:
    data = urllib.parse.urlencode(form).encode("utf-8")
    req = urllib.request.Request(
        XINFADI_URL,
        data=data,
        method="POST",
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GuoshiApple/1.0",
            "Referer": "http://www.xinfadi.com.cn/index.html",
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "Accept": "application/json, text/plain, */*",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    return json.loads(raw)


def _fetch_day(date: str) -> list[dict[str, Any]]:
    payload = _http_post(
        {
            "limit": "1000",
            "current": "1",
            "pubDateStartTime": date,
            "pubDateEndTime": date,
            "prodPcatid": "",
            "prodCatid": "",
            "prodName": "",
        }
    )
    rows = payload.get("list") if isinstance(payload, dict) else None
    return rows if isinstance(rows, list) else []


def _normalise_items(rows: list[dict[str, Any]], date: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict) or not _is_apple(row):
            continue
        name = str(row.get("prodName") or "").strip()
        avg = _price(row.get("avgPrice"))
        if not name or avg is None:
            continue
        low = _price(row.get("lowPrice"))
        high = _price(row.get("highPrice"))
        spec = str(row.get("specInfo") or "").strip()
        place = str(row.get("place") or "").strip()
        row_date = str(row.get("pubDate") or date)[:10]
        items.append(
            {
                "name": name,
                "spec": spec,
                "place": place,
                "avg": avg,
                "low": low if low is not None else avg,
                "high": high if high is not None else avg,
                "unit": UNIT,
                "date": row_date,
            }
        )
    items.sort(key=lambda item: (_priority(item["name"]), item["name"], item["spec"]))
    return items


def _priority(name: str) -> int:
    for idx, word in enumerate(_PRIORITY):
        if word in name:
            return idx
    return len(_PRIORITY)


def live_quotes(force: bool = False) -> dict[str, Any]:
    """Return today's (or most recent available) Xinfadi apple quotes."""
    now = datetime.now().astimezone()
    today = now.strftime("%Y-%m-%d")
    if (
        not force
        and _cache["value"] is not None
        and _cache["date"] == today
        and time.time() - _cache["at"] < CACHE_TTL_SECONDS
    ):
        return _cache["value"]

    last_error = ""
    for offset in range(0, 7):
        day = (now - timedelta(days=offset)).strftime("%Y-%m-%d")
        try:
            rows = _fetch_day(day)
        except Exception as exc:  # noqa: BLE001 - upstream failures are data, not 500s
            last_error = f"{type(exc).__name__}: {exc}"
            continue
        items = _normalise_items(rows, day)
        if not items:
            continue
        result = {
            "ok": True,
            "source": "xinfadi",
            "sourceLabel": SOURCE_LABEL,
            "market": MARKET,
            "date": day,
            "updatedAt": day,
            "fetchedAt": now.isoformat(timespec="seconds"),
            "unit": UNIT,
            "items": items[:40],
            "count": len(items),
            "note": NOTE,
            "reason": "",
        }
        _cache.update({"at": time.time(), "date": today, "value": result})
        return result

    reason = "新发地最新行情暂不可用"
    if last_error:
        reason += "：" + last_error[:160]
    return {
        "ok": False,
        "source": "xinfadi",
        "sourceLabel": SOURCE_LABEL,
        "market": MARKET,
        "date": "",
        "unit": UNIT,
        "items": [],
        "count": 0,
        "note": NOTE,
        "reason": reason,
    }


def clear_cache() -> None:
    _cache.update({"at": 0.0, "date": "", "value": None})
