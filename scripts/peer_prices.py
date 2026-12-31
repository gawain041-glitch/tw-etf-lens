"""TWSE closing prices for the current listed Taiwan equity ETF universe."""
from datetime import date
from decimal import Decimal
from pathlib import Path
import json
import re
import time
import unicodedata

import requests

DATA = Path(__file__).resolve().parents[1] / "data"
URL = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json&date="


def source(day):
    return URL + date.fromisoformat(day).strftime("%Y%m%d")


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def name_key(name):
    text = unicodedata.normalize("NFKC", str(name)).replace("臺", "台").upper()
    return re.sub(r"(?:ETF(?:基金)?)?$", "", re.sub(r"[\s*]", "", text))


def number(cell, ceiling=100000000):
    s = str(cell).strip()
    if not re.fullmatch(r"(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,6})?", s):
        return None
    n = Decimal(s.replace(",", ""))
    return float(n) if 0 < n < ceiling else None


# Exact short names observed on TWSE alongside the issuer's catalog labels.
ALIASES = {
    "00733": ("臺灣中小A級動能50 ETF基金", "富邦臺灣中小"),
    "00936": ("台新永續高息中小型ETF", "台新永續高息中小"),
    "00947": ("台新臺灣IC設計動能ETF基金", "台新臺灣IC設計"),
    "00962": ("台新AI優息動能基金", "台新AI優息動能"),
    "009804": ("聯邦台灣精彩50ETF基金", "聯邦台精彩50"),
}


def parse_report(payload, day, names, minimum=500):
    require(payload.get("stat") == "OK" and payload.get("date") == day.replace("-", ""),
            "證交所報表狀態或日期不符")
    tables = payload["tables"]
    quotes = [t for t in tables if "證券代號" in (t.get("fields") or []) and "收盤價" in t["fields"]]
    require(len(quotes) == 1, "上市行情表不唯一")
    table = quotes[0]
    fields = [str(k).strip() for k in table["fields"]]
    rows = table["data"]
    require(len(rows) >= minimum and len(rows) == int(table.get("total", len(rows))), "上市行情筆數不足")
    for field in ("證券代號", "證券名稱", "收盤價", "成交股數"):
        require(fields.count(field) == 1, "缺少或重複欄位 " + field)
    ci, ni, pi, vi = map(fields.index, ("證券代號", "證券名稱", "收盤價", "成交股數"))
    signs = [i for i, s in enumerate(fields) if "漲跌" in s and "+" in s]
    require(len(signs) == 1, "缺少漲跌符號")
    seen, prices, flags, problems = set(), {}, {}, []
    for row in rows:
        require(len(row) == len(fields), "行情欄位數不符")
        code = str(row[ci]).strip()
        if code not in names:
            continue
        require(code not in seen, "代號重複 " + code)
        seen.add(code)
        alias = ALIASES.get(code)
        expected = alias[1] if alias and names[code] == alias[0] else names[code]
        if not name_key(row[ni]) or name_key(row[ni]) not in (name_key(expected), name_key(names[code])):
            problems.append(code + " 證券簡稱待核 " + str(row[ni])[:25])
            continue
        sign = re.sub(r"<[^>]+>", "", str(row[signs[0]] or "")).strip()
        if sign not in ("", "+", "-", "＋", "－", "−"):
            flags[code] = sign[:16]
        close = number(row[pi])
        volume = number(row[vi], 10**13)
        if close is None or volume is None or not volume.is_integer():
            problems.append(code + " 無有效成交或收盤")
            continue
        prices[code] = close
    require(prices, "未取得已核對 ETF 收盤")
    absent = sorted(set(names) - seen)
    if absent:
        problems.append("報表未列 " + "、".join(absent))
    taiex = None
    for t in tables:
        for r in t.get("data") or []:
            if len(r) >= 2 and str(r[0]).strip() == "發行量加權股價指數":
                taiex = number(r[1])
                break
        if taiex:
            break
    return prices, flags, taiex, problems


