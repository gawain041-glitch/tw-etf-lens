#!/usr/bin/env python3
"""
台股 ETF 持股透視 & 競品觀測站 — 每日自動資料更新腳本 (GitHub Actions / 本機適用)

資料來源：
1. TWSE 基本市況 all_etf.txt：當日單位數 (c)、單日單位淨增減 (d)、當日預估淨值 (f) 與前日正式淨值 (h)
   - 當日規模估算 = c × f（無 f 時回退 h 並標註基準）
   - 前日同源規模 = (c - d) × h，單日規模變動與淨申贖 (d × f) 方向一致
2. TWSE OpenAPI t187ap47_L：上市 ETF 基本資料、主動/被動分類與國內外篩選
3. TWSE RWD MI_INDEX (+ OpenAPI STOCK_DAY_ALL 備援) & TPEx OpenAPI 與日期報表：上市櫃收盤價、漲跌幅、市場別與除權息標記 (X)
4. MoneyDJ Basic0007B & Basic0007：依 AUM 篩選前 100 檔台股 ETF 完整現股、期貨多空、選擇權（含負權重）、持有股數/口數與公告現金
5. 每日歷史快照歸檔：data/history/YYYY-MM-DD.json 與 data/history/index.json
"""

from __future__ import annotations

import json
import math
import quality
import otc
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
HISTORY_DIR = ROOT_DIR / "data" / "history"
HISTORY_INDEX_PATH = HISTORY_DIR / "index.json"
TOP_N = 100
MAX_HISTORY_DAYS = 96  # A 90-calendar-day change needs the close before the first session.
REQUEST_DELAY_SEC = 0.6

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

DOMESTIC_NAME_RE = re.compile(r"台灣|臺灣|台股|台50|台ESG|高股息|高息|科技優息|半導體|公司治理")

ISSUER_DOMAIN_MAP: list[tuple[str, str]] = [
    ("yuantaetfs.com", "元大投信"),
    ("yuantafunds.com", "元大投信"),
    ("cathaysite.com.tw", "國泰投信"),
    ("capitalfund.com.tw", "群益投信"),
    ("fsit.com.tw", "富邦投信"),
    ("ezmoney.com.tw", "統一投信"),
    ("kgifund.com.tw", "凱基投信"),
    ("ctbcinvestments.com", "中國信託投信"),
    ("uobam.com.tw", "大華銀投信"),
    ("fhtrust.com.tw", "復華投信"),
    ("nomurafunds.com.tw", "野村投信"),
    ("sinopac.com", "永豐投信"),
    ("fsitc.com.tw", "第一金投信"),
    ("megafunds.com.tw", "兆豐投信"),
    ("taishinfund.com.tw", "台新投信"),
    ("skit.com.tw", "新光投信"),
    ("allianzgi.com", "安聯投信"),
    ("am.jpmorgan.com", "摩根投信"),
    ("abfunds.com.tw", "聯博投信"),
    ("ftft.com.tw", "富蘭克林華美投信"),
    ("esunbank", "玉山投信"),
    ("schroders.com", "施羅德投信"),
    ("pgim.com", "保德信投信"),
    ("hnitc.com.tw", "華南永昌投信"),
    ("eastspring.com", "瀚亞投信"),
    ("pinebridge.com", "柏瑞投信"),
    ("blackrock.com", "貝萊德投信"),
    ("nb.com", "路博邁投信"),
    ("hsbc.com", "匯豐投信"),
    ("manulife", "宏利投信"),
    ("jsfunds.com.tw", "日盛投信"),
    ("usitc.com.tw", "聯邦投信"),
]

