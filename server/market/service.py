"""User-provided apple wholesale price CSV (read-only) -> normalized market service.

Data facts (see docs/assets/MARKET_DATA.md):
- Source: user supplied XLSX (converted CSV), 23,248 rows / 113 markets / 30 varieties.
- Records: 2026-01-01 .. 2026-12-31 (user's latest replacement; not a real-time feed).
- Wholesale market average/min/max price, unit: 元/公斤 (yuan per kg).
- No city column in the CSV: province/city are inferred from the market name
  with a conservative token dictionary; unknown markets stay province/city ''.

Only real CSV records are returned. No forecast / synthetic fallback is built.
"""

from __future__ import annotations

import csv
import os
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

UNIT = "元/公斤"
CSV_NAME = "2026全国各城市批发市场苹果价格信息.xlsx"


def _note(data: dict[str, Any]) -> str:
    return (
        "用户提供的批发市场苹果价格表（.xlsx，已转成 CSV 供后端读取）；"
        f"实际记录日期为 {data.get('date_min', '')} 至 {data.get('date_max', '')}；"
        "价格为批发市场均价，单位 元/公斤，不是产地收购价。"
    )

SERVER_DIR = Path(__file__).resolve().parent.parent
WORKSPACE_DIR = SERVER_DIR.parent
DEFAULT_XLSX_CSV = SERVER_DIR / "data" / "market" / "apple_prices_xlsx.csv"
DEFAULT_CSV = SERVER_DIR / "data" / "market" / "apple_prices.csv"
FALLBACK_CSV = WORKSPACE_DIR / CSV_NAME

# config variety key -> CSV variety name
VARIETY_KEY_TO_CSV = {
    "fuji": "富士",
    "gala": "嘎啦",
    "qinguan": "秦冠",
    "huaniu": "花牛",
    "venus": "维纳斯黄金",
    "ruixue": "瑞雪",
}
VARIETY_ALIASES = {"嘎拉": "嘎啦", "红富士": "富士"}

# 18 reference apple regions (mirrors miniprogram/config/index.js REGIONS)
REGIONS = {
    "yantai": ("山东省", "烟台市"),
    "yiyuan": ("山东省", "淄博市"),
    "luochuan": ("陕西省", "延安市"),
    "baishui": ("陕西省", "渭南市"),
    "jingning": ("甘肃省", "平凉市"),
    "tianshui": ("甘肃省", "天水市"),
    "aksu": ("新疆维吾尔自治区", "阿克苏地区"),
    "yili": ("新疆维吾尔自治区", "伊犁哈萨克自治州"),
    "shunping": ("河北省", "保定市"),
    "changli": ("河北省", "秦皇岛市"),
    "linyi": ("山西省", "运城市"),
    "jixian": ("山西省", "临汾市"),
    "lingbao": ("河南省", "三门峡市"),
    "wafangdian": ("辽宁省", "大连市"),
    "zhaotong": ("云南省", "昭通市"),
    "yanyuan": ("四川省", "凉山彝族自治州"),
    "zhongwei": ("宁夏回族自治区", "中卫市"),
    "ledu": ("青海省", "海东市"),
}

PROVINCE_ALIASES = {
    "北京": "北京市",
    "天津": "天津市",
    "上海": "上海市",
    "重庆": "重庆市",
    "河北": "河北省",
    "山西": "山西省",
    "辽宁": "辽宁省",
    "吉林": "吉林省",
    "黑龙江": "黑龙江省",
    "江苏": "江苏省",
    "浙江": "浙江省",
    "安徽": "安徽省",
    "福建": "福建省",
    "江西": "江西省",
    "山东": "山东省",
    "河南": "河南省",
    "湖北": "湖北省",
    "湖南": "湖南省",
    "广东": "广东省",
    "广西": "广西壮族自治区",
    "海南": "海南省",
    "四川": "四川省",
    "贵州": "贵州省",
    "云南": "云南省",
    "西藏": "西藏自治区",
    "陕西": "陕西省",
    "甘肃": "甘肃省",
    "青海": "青海省",
    "宁夏": "宁夏回族自治区",
    "新疆": "新疆维吾尔自治区",
    "内蒙古": "内蒙古自治区",
    "内蒙": "内蒙古自治区",
}

