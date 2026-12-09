#!/usr/bin/env python3
"""
台股 ETF 持股透視 — 每日自動資料更新腳本 (GitHub Actions / 本機適用)

資料來源：
1. TWSE 基本市況 all_etf.txt：全市場上市櫃 ETF 發行單位數與淨值，動態計算 AUM 規模排名
2. TWSE OpenAPI t187ap47_L：上市 ETF 基本資料、主動/被動分類與國內外篩選
3. TWSE OpenAPI STOCK_DAY_ALL & TPEx OpenAPI tpex_mainboard_daily_close_quotes：上市櫃個股每日收盤價與漲跌幅
4. MoneyDJ ETF 全部持股頁 (Basic0007B)：AUM 前 30 大台股 ETF 每日完整成分股與期貨部位
"""

from __future__ import annotations

import json
import re
import sys
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

import requests
from bs4 import BeautifulSoup

TZ_TW = timezone(timedelta(hours=8))
ROOT_DIR = Path(__file__).resolve().parent.parent
SNAPSHOT_PATH = ROOT_DIR / "data" / "snapshot.json"
TOP_N = 30

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
)

OVERSEAS_OR_NON_TW_EQUITY_RE = re.compile(
    r"國外|海外|跨國|美國|日本|中國|香港|越南|歐洲|印度|全球|韓國|英國|澳洲|東南亞|"
    r"債券|公債|公司債|美債|金融債|電信債|科技債|投等債|非投等|高收益|"
    r"期貨|黃金|原油|白銀|黃豆|銅|比特幣|虛擬|不動產|REIT|"
    r"NASDAQ|S&P|費城|道瓊|日經|恆生|滬深|MSCI世界|標普|那斯達克|富時|羅素|航運期|正2|反1"
)

# 已知國內台股 ETF 關鍵字（用於補捉上櫃或尚未出現在 t187ap47_L 的國內台股 ETF，例如 00888）
DOMESTIC_NAME_RE = re.compile(r"台灣|臺灣|台股|台50|台ESG|高股息|高息|科技優息|半導體|公司治理")


def make_session() -> requests.Session:
    s = requests.Session()
    s.headers.update({"User-Agent": USER_AGENT})
    return s


def parse_float(val: Any) -> float | None:
    if val is None:
        return None
    text = str(val).strip().replace(",", "").replace("%", "")
    if not text or text in {"-", "--", "---", "N/A", "NaN"}:
        return None
    if text.startswith("X") or text.startswith("x"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


def roc_to_iso(roc_str: str) -> str:
    """Convert ROC date like '1151208' or '115/12/08' to '2026-12-08'."""
    digits = re.sub(r"\D", "", str(roc_str or ""))
    if len(digits) == 7:
        y = int(digits[:3]) + 1911
        return f"{y:04d}-{digits[3:5]}-{digits[5:7]}"
    if len(digits) == 8:
        return f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}"
    return ""


def clean_etf_name(name: str) -> str:
    name = re.sub(r"\(.*$", "", str(name or "")).strip()
    name = re.sub(r"（.*$", "", name).strip()
    return name


def fetch_all_etf_aum(session: requests.Session) -> dict[str, dict[str, Any]]:
    url = "https://mis.twse.com.tw/stock/data/all_etf.txt"
    resp = session.get(
        url,
        headers={"Referer": "https://mis.twse.com.tw/stock/etf_nav.jsp?ex=tse"},
        timeout=25,
    )
    resp.raise_for_status()
    resp.encoding = "utf-8"
    payload = resp.json()
    result: dict[str, dict[str, Any]] = {}
    for grp in payload.get("a1", []):
        ref_url = str(grp.get("refURL") or "").strip()
        for m in grp.get("msgArray", []):
            code = str(m.get("a") or "").strip()
            if not code:
                continue
            units = parse_float(m.get("c")) or 0.0
            nav = parse_float(m.get("h")) or parse_float(m.get("f")) or 0.0
            price = parse_float(m.get("e"))
            aum_yi = round((units * nav) / 1e8, 2) if units > 0 and nav > 0 else 0.0
            result[code] = {
                "code": code,
                "name": clean_etf_name(m.get("b", "")),
                "aumYi": aum_yi,
                "nav": round(nav, 4) if nav else None,
                "price": round(price, 2) if price else None,
                "date": roc_to_iso(m.get("i", "")),
                "issuerUrl": ref_url,
            }
    return result


