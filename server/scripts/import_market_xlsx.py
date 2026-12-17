"""Convert the user's wholesale apple price XLSX to a UTF-8 CSV used by server/market.

Run with a Python that has openpyxl (e.g. bundled runtime):
    python server/scripts/import_market_xlsx.py
The backend itself only needs the standard library and reads data/market/apple_prices_xlsx.csv.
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


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx", default=str(DEFAULT_XLSX))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args()
    xlsx = Path(args.xlsx)
    out = Path(args.out)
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
            vals = []
            for name in HEADERS:
                i = idx.get(name)
                v = r[i] if i is not None and i < len(r) else ""
                vals.append("" if v is None else str(v).strip())
            if not vals[6] or not vals[0]:
                continue
            w.writerow(vals)
            rows += 1
    wb.close()
    print(f"wrote {rows} rows -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