ISSUER_NAME_PREFIXES: list[tuple[str, str]] = [
    ("元大", "元大投信"),
    ("國泰", "國泰投信"),
    ("群益", "群益投信"),
    ("富邦", "富邦投信"),
    ("統一", "統一投信"),
    ("凱基", "凱基投信"),
    ("中國信託", "中國信託投信"),
    ("中信", "中國信託投信"),
    ("大華銀", "大華銀投信"),
    ("大華", "大華銀投信"),
    ("復華", "復華投信"),
    ("野村", "野村投信"),
    ("永豐", "永豐投信"),
    ("第一金", "第一金投信"),
    ("兆豐", "兆豐投信"),
    ("台新", "台新投信"),
    ("新光", "新光投信"),
    ("安聯", "安聯投信"),
    ("摩根", "摩根投信"),
    ("聯博", "聯博投信"),
    ("富蘭克林華美", "富蘭克林華美投信"),
    ("FT", "富蘭克林華美投信"),
    ("玉山", "玉山投信"),
    ("施羅德", "施羅德投信"),
    ("保德信", "保德信投信"),
    ("華南永昌", "華南永昌投信"),
    ("華南", "華南永昌投信"),
    ("瀚亞", "瀚亞投信"),
    ("柏瑞", "柏瑞投信"),
    ("貝萊德", "貝萊德投信"),
    ("路博邁", "路博邁投信"),
    ("匯豐", "匯豐投信"),
    ("宏利", "宏利投信"),
    ("日盛", "日盛投信"),
    ("台壽保", "台壽保投信"),
    ("聯邦", "聯邦投信"),
]


def resolve_issuer(issuer_url: str, name: str, full_name: str = "") -> str:
    url_lower = str(issuer_url or "").lower()
    for domain, label in ISSUER_DOMAIN_MAP:
        if domain in url_lower:
            return label
    cleaned = re.sub(r"^主動", "", str(name or "").strip())
    for candidate in (cleaned, str(full_name or "").strip()):
        for prefix, label in ISSUER_NAME_PREFIXES:
            if candidate.startswith(prefix):
                return label
    return "其他投信"


def make_session() -> requests.Session:
    s = requests.Session()
    from urllib3.util import Retry
    s.mount("https://www.twse.com.tw/", requests.adapters.HTTPAdapter(
        max_retries=Retry(total=2, backoff_factor=1, allowed_methods={"GET"},
                          status_forcelist=[502,503,504], respect_retry_after_header=False)))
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
        result = float(text)
        return result if math.isfinite(result) else None
    except ValueError:
        return None


def roc_to_iso(roc_str: str) -> str:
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
    """
    Fetch units (c), unit diff (d), today's est NAV (f), prev official NAV (h).
    Uses c * f (same-day NAV) for today's AUM and (c - d) * h for same-source prev AUM.
    """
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
            unit_change = parse_float(m.get("d"))
            est_nav = parse_float(m.get("f"))
            prev_nav = parse_float(m.get("h"))
            price = parse_float(m.get("e"))
            nav_date = roc_to_iso(m.get("i", ""))
            nav_time = str(m.get("j") or "").strip()

            if est_nav and est_nav > 0:
                nav_used = est_nav
                aum_basis = f"當日單位數×預估淨值 ({nav_date})" if nav_date else "當日單位數×預估淨值"
            elif prev_nav and prev_nav > 0:
                nav_used = prev_nav
                aum_basis = "當日單位數×前日淨值 (待公告當日淨值)"
            else:
                nav_used = 0.0
                aum_basis = "無淨值資料"

            aum_yi = round((units * nav_used) / 1e8, 2) if units > 0 and nav_used > 0 else 0.0
            net_flow_yi = (
                round((unit_change * nav_used) / 1e8, 2)
                if unit_change is not None and nav_used > 0
                else None
            )

            aum_prev_yi = None
            aum_day_delta_yi = None
            if unit_change is not None and prev_nav and prev_nav > 0 and units > 0:
                prev_units = units - unit_change
                if prev_units > 0:
                    aum_prev_yi = round((prev_units * prev_nav) / 1e8, 2)
                    if aum_yi > 0:
                        aum_day_delta_yi = round(aum_yi - aum_prev_yi, 2)

            result[code] = {
                "code": code,
                "name": clean_etf_name(m.get("b", "")),
                "aumYi": aum_yi,
                "aumPrevYi": aum_prev_yi,
                "aumDayDeltaYi": aum_day_delta_yi,
                "aumBasis": aum_basis,
                "units": round(units) if units > 0 else 0,
                "unitChange": round(unit_change) if unit_change is not None else None,
                "netFlowYi": net_flow_yi,
                "nav": round(nav_used, 4) if nav_used > 0 else None,
                "navPrev": round(prev_nav, 4) if prev_nav and prev_nav > 0 else None,
                "navDate": nav_date,
                "navTime": nav_time,
                "price": round(price, 2) if price else None,
                "date": nav_date,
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

    for code, m in twse_meta.items():
        if not m["isDomesticEquity"]:
            continue
        ai = aum_map.get(code)
        if not ai or ai["aumYi"] <= 0:
            continue
        seen.add(code)
        name = m["name"] or ai["name"]
        full_name = m["fullName"] or name
        candidates.append(
            {
                "code": code,
                "name": name,
                "fullName": full_name,
                "issuer": resolve_issuer(ai["issuerUrl"], name, full_name),
                "indexName": m["indexName"],
                "strategy": m["strategy"],
                "market": "上市",
                "aumYi": ai["aumYi"],
                "aumPrevYi": ai["aumPrevYi"],
                "aumDayDeltaYi": ai["aumDayDeltaYi"],
                "aumBasis": ai["aumBasis"],
                "units": ai["units"],
                "unitChange": ai["unitChange"],
                "netFlowYi": ai["netFlowYi"],
                "nav": ai["nav"],
                "navPrev": ai["navPrev"],
                "navDate": ai["navDate"],
                "navTime": ai["navTime"],
                "rankingDate": ai["date"],
                "issuerUrl": ai["issuerUrl"],
            }
        )

    for code, ai in aum_map.items():
        if code in seen or code in twse_meta:
            continue
        if re.search(r"[BLRUK]$", code) or ai["aumYi"] <= 0:
            continue
        name = ai["name"]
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
                "issuer": resolve_issuer(ai["issuerUrl"], name, name),
                "indexName": "",
                "strategy": "主動式" if code.endswith("A") else "被動式",
                "market": "上櫃",
                "aumYi": ai["aumYi"],
                "aumPrevYi": ai["aumPrevYi"],
                "aumDayDeltaYi": ai["aumDayDeltaYi"],
                "aumBasis": ai["aumBasis"],
                "units": ai["units"],
                "unitChange": ai["unitChange"],
                "netFlowYi": ai["netFlowYi"],
                "nav": ai["nav"],
                "navPrev": ai["navPrev"],
                "navDate": ai["navDate"],
                "navTime": ai["navTime"],
                "rankingDate": ai["date"],
                "issuerUrl": ai["issuerUrl"],
            }
        )

    candidates.sort(key=lambda x: x["aumYi"], reverse=True)
    top_list = candidates[:top_n]
    for idx, item in enumerate(top_list, start=1):
        item["aumRank"] = idx
    return top_list