def fetch_twse_etf_meta(session: requests.Session) -> dict[str, dict[str, Any]]:
    url = "https://openapi.twse.com.tw/v1/opendata/t187ap47_L"
    resp = session.get(url, timeout=25)
    resp.raise_for_status()
    resp.encoding = "utf-8"
    rows = resp.json()
    meta: dict[str, dict[str, Any]] = {}
    for item in rows:
        code = str(item.get("基金代號") or "").strip()
        if not code:
            continue
        fund_type = str(item.get("基金類型") or "").strip()
        has_foreign = str(item.get("是否包含國外成分股") or "").strip()
        short_name = clean_etf_name(item.get("基金簡稱") or "")
        full_name = str(item.get("基金中文名稱") or "").strip()
        index_name = str(item.get("標的指數/追蹤指數名稱") or "").strip()

        is_domestic_type = "國內" in fund_type and "國外" not in fund_type
        is_equity = (
            ("股票" in fund_type or "指數股票型" in fund_type)
            and "債券" not in fund_type
            and "槓桿" not in fund_type
            and "反向" not in fund_type
            and "期貨" not in fund_type
        )
        is_foreign_flag = has_foreign == "是"
        is_leveraged_or_bond = bool(re.search(r"[BLRUK]$", code))

        is_domestic_equity = (
            is_domestic_type
            and is_equity
            and not is_foreign_flag
            and not is_leveraged_or_bond
        )
        strategy = "主動式" if ("主動" in fund_type or code.endswith("A")) else "被動式"
        meta[code] = {
            "code": code,
            "name": short_name,
            "fullName": full_name,
            "indexName": "" if index_name in {"不適用", "NA", "-"} else index_name,
            "strategy": strategy,
            "market": "上市",
            "isDomesticEquity": is_domestic_equity,
        }
    return meta


def select_top_domestic_etfs(
    aum_map: dict[str, dict[str, Any]],
    twse_meta: dict[str, dict[str, Any]],
    top_n: int = TOP_N,
) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()

    # 1. 上市國內台股 ETF（由 t187ap47_L 嚴格篩選）
    for code, m in twse_meta.items():
        if not m["isDomesticEquity"]:
            continue
        aum_info = aum_map.get(code)
        if not aum_info or aum_info["aumYi"] <= 0:
            continue
        seen.add(code)
        candidates.append(
            {
                "code": code,
                "name": m["name"] or aum_info["name"],
                "fullName": m["fullName"] or m["name"] or aum_info["name"],
                "indexName": m["indexName"],
                "strategy": m["strategy"],
                "market": "上市",
                "aumYi": aum_info["aumYi"],
                "nav": aum_info["nav"],
                "rankingDate": aum_info["date"],
                "issuerUrl": aum_info["issuerUrl"],
            }
        )

    # 2. 上櫃國內台股 ETF（不在 t187ap47_L 中，如 00888 永豐台灣ESG）
    for code, aum_info in aum_map.items():
        if code in seen or code in twse_meta:
            continue
        if re.search(r"[BLRUK]$", code) or aum_info["aumYi"] <= 0:
            continue
        name = aum_info["name"]
        clean_for_check = name.replace("中國信託", "")
        if OVERSEAS_OR_NON_TW_EQUITY_RE.search(clean_for_check):
            continue
        if not DOMESTIC_NAME_RE.search(name):
            continue
        candidates.append(
            {
                "code": code,
                "name": name,
                "fullName": name,
                "indexName": "",
                "strategy": "主動式" if code.endswith("A") else "被動式",
                "market": "上櫃",
                "aumYi": aum_info["aumYi"],
                "nav": aum_info["nav"],
                "rankingDate": aum_info["date"],
                "issuerUrl": aum_info["issuerUrl"],
            }
        )

    candidates.sort(key=lambda x: x["aumYi"], reverse=True)
    top_list = candidates[:top_n]
    for idx, item in enumerate(top_list, start=1):
        item["aumRank"] = idx
    return top_list