# city token -> province (full). Municipality tokens map to their own province.
CITY_TO_PROVINCE = {
    "北京": "北京市",
    "天津": "天津市",
    "上海": "上海市",
    "重庆": "重庆市",
    # 山东
    "青岛": "山东省",
    "济南": "山东省",
    "烟台": "山东省",
    "淄博": "山东省",
    "威海": "山东省",
    "滕州": "山东省",
    "金乡": "山东省",
    "潍坊": "山东省",
    "临沂": "山东省",
    # 山西
    "太原": "山西省",
    "运城": "山西省",
    "临汾": "山西省",
    "长治": "山西省",
    "晋城": "山西省",
    "大同": "山西省",
    "汾阳": "山西省",
    # 河北
    "石家庄": "河北省",
    "张家口": "河北省",
    "怀来": "河北省",
    "保定": "河北省",
    "秦皇岛": "河北省",
    "昌黎": "河北省",
    "邯郸": "河北省",
    "馆陶": "河北省",
    "魏县": "河北省",
    "高邑": "河北省",
    # 江苏
    "无锡": "江苏省",
    "南京": "江苏省",
    "徐州": "江苏省",
    "常州": "江苏省",
    "丰县": "江苏省",
    "凌家塘": "江苏省",
    # 浙江
    "杭州": "浙江省",
    "金华": "浙江省",
    "嘉兴": "浙江省",
    "义乌": "浙江省",
    # 安徽
    "合肥": "安徽省",
    "马鞍山": "安徽省",
    "淮北": "安徽省",
    "亳州": "安徽省",
    "阜阳": "安徽省",
    "蚌埠": "安徽省",
    "舒城": "安徽省",
    # 江西
    "赣州": "江西省",
    # 河南
    "郑州": "河南省",
    "商丘": "河南省",
    "南阳": "河南省",
    "周口": "河南省",
    "三门峡": "河南省",
    "万邦": "河南省",
    # 湖北
    "武汉": "湖北省",
    "孝感": "湖北省",
    "浠水": "湖北省",
    # 湖南
    "长沙": "湖南省",
    # 广东
    "广州": "广东省",
    "江门": "广东省",
    "汕头": "广东省",
    # 广西
    "南宁": "广西壮族自治区",
    "柳州": "广西壮族自治区",
    "柳邕": "广西壮族自治区",
    # 四川
    "成都": "四川省",
    "广安": "四川省",
    "雅安": "四川省",
    "达州": "四川省",
    # 贵州 / 云南
    "贵阳": "贵州省",
    "昆明": "云南省",
    "昭通": "云南省",
    # 陕西
    "西安": "陕西省",
    "延安": "陕西省",
    "渭南": "陕西省",
    # 甘肃 / 青海 / 宁夏
    "兰州": "甘肃省",
    "酒泉": "甘肃省",
    "平凉": "甘肃省",
    "天水": "甘肃省",
    "西宁": "青海省",
    "海东": "青海省",
    "银川": "宁夏回族自治区",
    "吴忠": "宁夏回族自治区",
    "中卫": "宁夏回族自治区",
    # 新疆
    "乌鲁木齐": "新疆维吾尔自治区",
    "阿克苏": "新疆维吾尔自治区",
    "焉耆": "新疆维吾尔自治区",
    "克拉玛依": "新疆维吾尔自治区",
    "伊犁": "新疆维吾尔自治区",
    # 内蒙古
    "呼和浩特": "内蒙古自治区",
    "包头": "内蒙古自治区",
    "巴彦淖尔": "内蒙古自治区",
    "赤峰": "内蒙古自治区",
    "通辽": "内蒙古自治区",
    # 辽宁 / 吉林 / 黑龙江
    "沈阳": "辽宁省",
    "大连": "辽宁省",
    "朝阳": "辽宁省",
    "锦州": "辽宁省",
    "长春": "吉林省",
    "辽源": "吉林省",
    "哈尔滨": "黑龙江省",
    "牡丹江": "黑龙江省",
    "福建": "福建省",
    "厦门": "福建省",
    "海口": "海南省",
}

# a few market names without a clear administrative token
MARKET_OVERRIDES = {
    "两湖绿谷物流股份有限公司": ("湖北省", ""),
    "红星实业集团有限公司红星": ("湖南省", "长沙市"),
    "金乡凯盛国际农产品物流园": ("山东省", "金乡县"),
}

_PROVINCE_TOKENS = sorted(
    [(alias, full) for alias, full in PROVINCE_ALIASES.items()],
    key=lambda item: len(item[0]),
    reverse=True,
)
_CITY_TOKENS = sorted(CITY_TO_PROVINCE.keys(), key=len, reverse=True)