def fetch_moneydj_cash(session: requests.Session, code: str, suffix: str) -> float | None:
    """Fetch official cash percentage from MoneyDJ Basic0007 asset allocation table if disclosed."""
    url = f"https://www.moneydj.com/ETF/X/Basic/Basic0007.xdjhtm?etfid={code}.{suffix}"
    try:
        resp = session.get(url, timeout=15)
        if resp.status_code != 200:
            return None
        resp.encoding = "utf-8"
        soup = BeautifulSoup(resp.text, "html.parser")
        for tbl in soup.find_all("table"):
            txt = tbl.get_text(" ", strip=True)
            if "現金" not in txt or "比例" not in txt:
                continue
            for tr in tbl.find_all("tr"):
                cells = [td.get_text(" ", strip=True) for td in tr.find_all(["td", "th"])]
                for i, c in enumerate(cells):
                    if c == "現金":
                        # Usually the last numeric cell in the row is percentage
                        for cand in reversed(cells[i + 1 :]):
                            v = parse_float(cand)
                            if v is not None and -50.0 <= v <= 100.0:
                                return round(v, 2)
    except requests.RequestException:
        return None
    return None


def fetch_moneydj_holdings(
    session: requests.Session, code: str, prev_fund: dict[str, Any] | None = None
) -> dict[str, Any] | None:
    """Fetch complete daily holdings, futures (long/short), options (long/short), share/contract counts, and cash."""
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
        futures: list[list[Any]] = []
        options: list[list[Any]] = []
        other_positions: list[list[Any]] = []
        seen_tickers: set[str] = set()

        for tr in target_table.find_all("tr"):
            tds = tr.find_all("td")
            if len(tds) < 2:
                continue
            name_cell = tds[0].get_text(" ", strip=True)
            weight_val = parse_float(tds[1].get_text(" ", strip=True))
            qty_val = parse_float(tds[2].get_text(" ", strip=True)) if len(tds) >= 3 else None
            qty_num = round(qty_val) if qty_val is not None else None
            if not name_cell or weight_val is None or (abs(weight_val) < 1e-9 and not qty_num):
                continue

            m = re.match(r"^(.+?)\(([A-Z0-9]+)\.(TW|TWO|TF)\)$", name_cell)
            if m:
                sec_name = m.group(1).strip()
                ticker = m.group(2).strip()
                mkt = m.group(3).strip()
                if mkt == "TF":
                    if "選擇權" in sec_name or "買權" in sec_name or "賣權" in sec_name:
                        options.append([ticker, sec_name, round(weight_val, 4), qty_num])
                    else:
                        futures.append([ticker, sec_name, round(weight_val, 4), qty_num])
                else:
                    if ticker in seen_tickers:
                        continue
                    seen_tickers.add(ticker)
                    if weight_val > 0 or (weight_val == 0 and qty_num and qty_num > 0):
                        stocks.append([ticker, sec_name, round(weight_val, 4), qty_num])
            else:
                # Uncoded rows in main table (e.g., 台灣50ETF股票期貨 202612, 臺指選擇權, 臺指選擇權第二週週五到期契約)
                if "選擇權" in name_cell or "買權" in name_cell or "賣權" in name_cell:
                    code_key = f"OPT:{name_cell}"
                    options.append([code_key, name_cell, round(weight_val, 4), qty_num])
                elif "期貨" in name_cell or "期" in name_cell:
                    code_key = f"FUT:{name_cell}"
                    futures.append([code_key, name_cell, round(weight_val, 4), qty_num])
                else:
                    code_key = f"OTH:{name_cell}"
                    other_positions.append([code_key, name_cell, round(weight_val, 4), qty_num])

        if not stocks:
            continue

        stocks.sort(key=lambda x: x[2], reverse=True)
        futures.sort(key=lambda x: abs(x[2]), reverse=True)
        options.sort(key=lambda x: abs(x[2]), reverse=True)

        stock_sum = round(sum(s[2] for s in stocks), 2)
        futures_long = round(sum(f[2] for f in futures if f[2] > 0), 2)
        futures_short = round(sum(f[2] for f in futures if f[2] < 0), 2)
        futures_net = round(sum(f[2] for f in futures), 2)
        options_net = round(sum(o[2] for o in options), 2)
        other_sum = round(sum(o[2] for o in other_positions), 2)

        # Polite throttling: skip re-fetching Basic0007 cash page if already checked for the exact same holding date
        if (
            prev_fund
            and as_of
            and prev_fund.get("date") == as_of
            and prev_fund.get("cashCheckedDate") == as_of
        ):
            cash_pct = prev_fund.get("cashPct")
        else:
            time.sleep(0.2)
            cash_pct = fetch_moneydj_cash(session, code, suffix)

        return {
            "date": as_of,
            "complete": stock_sum >= 65.0 and len(stocks) >= 15,
            "stocks": stocks,
            "stockWeightSum": stock_sum,
            "futures": futures,
            "futuresLongSum": futures_long,
            "futuresShortSum": futures_short,
            "futuresNetSum": futures_net,
            "options": options,
            "optionsNetSum": options_net,
            "otherPositions": other_positions,
            "otherPositionsSum": other_sum,
            "derivatives": futures,  # kept for backward compat with older snapshots
            "derivativesSum": futures_net,
            "cashPct": cash_pct,
            "cashCheckedDate": as_of,
            "cashSource": "MoneyDJ 資產配置表" if cash_pct is not None else "",
            "source": "MoneyDJ 全部持股 / 投信每日申報",
            "url": url,
        }
    return None