def build(session, days, names, research, previous, sleep=time.sleep, minimum=500):
    days = sorted(set(days))[-60:]
    require(days and names, "缺少交易日或上市商品")
    out = dict(dates=days, prices={c: {} for c in sorted(names)}, flags={},
               sources={}, taiex={}, warnings=[])
    calls = 0
    failures = 0
    for day in reversed(days):
        url = source(day)
        require(day == date.fromisoformat(day).isoformat(), "無效交易日")
        saved = previous.get("sources", {}).get(day) == url
        prices, flags, taiex, warnings = {}, {}, None, []
        if saved:
            for code in names:
                value = number(previous.get("prices", {}).get(code, {}).get(day))
                if value:
                    prices[code] = value
                    sign = previous.get("flags", {}).get(code, {}).get(day)
                    if sign:
                        flags[code] = sign
            taiex = number(previous.get("taiex", {}).get(day))
        # Never download a complete session again. Limit repeated requests for
        # suspended or recently listed products to the most recent sessions.
        refresh = not saved or (len(prices) < len(names) and day in days[-2:])
        if refresh and failures < 3:
            if calls:
                sleep(1.6)
            calls += 1
            try:
                response = session.get(url, timeout=(6, 25), allow_redirects=False)
                if response.status_code in (403, 429):
                    failures = 3
                response.raise_for_status()
                response.encoding = "utf-8"
                observed, signs, index_value, notes = parse_report(response.json(), day, names, minimum)
                warnings.extend(notes)
                failures = 0
                for code, price in observed.items():
                    if code in prices and (price != prices[code] or signs.get(code) != flags.get(code)):
                        warnings.append(code + " 與原行情衝突，留空待查")
                        prices.pop(code)
                        flags.pop(code, None)
                        continue
                    prices[code] = price
                    if code in signs:
                        flags[code] = signs[code]
                taiex = index_value or taiex
            except (ValueError, KeyError, TypeError, IndexError, requests.RequestException) as exc:
                failures += 1
                reason = str(exc)[:120] if isinstance(exc, ValueError) else type(exc).__name__
                warnings.append("取得行情失敗 " + reason)
        elif refresh:
            warnings.append("暫停後續請求")
        for code, price in prices.items():
            check = research.get("quote", {}).get(code, {}).get(day)
            if check is not None and number(check) != price:
                warnings.append(code + " 與既有 ETF 收盤不符，留空待查")
                continue
            out["prices"][code][day] = price
            if code in flags:
                out["flags"].setdefault(code, {})[day] = flags[code]
        if prices:
            out["sources"][day] = url
            if taiex:
                out["taiex"][day] = taiex
        if not warnings and len(prices) < len(names):
            warnings.append("缺收盤 " + "、".join(sorted(set(names)-prices.keys())))
        out["warnings"].extend(day + " " + m for m in warnings)
    return out


def main():
    def read(path):
        return json.loads((DATA / path).read_text("utf-8"))
    snapshot = read("snapshot.json")
    index = read("history/index.json")
    days = [r["date"] for r in index["dates"]]
    require(days and max(days) == index["latest"] == snapshot["rankingDate"], "快照與交易日不符")
    names = {}
    for code, fund in snapshot["funds"].items():
        if fund["market"] != "上市":
            continue
        require(code == fund["code"] and re.fullmatch(r"00\d{2,4}[A-Z]?", code)
                and fund.get("name"), "無效上市 ETF 身分")
        names[code] = fund["name"]
    path = DATA / "peer-prices.json"
    old = read(path.name) if path.exists() else {}
    with requests.Session() as session:
        session.headers["User-Agent"] = "Mozilla/5.0 (compatible; TW-ETF-Lens/1.0)"
        result = build(session, days, names, read("research.json"), old)
    require(result["sources"], "無可用行情，保留原檔")
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False)+"\n", "utf-8")
    tmp.replace(path)
    print("PEER PRICES", len(names), len(result["dates"]), sum(map(len, result["prices"].values())),
          "TAIEX", len(result["taiex"]), "warnings", len(result["warnings"]))
    for warning in result["warnings"][:12]:
        print("PEER GAP", warning)


if __name__ == "__main__":
    main()