def fetch_moneydj_holdings(session: requests.Session, code: str) -> dict[str, Any] | None:
    """Fetch complete daily holdings from MoneyDJ Basic0007B."""
    for suffix in ("TW", "TWO"):
        url = f"https://www.moneydj.com/ETF/X/Basic/Basic0007B.xdjhtm?etfid={code}.{suffix}"
        try:
            resp = session.get(url, timeout=20)
            if resp.status_code != 200:
                continue
            resp.encoding = "utf-8"
            html = resp.text
        except requests.RequestException:
            continue

        date_match = re.search(r"資料日期[：:]\s*(\d{4})/(\d{2})/(\d{2})", html)
        as_of = (
            f"{date_match.group(1)}-{date_match.group(2)}-{date_match.group(3)}"
            if date_match
            else ""
        )

        soup = BeautifulSoup(html, "html.parser")
        target_table = None
        for tbl in soup.find_all("table"):
            header_text = tbl.get_text(" ", strip=True)
            if "個股名稱" in header_text and "投資比例" in header_text:
                target_table = tbl
                break

        if not target_table:
            continue

        stocks: list[list[Any]] = []
        derivatives: list[list[Any]] = []
        seen_tickers: set[str] = set()

        for tr in target_table.find_all("tr"):
            tds = tr.find_all("td")
            if len(tds) < 2:
                continue
            name_cell = tds[0].get_text(" ", strip=True)
            weight_val = parse_float(tds[1].get_text(" ", strip=True))
            if weight_val is None or weight_val < 0:
                continue

            m = re.match(r"^(.+?)\(([A-Z0-9]+)\.(TW|TWO|TF)\)$", name_cell)
            if not m:
                continue
            sec_name = m.group(1).strip()
            ticker = m.group(2).strip()
            mkt = m.group(3).strip()

            if mkt == "TF":
                derivatives.append([ticker, sec_name, round(weight_val, 4)])
            else:
                if ticker in seen_tickers:
                    continue
                seen_tickers.add(ticker)
                if weight_val > 0:
                    stocks.append([ticker, sec_name, round(weight_val, 4)])

        if not stocks:
            continue

        stocks.sort(key=lambda x: x[2], reverse=True)
        stock_sum = round(sum(s[2] for s in stocks), 2)
        deriv_sum = round(sum(d[2] for d in derivatives), 2)
        cash_or_other = round(max(0.0, 100.0 - stock_sum - deriv_sum), 2)

        return {
            "date": as_of,
            "complete": stock_sum >= 65.0 and len(stocks) >= 15,
            "stocks": stocks,
            "stockWeightSum": stock_sum,
            "derivatives": derivatives,
            "derivativesSum": deriv_sum,
            "cashOrOther": cash_or_other,
            "source": "MoneyDJ 全部持股 / 投信每日申報",
            "url": url,
        }
    return None


def fetch_quotes(session: requests.Session) -> dict[str, Any]:
    """Fetch TWSE + TPEx daily closing prices and 1-day percentage returns."""
    returns: dict[str, float] = {}
    prices: dict[str, float] = {}
    twse_date = ""
    tpex_date = ""

    # TWSE STOCK_DAY_ALL
    try:
        r = session.get("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", timeout=25)
        r.raise_for_status()
        r.encoding = "utf-8"
        for row in r.json():
            code = str(row.get("Code") or "").strip()
            if not code:
                continue
            if not twse_date and row.get("Date"):
                twse_date = roc_to_iso(row["Date"])
            close = parse_float(row.get("ClosingPrice"))
            change = parse_float(row.get("Change"))
            if close is not None and close > 0:
                prices[code] = round(close, 2)
                if change is not None:
                    prev = close - change
                    if prev > 0:
                        returns[code] = round((change / prev) * 100.0, 4)
    except Exception as exc:
        print(f"[WARN] TWSE quote fetch failed: {exc}", file=sys.stderr)

    # TPEx daily close
    try:
        r = session.get(
            "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes",
            timeout=25,
        )
        r.raise_for_status()
        r.encoding = "utf-8"
        for row in r.json():
            code = str(row.get("SecuritiesCompanyCode") or "").strip()
            if not code or code in returns:
                continue
            if not tpex_date and row.get("Date"):
                tpex_date = roc_to_iso(row["Date"])
            close = parse_float(row.get("Close"))
            change = parse_float(row.get("Change"))
            if close is not None and close > 0:
                prices[code] = round(close, 2)
                if change is not None:
                    prev = close - change
                    if prev > 0:
                        returns[code] = round((change / prev) * 100.0, 4)
    except Exception as exc:
        print(f"[WARN] TPEx quote fetch failed: {exc}", file=sys.stderr)

    return {
        "date": max(d for d in [twse_date, tpex_date] if d) if (twse_date or tpex_date) else "",
        "twseDate": twse_date,
        "tpexDate": tpex_date,
        "returns": returns,
        "prices": prices,
    }