def apply_prev_nav_fallback(
    item: dict[str, Any], prev_fund: dict[str, Any] | None
) -> None:
    """
    Fix issuer feeds (notably SinoPac / 永豐投信) that overwrite both est_nav (f) and
    prev_nav (h) with today's NAV after close, which would falsely yield aumDayDeltaYi == 0.
    When nav == navPrev, fall back to the archived previous trading day's NAV if available;
    otherwise leave aumDayDeltaYi as None so UI displays '—' instead of a fake 0.0.
    """
    nav = item.get("nav")
    nav_prev = item.get("navPrev")
    units = item.get("units") or 0
    unit_change = item.get("unitChange")
    if nav is None or nav_prev is None or abs(nav - nav_prev) > 1e-6:
        return

    fallback_prev_nav = None
    if prev_fund:
        prev_nav_date = str(prev_fund.get("navDate") or prev_fund.get("rankingDate") or "")
        curr_nav_date = str(item.get("navDate") or "")
        cand = parse_float(prev_fund.get("nav"))
        if cand and cand > 0 and prev_nav_date and curr_nav_date and prev_nav_date < curr_nav_date:
            fallback_prev_nav = round(cand, 4)

    if fallback_prev_nav is not None and units > 0:
        prev_units = units - (unit_change or 0)
        if prev_units > 0:
            item["navPrev"] = fallback_prev_nav
            item["aumPrevYi"] = round((prev_units * fallback_prev_nav) / 1e8, 2)
            item["aumDayDeltaYi"] = round(item["aumYi"] - item["aumPrevYi"], 2)
            return

    # If feed echoed f == h and no earlier archived NAV is available, avoid distorted delta
    item["aumPrevYi"] = None
    item["aumDayDeltaYi"] = None


