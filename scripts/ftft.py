"""Read dated public asset disclosures from Franklin Templeton SinoAm ETF."""
from datetime import date as Date, datetime, timezone, timedelta
from decimal import Decimal, ROUND_HALF_UP
import re

CODES = {"00905": "131", "00961": "162"}
BASE = "https://www.ftft.com.tw/official/api/etf/shares/"
TW = timezone(timedelta(hours=8))


def source(code, day):
    if day != Date.fromisoformat(day).isoformat():
        raise ValueError("日期格式錯誤")
    return BASE + CODES[code] + "?date=" + day.replace("-", "")


def parse(code, payload, day):
    if (not isinstance(payload, dict) or payload.get("StockCode") != code
            or code not in CODES or str(payload.get("FundID")) != CODES[code]
            or not str(payload.get("FundName")).startswith("富蘭克林華美")):
        raise ValueError("富蘭克林華美基金代號或名稱不符")
    stamp = payload.get("AssetDate")
    if not isinstance(stamp, str):
        raise ValueError("未列基金資產日")
    dt = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    if dt.tzinfo is None or dt.astimezone(TW).date().isoformat() != day:
        raise ValueError("資產日與要求的台灣交易日不符")
    units, aum = payload.get("TotalUnitsOutstanding"), payload.get("FundNetAssetValue")
    if not all(type(v) is int and 0 < v <= 9007199254740991 for v in (units, aum)):
        raise ValueError("單位數或淨資產總額異常")
    raw = payload.get("NetAssetValuePerUnit")
    if (payload.get("NetAssetValuePrecision") != 2 or type(raw) not in (float, int)
            or not re.fullmatch(r"\d+(?:\.\d{1,2})?", str(raw)) or raw <= 0):
        raise ValueError("每單位淨值或公告精度待核")
    if (Decimal(aum) / units).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) != Decimal(str(raw)):
        raise ValueError("淨資產除以流通單位與公告淨值不符")
    return dict(code=code, date=day, units=units, aum=aum, nav=raw, change=None,
                source=source(code, day),
                note="富蘭克林華美投信基金資產公告。台灣資產日，單位增減由相鄰交易日流通單位數另計。")


def fetch(session, code, day):
    url = source(code, day)
    r = session.get(url, timeout=(5, 18), allow_redirects=False)
    r.raise_for_status()
    if r.status_code != 200 or r.url != url:
        raise ValueError("基金資產公告來源異常")
    return parse(code, r.json(), day)