def load_previous_snapshot() -> dict[str, Any]:
    if not SNAPSHOT_PATH.exists():
        return {}
    try:
        return json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def main() -> int:
    prev = load_previous_snapshot()
    prev_funds: dict[str, Any] = prev.get("funds", {})
    session = make_session()

    print("[1/4] Fetching live ETF AUM from TWSE all_etf.txt ...")
    aum_map = fetch_all_etf_aum(session)
    print(f"      Loaded {len(aum_map)} ETFs from all_etf.txt")

    print("[2/4] Fetching listed ETF catalog from TWSE t187ap47_L ...")
    twse_meta = fetch_twse_etf_meta(session)
    top_etfs = select_top_domestic_etfs(aum_map, twse_meta, top_n=TOP_N)
    print(f"      Selected Top {len(top_etfs)} domestic Taiwan equity ETFs by AUM")

    print("[3/4] Fetching complete daily holdings for Top 30 ETFs ...")
    funds_out: dict[str, Any] = {}
    updated_count = 0
    fallback_funds: list[str] = []

    for item in top_etfs:
        code = item["code"]
        holdings = fetch_moneydj_holdings(session, code)
        if holdings:
            funds_out[code] = {
                **item,
                **holdings,
            }
            updated_count += 1
            print(
                f"      [OK] #{item['aumRank']:02d} {code:6s} {item['name']:10s} "
                f"AUM={item['aumYi']:8.2f}億 | {len(holdings['stocks']):3d}檔 "
                f"({holdings['stockWeightSum']:5.2f}%) | {holdings['date']}"
            )
        elif code in prev_funds:
            preserved = dict(prev_funds[code])
            preserved["aumYi"] = item["aumYi"]
            preserved["aumRank"] = item["aumRank"]
            preserved["nav"] = item["nav"]
            funds_out[code] = preserved
            fallback_funds.append(code)
            print(f"      [FALLBACK] {code} kept previous snapshot ({preserved.get('date')})")
        else:
            funds_out[code] = {
                **item,
                "date": "",
                "complete": False,
                "stocks": [],
                "stockWeightSum": 0.0,
                "derivatives": [],
                "derivativesSum": 0.0,
                "cashOrOther": 0.0,
                "source": "待補",
                "url": item.get("issuerUrl", ""),
            }
            fallback_funds.append(code)
            print(f"      [MISS] {code} no holdings found")
        time.sleep(0.2)

    print("[4/4] Fetching daily closing quotes (TWSE + TPEx) ...")
    all_quotes = fetch_quotes(session)

    # Filter quotes to only stocks held across our Top 30 ETFs (keeps snapshot.json fast & compact!)
    held_tickers: set[str] = set()
    for f in funds_out.values():
        for s in f.get("stocks", []):
            held_tickers.add(s[0])

    filtered_returns = {
        k: v for k, v in all_quotes["returns"].items() if k in held_tickers
    }
    filtered_prices = {
        k: v for k, v in all_quotes["prices"].items() if k in held_tickers
    }
    if not filtered_returns and prev.get("quotes"):
        quotes_out = prev["quotes"]
    else:
        quotes_out = {
            "date": all_quotes["date"],
            "twseDate": all_quotes["twseDate"],
            "tpexDate": all_quotes["tpexDate"],
            "returns": filtered_returns,
            "prices": filtered_prices,
        }

    ranking_dates = [f.get("rankingDate", "") for f in funds_out.values() if f.get("rankingDate")]
    holding_dates = [f.get("date", "") for f in funds_out.values() if f.get("date")]

    snapshot = {
        "generatedAt": datetime.now(TZ_TW).isoformat(timespec="seconds"),
        "topN": TOP_N,
        "rankingDate": max(ranking_dates) if ranking_dates else "",
        "latestHoldingDate": max(holding_dates) if holding_dates else "",
        "quotes": quotes_out,
        "funds": funds_out,
        "stats": {
            "totalFunds": len(funds_out),
            "activeCount": sum(1 for f in funds_out.values() if f.get("strategy") == "主動式"),
            "passiveCount": sum(1 for f in funds_out.values() if f.get("strategy") == "被動式"),
            "completeCount": sum(1 for f in funds_out.values() if f.get("complete")),
            "uniqueStocks": len(held_tickers),
            "quotedStocks": len(filtered_returns),
            "updatedFunds": updated_count,
            "fallbackFunds": fallback_funds,
        },
    }

    SNAPSHOT_PATH.parent.mkdir(parents=True, exist_ok=True)
    SNAPSHOT_PATH.write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    size_kb = SNAPSHOT_PATH.stat().st_size / 1024
    print(
        f"\nDone! Wrote {SNAPSHOT_PATH} ({size_kb:.1f} KB) — "
        f"{snapshot['stats']['completeCount']}/{snapshot['stats']['totalFunds']} complete, "
        f"{snapshot['stats']['quotedStocks']}/{snapshot['stats']['uniqueStocks']} stocks quoted."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