def _full_city(token: str) -> str:
    if token in ("北京", "天津", "上海", "重庆"):
        return token + "市"
    suffix = {
        "阿克苏": "地区",
        "伊犁": "哈萨克自治州",
        "巴彦淖尔": "市",
        "凉山": "彝族自治州",
        "海东": "市",
        "中卫": "市",
        "吐鲁番": "市",
    }
    return token + suffix.get(token, "市")


def _norm_city(value: Any) -> str:
    s = str(value or "").strip()
    for suffix in ("维吾尔自治区", "壮族自治区", "回族自治区", "自治区", "自治州", "地区", "市", "州", "盟"):
        if s.endswith(suffix) and len(s) > len(suffix):
            s = s[: -len(suffix)]
    return s


def _infer_province_city(name: str) -> tuple[str, str]:
    """Conservative province/city inference from a market name."""
    name = str(name or "").strip()
    for override, value in MARKET_OVERRIDES.items():
        if override in name:
            return value
    province = ""
    for token, full in _PROVINCE_TOKENS:
        if token in name:
            province = full
            break
    city = ""
    for token in _CITY_TOKENS:
        if token not in name:
            continue
        p = CITY_TO_PROVINCE[token]
        if province and p != province:
            continue
        city = _full_city(token)
        if not province:
            province = p
        break
    if province in ("北京市", "天津市", "上海市", "重庆市") and not city:
        city = province
    return province, city


def _parse_date(row: dict[str, str]) -> str:
    for key in ("修改日期", "创建日期", "时间戳"):
        raw = str(row.get(key) or "").strip()
        if len(raw) >= 10:
            try:
                return datetime.fromisoformat(raw[:19]).strftime("%Y-%m-%d")
            except ValueError:
                try:
                    return datetime.strptime(raw[:10], "%Y-%m-%d").strftime("%Y-%m-%d")
                except ValueError:
                    continue
    return ""


def _to_float(value: Any) -> float | None:
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    if number < 0 or number != number:
        return None
    return round(number, 2)


def _norm_variety(value: Any) -> str:
    s = str(value or "").strip()
    return VARIETY_ALIASES.get(s, s)


def _csv_path() -> Path:
    env = str(os.environ.get("MARKET_CSV_PATH") or "").strip()
    if env:
        return Path(env)
    if DEFAULT_XLSX_CSV.is_file():
        return DEFAULT_XLSX_CSV
    if DEFAULT_CSV.is_file():
        return DEFAULT_CSV
    return FALLBACK_CSV


_CACHE: dict[str, Any] | None = None