def fetch_twse_mi_index(
    session: requests.Session,
    day: str,
) -> tuple[str, dict[str, float], dict[str, float], dict[str, str], float | None]:
    """Fetch same-day TWSE closing quotes, ex-dividend reasons, and TAIEX daily return."""
    url = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json"
    r = session.get(url+"&date="+day.replace("-",""), timeout=25)
    r.raise_for_status()
    r.encoding = "utf-8"
    payload = r.json()
    if payload.get("stat") != "OK":
        return "", {}, {}, {}, None

    iso_date = roc_to_iso(payload.get("date", ""))
    returns: dict[str, float] = {}
    prices: dict[str, float] = {}
    excluded: dict[str, str] = {}
    taiex_return: float | None = None

    # Extract TAIEX (發行量加權股價指數) daily percentage return from index table
    for tbl in payload.get("tables", []):
        for row in tbl.get("data") or []:
            if len(row) >= 5 and str(row[0] or "").strip() == "發行量加權股價指數":
                pct_val = parse_float(row[4])
                sign_txt = re.sub(r"<[^>]+>", "", str(row[2] or "")).strip()
                if pct_val is not None:
                    taiex_return = round(
                        -abs(pct_val) if "-" in sign_txt else abs(pct_val), 4
                    )
                break
        if taiex_return is not None:
            break

    target_rows = None
    for tbl in payload.get("tables", []):
        fields = tbl.get("fields") or []
        data = tbl.get("data") or []
        if len(data) > 500 and "證券代號" in fields and "收盤價" in fields:
            target_rows = data
            break

    if not target_rows:
        return "", {}, {}, {}, taiex_return

    for row in target_rows:
        if len(row) < 11:
            continue
        code = str(row[0] or "").strip()
        if not code:
            continue
        close = parse_float(row[8])
        if close is None or close <= 0:
            continue
        prices[code] = round(close, 2)

        sign_text = re.sub(r"<[^>]+>", "", str(row[9] or "")).strip()
        diff_val = parse_float(row[10])
        if "X" in sign_text or "x" in sign_text:
            excluded[code] = "除權息"
            continue
        if diff_val is None or (diff_val and not any(x in sign_text for x in ("+", "-"))):
            excluded[code]="漲跌待查"
            continue
        signed_change = (
            -abs(diff_val) if "-" in sign_text else (abs(diff_val) if "+" in sign_text else 0.0)
        )
        prev = close - signed_change
        if prev > 0:
            returns[code] = round((signed_change / prev) * 100.0, 4)

    return iso_date, returns, prices, excluded, taiex_return


def fetch_twse_openapi_quotes(
    session: requests.Session,
) -> tuple[str, dict[str, float], dict[str, float], dict[str, str]]:
    r = session.get("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", timeout=25)
    r.raise_for_status()
    r.encoding = "utf-8"
    twse_date = ""
    returns: dict[str, float] = {}
    prices: dict[str, float] = {}
    excluded: dict[str, str] = {}
    for row in r.json():
        code = str(row.get("Code") or "").strip()
        if not code:
            continue
        stamp=roc_to_iso(row.get("Date",""))
        if not stamp or (twse_date and stamp!=twse_date):
            raise ValueError("上市行情混入異日")
        twse_date=stamp
        close = parse_float(row.get("ClosingPrice"))
        raw_chg = str(row.get("Change") or "").strip()
        if close is not None and close > 0:
            prices[code] = round(close, 2)
            if raw_chg.startswith(("X", "x")):
                excluded[code] = "除權息"
                continue
            change = parse_float(raw_chg)
            if change is not None:
                prev = close - change
                if prev > 0:
                    returns[code] = round((change / prev) * 100.0, 4)
    return twse_date, returns, prices, excluded


