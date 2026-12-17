"""Convert the user's wholesale apple price XLSX to a UTF-8 CSV used by server/market.

Run with a Python that has openpyxl (e.g. bundled runtime):
    python server/scripts/import_market_xlsx.py --xlsx "C:\\path\\apple.xlsx"
The backend itself only needs the standard library and reads data/market/apple_prices_xlsx.csv.
Supported headers: 平均价格/最低价格/最高价格/品种/市场表/市场名称 and a date column
(修改日期, or 创建日期/时间戳 fallback).
"""
from __future__ import annotations

import argparse
import csv
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_XLSX = ROOT / "server" / "data" / "market" / "apple_prices.xlsx"
DEFAULT_OUT = ROOT / "server" / "data" / "market" / "apple_prices_xlsx.csv"
HEADERS = ["平均价格", "最低价格", "最高价格", "品种", "市场表", "修改日期", "市场名称"]
DATE_FIELDS = ("修改日期", "创建日期", "时间戳")


def _cell(row, idx, name):
    i = idx.get(name)
    if i is None or i >= len(row):
        return ""
    value = row[i]
    return "" if value is None else str(value).strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx", default=str(DEFAULT_XLSX))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args()
    xlsx = Path(args.xlsx)
    out = Path(args.out)
    if not xlsx.is_file():
        raise SystemExit(f"XLSX not found: {xlsx}")
    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    ws = wb.worksheets[0]
    it = ws.iter_rows(values_only=True)
    header = [str(c).strip() if c is not None else "" for c in next(it)]
    idx = {h: i for i, h in enumerate(header)}
    rows = 0
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(HEADERS)
        for r in it:
            if r is None:
                continue
            market = _cell(r, idx, "市场名称")
            avg = _cell(r, idx, "平均价格")
            if not market or not avg:
                continue
            date_value = ""
            for name in DATE_FIELDS:
                date_value = _cell(r, idx, name)
                if date_value:
                    break
            w.writerow(
                [
                    avg,
                    _cell(r, idx, "最低价格"),
                    _cell(r, idx, "最高价格"),
                    _cell(r, idx, "品种"),
                    _cell(r, idx, "市场表"),
                    date_value,
                    market,
                ]
            )
            rows += 1
    wb.close()
    print(f"wrote {rows} rows -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