def _load() -> dict[str, Any]:
    global _CACHE
    if _CACHE is not None:
        return _CACHE
    path = _csv_path()
    if not path.is_file():
        raise FileNotFoundError(f"market CSV not found: {path.name}")
    text = None
    for enc in ("gbk", "gb18030", "utf-8-sig"):
        try:
            text = path.read_text(encoding=enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise ValueError("market CSV encoding is not recognized (expected GBK)")
    reader = csv.DictReader(text.splitlines())
    rows: list[dict[str, Any]] = []
    market_meta: dict[str, dict[str, Any]] = {}
    rows_by_mv: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    date_min = ""
    date_max = ""
    today = datetime.now().date().isoformat()
    for raw in reader:
        market = str(raw.get("市场名称") or "").strip()
        variety = _norm_variety(raw.get("品种"))
        date = _parse_date(raw)
        avg = _to_float(raw.get("平均价格"))
        if not market or not variety or not date or avg is None:
            continue
        # 用户表格里可能包含未来日期（例如 12/31）；行情页不应把未来价格当“最新”。
        if date > today:
            continue
        low = _to_float(raw.get("最低价格"))
        high = _to_float(raw.get("最高价格"))
        if low is None:
            low = avg
        if high is None:
            high = avg
        row = {
            "market": market,
            "market_id": str(raw.get("市场表") or "").strip(),
            "variety": variety,
            "date": date,
            "avg": avg,
            "min": low,
            "max": high,
        }
        rows.append(row)
        rows_by_mv[(market, variety)].append(row)
        if not date_min or date < date_min:
            date_min = date
        if not date_max or date > date_max:
            date_max = date
        if market not in market_meta:
            province, city = _infer_province_city(market)
            market_meta[market] = {
                "province": province,
                "city": city,
                "market_id": row["market_id"],
            }

    # per (market, variety): daily aggregates sorted ascending
    series: dict[tuple[str, str], list[dict[str, Any]]] = {}
    latest_by_mv: dict[tuple[str, str], dict[str, Any]] = {}
    variety_stats: dict[str, dict[str, Any]] = {}
    for key, rs in rows_by_mv.items():
        by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for r in rs:
            by_date[r["date"]].append(r)
        points: list[dict[str, Any]] = []
        for date in sorted(by_date):
            items = by_date[date]
            points.append(
                {
                    "date": date,
                    "avg": round(sum(i["avg"] for i in items) / len(items), 2),
                    "min": round(min(i["min"] for i in items), 2),
                    "max": round(max(i["max"] for i in items), 2),
                }
            )
        series[key] = points
        latest_by_mv[key] = points[-1]
        variety = key[1]
        stat = variety_stats.setdefault(variety, {"rows": 0, "latest": "", "markets": set()})
        stat["rows"] += len(rs)
        stat["markets"].add(key[0])
        if points[-1]["date"] > stat["latest"]:
            stat["latest"] = points[-1]["date"]

    available = [
        {
            "name": name,
            "rows": stat["rows"],
            "markets": len(stat["markets"]),
            "latest_date": stat["latest"],
        }
        for name, stat in variety_stats.items()
    ]
    available.sort(key=lambda item: (-item["rows"], item["name"]))

    _CACHE = {
        "path": path,
        "rows": rows,
        "row_count": len(rows),
        "market_meta": market_meta,
        "market_count": len(market_meta),
        "series": series,
        "latest_by_mv": latest_by_mv,
        "available": available,
        "date_min": date_min,
        "date_max": date_max,
        "latest_date": date_max,
        "name": CSV_NAME,
    }
    return _CACHE


def dataset_summary() -> dict[str, Any]:
    data = _load()
    return {
        "name": data["name"],
        "row_count": data["row_count"],
        "market_count": data["market_count"],
        "variety_count": len(data["available"]),
        "date_min": data["date_min"],
        "date_max": data["date_max"],
        "latest_date": data["latest_date"],
        "unit": UNIT,
        "note": _note(data),
    }


def meta() -> dict[str, Any]:
    data = _load()
    return {
        "ok": True,
        "source": "user_csv",
        "dataset": dataset_summary(),
        "regions": [
            {"key": key, "province": value[0], "city": value[1]}
            for key, value in REGIONS.items()
        ],
        "available_varieties": data["available"],
    }


def _detect_location_text(text: str) -> tuple[str, str]:
    """Find province/city tokens in a free-form location text/address."""
    text = str(text or "").strip()
    if not text:
        return "", ""
    province = ""
    for token, full in _PROVINCE_TOKENS:
        if token in text:
            province = full
            break
    city = ""
    for token in _CITY_TOKENS:
        if token not in text:
            continue
        p = CITY_TO_PROVINCE[token]
        if province and p != province:
            continue
        city = _full_city(token)
        if not province:
            province = p
        break
    if province in ("北京市", "天津市", "上海市", "重庆市") and not city:
        city = province
    return province, city


def _resolve_location(
    region: str, city: str, province: str, address: str
) -> tuple[str, str, str]:
    """Return (target_province, target_city, label) from query/region/address.

    Priority: city/address actual-location tokens > region city/province.
    """
    base_province, base_city = REGIONS.get(str(region or "").strip(), ("", ""))
    target_province, target_city = base_province, base_city

    actual_text = " ".join([str(city or "").strip(), str(address or "").strip()]).strip()
    a_province, a_city = _detect_location_text(actual_text)
    if a_city or a_province:
        if a_city:
            target_city = a_city
            target_province = CITY_TO_PROVINCE.get(_norm_city(a_city), target_province or a_province)
        else:
            target_province = a_province or target_province
            if base_city and target_province != base_province:
                target_city = ""
    # explicit province param is a fallback/override only if still unknown
    p_province, p_city = _detect_location_text(str(province or "").strip())
    if p_province or p_city:
        if target_city:
            # keep more specific city unless its province conflicts
            if target_province and (p_province or CITY_TO_PROVINCE.get(_norm_city(target_city), "")) not in ("", target_province):
                target_province, target_city = p_province, p_city
        elif not target_province:
            target_province, target_city = p_province, p_city

    label = "全国"
    if target_city:
        label = target_city
    elif target_province:
        label = target_province
    return target_province, target_city, label


def quotes(
    region: str = "",
    variety: str = "",
    city: str = "",
    province: str = "",
    address: str = "",
    limit: int = 10,
) -> dict[str, Any]:
    data = _load()
    limit = max(1, min(50, int(limit or 10)))
    raw_variety = str(variety or "").strip() or "fuji"
    csv_variety = VARIETY_KEY_TO_CSV.get(raw_variety, _norm_variety(raw_variety))
    available = data["available"]
    available_names = [item["name"] for item in available]

    base = {
        "ok": True,
        "source": "user_csv",
        "dataset": dataset_summary(),
        "variety": {
            "key": raw_variety,
            "input": raw_variety,
            "csv_name": csv_variety,
            "supported": True,
            "available_varieties": available_names,
        },
    }
    base["location"] = {}
    base["selected"] = None
    base["markets"] = []
    base["reason"] = ""
    base["warnings"] = [
        f"用户数据表最新记录日期为 {data.get('latest_date') or data.get('date_max')}（记录范围 {data.get('date_min')} 至 {data.get('date_max')}）。",
        "数据为批发市场均价（元/公斤），不是产地收购价；历史/数据表价格不代表当前各地实际收购价。",
    ]

    target_province, target_city, label = _resolve_location(region, city, province, address)
    base["location"] = {
        "province": target_province,
        "city": target_city,
        "label": label,
        "match_level": "national",
    }

    if csv_variety not in available_names:
        base["variety"]["supported"] = False
        base["reason"] = (
            f"CSV 中没有「{csv_variety}」的苹果价格记录；可换选："
            + "、".join(available_names[:8])
            + (" 等" if len(available_names) > 8 else "")
        )
        return base

    # candidates: markets that have this variety
    candidates: list[dict[str, Any]] = []
    for market, meta_item in data["market_meta"].items():
        key = (market, csv_variety)
        latest = data["latest_by_mv"].get(key)
        if latest is None:
            continue
        mp, mc = meta_item["province"], meta_item["city"]
        score = 0
        if target_city and mc and _norm_city(mc) == _norm_city(target_city):
            score = 2
        elif target_province and mp and mp == target_province:
            score = 1
        candidates.append(
            {
                "market": market,
                "market_id": meta_item.get("market_id", ""),
                "province": mp,
                "city": mc,
                "latest": latest,
                "_score": score,
                "_points": data["series"][key],
            }
        )

    if not candidates:
        base["reason"] = f"CSV 中「{csv_variety}」暂无可用市场记录"
        return base

    matched = [c for c in candidates if c["_score"] > 0]
    pool = matched if matched else candidates
    pool.sort(key=lambda c: (-c["_score"], _neg_date(c["latest"]["date"]), c["market"]))
    selected_raw = pool[0]
    match_level = {2: "city", 1: "province"}.get(selected_raw["_score"], "national")
    base["location"]["match_level"] = match_level

    points = selected_raw["_points"]
    history = points[-30:]
    latest = history[-1]
    previous = history[-2] if len(history) > 1 else None
    amount = 0.0
    pct = 0.0
    if previous and previous.get("avg"):
        amount = round(latest["avg"] - previous["avg"], 2)
        pct = round(amount / previous["avg"] * 100, 2)

    base["selected"] = {
        "market": selected_raw["market"],
        "market_id": selected_raw["market_id"],
        "province": selected_raw["province"],
        "city": selected_raw["city"],
        "variety": raw_variety,
        "csv_name": csv_variety,
        "latest": dict(latest, unit=UNIT),
        "previous": dict(previous) if previous else None,
        "change": {"amount": amount, "pct": pct},
        "history": history,
    }
    markets_out: list[dict[str, Any]] = []
    for c in pool[:limit]:
        markets_out.append(
            {
                "market": c["market"],
                "market_id": c["market_id"],
                "province": c["province"],
                "city": c["city"],
                "latest": dict(c["latest"], unit=UNIT),
                "history_count": len(c["_points"]),
            }
        )
    base["markets"] = markets_out
    if match_level == "national":
        base["reason"] = "未匹配到用户位置所在城市/省份的行情，以下为全国 CSV 市场中最新记录（非本地行情）。"
    return base


def _neg_date(date: str) -> str:
    """Sort key: later dates first when combined with reverse? Use inverted numeric."""
    try:
        dt = datetime.strptime(date, "%Y-%m-%d")
    except ValueError:
        return "0000-00-00"
    return f"{9999 - dt.year:04d}-{12 - dt.month:02d}-{31 - dt.day:02d}"


def clear_cache() -> None:
    global _CACHE
    _CACHE = None