def fetch_quotes(session: requests.Session, day: str, held: set[str]) -> dict[str, Any]:
    twse_date = ""
    twse_returns: dict[str, float] = {}
    twse_prices: dict[str, float] = {}
    twse_excluded: dict[str, str] = {}
    taiex_return: float | None = None

    try:
        mi_date, mi_ret, mi_px, mi_exc, mi_taiex = fetch_twse_mi_index(session,day)
        if len(mi_px)>500 and mi_date==day:
            price_source="https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json&date="+day.replace("-", "")
            twse_date, twse_returns, twse_prices, twse_excluded, taiex_return = (
                mi_date, mi_ret, mi_px, mi_exc, mi_taiex
            )
            print(
                f"      TWSE MI_INDEX loaded: {len(mi_px)} stocks ({mi_date}), "
                f"{len(mi_exc)} ex-div, TAIEX={mi_taiex}%"
            )
    except Exception as exc:
        print(f"[WARN] TWSE MI_INDEX fetch failed: {exc}", file=sys.stderr)

    try:
        oa_date, oa_ret, oa_px, oa_exc = fetch_twse_openapi_quotes(session)
        if len(oa_px)>500 and oa_date==day and not twse_prices:
            price_source="https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
            taiex_return=None
            twse_date, twse_returns, twse_prices, twse_excluded = oa_date, oa_ret, oa_px, oa_exc
            print(f"      TWSE STOCK_DAY_ALL selected (newer): {len(oa_px)} stocks ({oa_date})")
    except Exception as exc:
        print(f"[WARN] TWSE OpenAPI quote fetch failed: {exc}", file=sys.stderr)

    returns: dict[str, float] = dict(twse_returns)
    prices: dict[str, float] = dict(twse_prices)
    markets: dict[str, str] = {c: "TWSE" for c in twse_prices}
    excluded_reasons: dict[str, str] = dict(twse_excluded)

    if twse_date!=day or not twse_prices:
        raise ValueError("缺同日上市報價，保留原資料")
    tpex_date = ""
    tpex_source = None
    warnings = []
    try:
        expected={code for code in held if code not in twse_prices and code.isdigit() and len(code)==4}
        values,tpex_source,notices=otc.fetch_patiently(session,day,require=expected)
        for msg in notices:
            print("TPEx retry",msg)
        for code,(price,change,excluded) in values.items():
            if code in prices or code not in held:
                continue
            prices[code]=price
            markets[code]="TPEx"
            if excluded:
                excluded_reasons[code]=excluded
            elif change is not None:
                returns[code]=change
            tpex_date=day
        print("TPEx",day,len(values),tpex_source)
    except ValueError as exc:
        print(str(exc),file=sys.stderr)
        warnings.append(f"{quality.TPEX_FAILED}，每隔 {otc.RETRY_WAIT//60} 分鐘重試 {otc.RETRIES} 次仍失敗")
    for code in prices:
        if code not in returns:
            excluded_reasons.setdefault(code,"漲跌待查")
    if "3036A" in held and "3036A" not in prices and day>="2026-02-12":
        excluded_reasons["3036A"]="文曄甲特已停止交易，持股代碼待投信核對"
    dates_list = [d for d in (twse_date, tpex_date) if d]
    return {
        "sources": {"TWSE":price_source,"TPEx":tpex_source},
        "warnings": warnings,
        "date": max(dates_list) if dates_list else "",
        "twseDate": twse_date,
        "tpexDate": tpex_date,
        "datesMatch": bool(twse_date and tpex_date and twse_date == tpex_date),
        "returns": returns,
        "prices": prices,
        "markets": markets,
        "excludedReasons": excluded_reasons,
        "taiexReturn": taiex_return,
    }


