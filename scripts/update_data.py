#!/usr/bin/env python3
"""
台股 ETF 持股透視 & 競品觀測站 — 每日自動資料更新腳本 (GitHub Actions / 本機適用)

資料來源：
1. TWSE 基本市況 all_etf.txt：全市場上市櫃 ETF 發行單位數、淨值與投信官網對應，動態計算 AUM 規模排名
2. TWSE OpenAPI t187ap47_L：上市 ETF 基本資料、主動/被動分類與國內外篩選
3. TWSE RWD MI_INDEX (+ OpenAPI STOCK_DAY_ALL 備援) & TPEx OpenAPI：上市櫃個股每日收盤價、漲跌幅與市場別
4. MoneyDJ ETF 全部持股頁 (Basic0007B)：AUM 前 30 大台股 ETF 每日完整成分股與期貨部位
5. 每日歷史快照歸檔：data/history/YYYY-MM-DD.json 與 data/history/index.json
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
HISTORY_DIR = ROOT_DIR / "data" / "history"
HISTORY_INDEX_PATH = HISTORY_DIR / "index.json"
TOP_N = 30
MAX_HISTORY_DAYS = 90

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
    """Convert ROC date like '1151208' or '20261210' to '2026-12-10'."""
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

    for code, m in twse_meta.items():
        if not m["isDomesticEquity"]:
            continue
        aum_info = aum_map.get(code)
        if not aum_info or aum_info["aumYi"] <= 0:
            continue
        seen.add(code)
        name = m["name"] or aum_info["name"]
        full_name = m["fullName"] or name
        candidates.append(
            {
                "code": code,
                "name": name,
                "fullName": full_name,
                "issuer": resolve_issuer(aum_info["issuerUrl"], name, full_name),
                "indexName": m["indexName"],
                "strategy": m["strategy"],
                "market": "上市",
                "aumYi": aum_info["aumYi"],
                "nav": aum_info["nav"],
                "rankingDate": aum_info["date"],
                "issuerUrl": aum_info["issuerUrl"],
            }
        )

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
                "issuer": resolve_issuer(aum_info["issuerUrl"], name, name),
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
    """Fetch complete daily holdings & futures from MoneyDJ Basic0007B."""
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
                if weight_val > 0:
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
        derivatives.sort(key=lambda x: x[2], reverse=True)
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


def fetch_twse_mi_index(session: requests.Session) -> tuple[str, dict[str, float], dict[str, float]]:
    """Fetch same-day TWSE closing quotes from official RWD MI_INDEX."""
    url = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json"
    r = session.get(url, timeout=25)
    r.raise_for_status()
    r.encoding = "utf-8"
    payload = r.json()
    if payload.get("stat") != "OK":
        return "", {}, {}

    iso_date = roc_to_iso(payload.get("date", ""))
    returns: dict[str, float] = {}
    prices: dict[str, float] = {}

    target_rows = None
    for tbl in payload.get("tables", []):
        fields = tbl.get("fields") or []
        data = tbl.get("data") or []
        if len(data) > 500 and "證券代號" in fields and "收盤價" in fields:
            target_rows = data
            break

    if not target_rows:
        return "", {}, {}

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
        if "X" in sign_text or "x" in sign_text or diff_val is None:
            # Ex-dividend / no-compare day: keep price, omit returnPct
            continue
        signed_change = -abs(diff_val) if "-" in sign_text else (abs(diff_val) if "+" in sign_text else 0.0)
        prev = close - signed_change
        if prev > 0:
            returns[code] = round((signed_change / prev) * 100.0, 4)

    return iso_date, returns, prices


def fetch_twse_openapi_quotes(session: requests.Session) -> tuple[str, dict[str, float], dict[str, float]]:
    """Fallback TWSE daily closing quotes from OpenAPI STOCK_DAY_ALL."""
    r = session.get("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", timeout=25)
    r.raise_for_status()
    r.encoding = "utf-8"
    twse_date = ""
    returns: dict[str, float] = {}
    prices: dict[str, float] = {}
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
    return twse_date, returns, prices


def fetch_quotes(session: requests.Session) -> dict[str, Any]:
    """Fetch TWSE (picking newest between MI_INDEX & OpenAPI) + TPEx daily closing quotes with per-market tags."""
    twse_date = ""
    twse_returns: dict[str, float] = {}
    twse_prices: dict[str, float] = {}

    try:
        mi_date, mi_ret, mi_px = fetch_twse_mi_index(session)
        if mi_px:
            twse_date, twse_returns, twse_prices = mi_date, mi_ret, mi_px
            print(f"      TWSE MI_INDEX loaded: {len(mi_px)} stocks ({mi_date})")
    except Exception as exc:
        print(f"[WARN] TWSE MI_INDEX fetch failed: {exc}", file=sys.stderr)

    try:
        oa_date, oa_ret, oa_px = fetch_twse_openapi_quotes(session)
        if oa_px and (not twse_prices or oa_date > twse_date):
            twse_date, twse_returns, twse_prices = oa_date, oa_ret, oa_px
            print(f"      TWSE STOCK_DAY_ALL selected (newer): {len(oa_px)} stocks ({oa_date})")
    except Exception as exc:
        print(f"[WARN] TWSE OpenAPI quote fetch failed: {exc}", file=sys.stderr)

    returns: dict[str, float] = dict(twse_returns)
    prices: dict[str, float] = dict(twse_prices)
    markets: dict[str, str] = {c: "TWSE" for c in twse_prices}

    tpex_date = ""
    try:
        r = session.get(
            "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes",
            timeout=25,
        )
        r.raise_for_status()
        r.encoding = "utf-8"
        tpex_count = 0
        for row in r.json():
            code = str(row.get("SecuritiesCompanyCode") or "").strip()
            if not code or code in prices:
                continue
            if not tpex_date and row.get("Date"):
                tpex_date = roc_to_iso(row["Date"])
            close = parse_float(row.get("Close"))
            change = parse_float(row.get("Change"))
            if close is not None and close > 0:
                prices[code] = round(close, 2)
                markets[code] = "TPEx"
                tpex_count += 1
                if change is not None:
                    prev = close - change
                    if prev > 0:
                        returns[code] = round((change / prev) * 100.0, 4)
        print(f"      TPEx OpenAPI loaded: {tpex_count} securities ({tpex_date})")
    except Exception as exc:
        print(f"[WARN] TPEx quote fetch failed: {exc}", file=sys.stderr)

    dates_list = [d for d in (twse_date, tpex_date) if d]
    return {
        "date": max(dates_list) if dates_list else "",
        "twseDate": twse_date,
        "tpexDate": tpex_date,
        "datesMatch": bool(twse_date and tpex_date and twse_date == tpex_date),
        "returns": returns,
        "prices": prices,
        "markets": markets,
    }


def load_previous_snapshot() -> dict[str, Any]:
    if not SNAPSHOT_PATH.exists():
        return {}
    try:
        return json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_daily_history(snapshot: dict[str, Any]) -> None:
    """Archive dated snapshot into data/history/YYYY-MM-DD.json and rebuild index.json."""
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
        [p for p in HISTORY_DIR.glob("????-??-??.json") if p.is_file()],
        key=lambda p: p.stem,
        reverse=True,
    )

    # Prune beyond MAX_HISTORY_DAYS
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
        except Exception:
            continue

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


def main() -> int:
    prev = load_previous_snapshot()
    prev_funds: dict[str, Any] = prev.get("funds", {})
    session = make_session()

    print("[1/5] Fetching live ETF AUM from TWSE all_etf.txt ...")
    aum_map = fetch_all_etf_aum(session)
    print(f"      Loaded {len(aum_map)} ETFs from all_etf.txt")

    print("[2/5] Fetching listed ETF catalog from TWSE t187ap47_L ...")
    twse_meta = fetch_twse_etf_meta(session)
    top_etfs = select_top_domestic_etfs(aum_map, twse_meta, top_n=TOP_N)
    print(f"      Selected Top {len(top_etfs)} domestic Taiwan equity ETFs by AUM")

    print("[3/5] Fetching complete daily holdings & futures for Top 30 ETFs ...")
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
                f"      [OK] #{item['aumRank']:02d} {code:6s} {item['issuer']:6s} {item['name']:10s} "
                f"AUM={item['aumYi']:8.2f}億 | 股{holdings['stockWeightSum']:5.2f}% 期{holdings['derivativesSum']:5.2f}% | {holdings['date']}"
            )
        elif code in prev_funds:
            preserved = dict(prev_funds[code])
            preserved["aumYi"] = item["aumYi"]
            preserved["aumRank"] = item["aumRank"]
            preserved["nav"] = item["nav"]
            preserved["issuer"] = item["issuer"]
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

    print("[4/5] Fetching daily closing quotes (TWSE MI_INDEX/OpenAPI + TPEx) ...")
    all_quotes = fetch_quotes(session)

    held_tickers: set[str] = set()
    for f in funds_out.values():
        for s in f.get("stocks", []):
            held_tickers.add(s[0])

    filtered_returns = {k: v for k, v in all_quotes["returns"].items() if k in held_tickers}
    filtered_prices = {k: v for k, v in all_quotes["prices"].items() if k in held_tickers}
    filtered_markets = {k: v for k, v in all_quotes["markets"].items() if k in held_tickers}

    if not filtered_prices and prev.get("quotes"):
        quotes_out = prev["quotes"]
    else:
        quotes_out = {
            "date": all_quotes["date"],
            "twseDate": all_quotes["twseDate"],
            "tpexDate": all_quotes["tpexDate"],
            "datesMatch": all_quotes["datesMatch"],
            "returns": filtered_returns,
            "prices": filtered_prices,
            "markets": filtered_markets,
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
            "issuerCount": len({f.get("issuer") for f in funds_out.values() if f.get("issuer")}),
            "uniqueStocks": len(held_tickers),
            "quotedStocks": len(filtered_prices),
            "updatedFunds": updated_count,
            "fallbackFunds": fallback_funds,
        },
    }

    SNAPSHOT_PATH.parent.mkdir(parents=True, exist_ok=True)
    SNAPSHOT_PATH.write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print("[5/5] Saving daily historical snapshot & index ...")
    save_daily_history(snapshot)

    size_kb = SNAPSHOT_PATH.stat().st_size / 1024
    print(
        f"\nDone! Wrote {SNAPSHOT_PATH} ({size_kb:.1f} KB) — "
        f"{snapshot['stats']['completeCount']}/{snapshot['stats']['totalFunds']} complete, "
        f"{snapshot['stats']['issuerCount']} issuers, "
        f"TWSE={quotes_out.get('twseDate')} TPEx={quotes_out.get('tpexDate')}."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