def load_previous_snapshot() -> dict[str, Any]:
    if not SNAPSHOT_PATH.exists():
        return {}
    try:
        return json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_daily_history(snapshot: dict[str, Any]) -> None:
    HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    snap_date = (
        snapshot.get("rankingDate")
        or snapshot.get("latestHoldingDate")
        or datetime.now(TZ_TW).strftime("%Y-%m-%d")
    )
    day_path = HISTORY_DIR / f"{snap_date}.json"
    day_path.write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    entries: list[dict[str, Any]] = []
    date_files = sorted(
        [p for p in HISTORY_DIR.glob("*.json") if re.match(r"^\d{4}-\d{2}-\d{2}$", p.stem)],
        key=lambda p: p.stem,
        reverse=True,
    )

    for old_file in date_files[MAX_HISTORY_DAYS:]:
        try:
            old_file.unlink()
        except OSError:
            pass

    for path in date_files[:MAX_HISTORY_DAYS]:
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
            funds_dict = doc.get("funds") or {}
            total_aum = round(
                sum(float(f.get("aumYi") or 0.0) for f in funds_dict.values()), 2
            )
            q = doc.get("quotes") or {}
            entries.append(
                {
                    "date": path.stem,
                    "rankingDate": doc.get("rankingDate") or path.stem,
                    "latestHoldingDate": doc.get("latestHoldingDate") or "",
                    "twseDate": q.get("twseDate") or "",
                    "tpexDate": q.get("tpexDate") or "",
                    "totalAumYi": total_aum,
                    "totalFunds": len(funds_dict),
                    "completeCount": sum(
                        1 for f in funds_dict.values() if f.get("complete")
                    ),
                }
            )
        except Exception as exc:
            raise ValueError("歷史歸檔損壞 "+path.name) from exc

    index_payload = {
        "updatedAt": datetime.now(TZ_TW).isoformat(timespec="seconds"),
        "latest": entries[0]["date"] if entries else snap_date,
        "dates": entries,
    }
    HISTORY_INDEX_PATH.write_text(
        json.dumps(index_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"      Archived daily history: {day_path.name} ({len(entries)} total archived days)")


def load_latest_prior_day_funds(curr_ranking_date: str) -> dict[str, Any]:
    """Load funds from the most recent archived history file strictly earlier than curr_ranking_date."""
    if not HISTORY_DIR.exists():
        return {}
    date_files = sorted(
        [p for p in HISTORY_DIR.glob("*.json") if re.match(r"^\d{4}-\d{2}-\d{2}$", p.stem)],
        key=lambda p: p.stem,
        reverse=True,
    )
    for p in date_files:
        if not curr_ranking_date or p.stem < curr_ranking_date:
            try:
                doc = json.loads(p.read_text(encoding="utf-8"))
                return doc.get("funds") or {}
            except Exception:
                continue
    return {}


def main() -> int:
    prev = load_previous_snapshot()
    prev_funds: dict[str, Any] = prev.get("funds", {})
    session = make_session()

    print("[1/5] Fetching live ETF AUM, units & net flows from TWSE all_etf.txt ...")
    aum_map = fetch_all_etf_aum(session)
    print(f"      Loaded {len(aum_map)} ETFs from all_etf.txt")

    print("[2/5] Fetching listed ETF catalog from TWSE t187ap47_L ...")
    twse_meta = fetch_twse_etf_meta(session)
    top_etfs = select_top_domestic_etfs(aum_map, twse_meta, top_n=TOP_N)
    curr_rank_date = max((x.get("rankingDate") or "" for x in top_etfs), default="")
    if not curr_rank_date or curr_rank_date != datetime.now(TZ_TW).date().isoformat():
        raise ValueError("休市或尚未取得本日資料，保留原快照")
    retained = quality.retain_catalog(top_etfs,prev,curr_rank_date)
    prior_day_funds = load_latest_prior_day_funds(curr_rank_date)
    for item in top_etfs:
        apply_prev_nav_fallback(item, prior_day_funds.get(item["code"]) or prev_funds.get(item["code"]))
    print(f"      Selected Top {len(top_etfs)} domestic Taiwan equity ETFs by AUM")

    print(f"[3/5] Fetching complete daily holdings, futures, options & cash for Top {len(top_etfs)} ETFs ...")
    funds_out: dict[str, Any] = {}
    updated_count = 0
    fallback_funds: list[str] = list(retained)

    for item in top_etfs:
        code = item["code"]
        holdings = fetch_moneydj_holdings(session, code, prev_fund=prev_funds.get(code))
        if holdings:
            funds_out[code] = {**item, **holdings}
            updated_count += 1
            cash_s = f"{holdings['cashPct']:.2f}%" if holdings["cashPct"] is not None else "未揭露"
            print(
                f"      [OK] #{item['aumRank']:02d} {code:6s} {item['issuer']:6s} "
                f"AUM={item['aumYi']:8.2f}億(Δ{item['aumDayDeltaYi'] or 0:+6.2f}) "
                f"| 股{holdings['stockWeightSum']:5.2f}% 期{holdings['futuresNetSum']:+6.2f}% "
                f"選{holdings['optionsNetSum']:+6.2f}% 現{cash_s} | {holdings['date']}"
            )
        elif code in prev_funds:
            preserved = dict(prev_funds[code])
            for k in (
                "aumYi", "aumPrevYi", "aumDayDeltaYi", "aumBasis", "aumRank",
                "rankingDate", "units", "unitChange", "netFlowYi", "nav", "navPrev", "navDate", "navTime", "issuer",
            ):
                preserved[k] = item[k]
            funds_out[code] = preserved
            if code not in fallback_funds:
                fallback_funds.append(code)
            print(f"      [FALLBACK] {code} kept previous holdings ({preserved.get('date')})")
        else:
            funds_out[code] = {
                **item,
                "date": "",
                "complete": False,
                "stocks": [],
                "stockWeightSum": 0.0,
                "futures": [],
                "futuresLongSum": 0.0,
                "futuresShortSum": 0.0,
                "futuresNetSum": 0.0,
                "options": [],
                "optionsNetSum": 0.0,
                "otherPositions": [],
                "otherPositionsSum": 0.0,
                "derivatives": [],
                "derivativesSum": 0.0,
                "cashPct": None,
                "cashSource": "",
                "source": "待補",
                "url": item.get("issuerUrl", ""),
            }
            fallback_funds.append(code)
            print(f"      [MISS] {code} no holdings found")
        time.sleep(REQUEST_DELAY_SEC)

    print("[4/5] Fetching daily closing quotes (TWSE MI_INDEX/OpenAPI + TPEx) ...")


    held_tickers: set[str] = set()
    for f in funds_out.values():
        for s in f.get("stocks", []):
            held_tickers.add(s[0])

    all_quotes = fetch_quotes(session,curr_rank_date,held_tickers)
    filtered_returns = {k: v for k, v in all_quotes["returns"].items() if k in held_tickers}
    filtered_prices = {k: v for k, v in all_quotes["prices"].items() if k in held_tickers}
    filtered_markets = {k: v for k, v in all_quotes["markets"].items() if k in held_tickers}
    filtered_excluded = {
        k: v for k, v in all_quotes["excludedReasons"].items() if k in held_tickers
    }

    quotes_out = {
        k:v for k,v in all_quotes.items()
        if k not in ("returns","prices","markets","excludedReasons")
    }
    quotes_out.update(returns=filtered_returns,prices=filtered_prices,
                      markets=filtered_markets,excludedReasons=filtered_excluded)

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
            "issuerCount": len({f.get("issuer") for f in funds_out.values() if f.get("issuer")}),
            "uniqueStocks": len(held_tickers),
            "quotedStocks": len(filtered_prices),
            "updatedFunds": updated_count,
            "fallbackFunds": fallback_funds,
            "sameDayCatalog": retained,
        },
    }

    SNAPSHOT_PATH.parent.mkdir(parents=True, exist_ok=True)
    day = datetime.now(TZ_TW).date().isoformat()
    research=ROOT_DIR/"data"/"research.json"
    quality.refresh(session,snapshot,prev,day,research,all_quotes["prices"],all_quotes["sources"]["TWSE"])
    quality.write(SNAPSHOT_PATH,snapshot)
    print("[5/5] Saving daily historical snapshot & index ...")
    save_daily_history(snapshot)
    quality.repair(session,ROOT_DIR/"data",limit=2)
    # The repair may have filled in today's TPEx prices, so report what was actually published.
    status=load_previous_snapshot()["quality"]

    size_kb = SNAPSHOT_PATH.stat().st_size / 1024
    print(
        f"\nDone! Wrote {SNAPSHOT_PATH} ({size_kb:.1f} KB) — "
        f"{snapshot['stats']['completeCount']}/{snapshot['stats']['totalFunds']} complete, "
        f"{len(filtered_excluded)} ex-div stocks tagged, "
        f"TWSE={quotes_out.get('twseDate')} TPEx={quotes_out.get('tpexDate')}."
    )
    if status["status"]!="complete":
        print("PARTIAL: review the quality field of data/snapshot.json before use",file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
