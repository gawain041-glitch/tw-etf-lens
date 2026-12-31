"""Weekly TDCC shareholder distribution totals for the site's Taiwan ETFs.

TDCC dataset 11452, Government Open Data License v1.0. A weekly count refers to
one security after ID aggregation, with special-account exceptions. Do not sum
these counts across securities as unique investors or infer daily purchases.
"""
import csv
import hashlib
import io
import json
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests

DATA = Path(__file__).resolve().parents[1] / "data"
OFFICIAL = "https://opendata.tdcc.com.tw/getOD.ashx?id=1-5"
API = "https://openapi.tdcc.com.tw/v1/opendata/1-5"
# The bulk CSV at TDCC is overwritten. These frozen mirrors supply only the
# initial comparison, their URLs always remain distinct from the official feed.
ARCHIVE = ("https://raw.githubusercontent.com/wirelessr/tdcc-opendata-archive/"
           "00024a7ac66a89d036241af3a4b29a19a45323c2/snapshots/2026/")
SEED = {
    "2026-12-18": "f0ec7676cf77b012e8b92d320f78451274f255df",
    "2026-12-24": "ffe81b556d82cda272b7dfe9268ea3126b655edf",
}
FIELDS = ("資料日期", "證券代號", "持股分級", "人數")


def _parse(raw, codes, today):
    text = raw.decode("utf-8-sig").strip()
    if text.startswith("["):
        rows = json.loads(text)
    else:
        rows = csv.DictReader(io.StringIO(text))
        if not set(FIELDS).issubset(rows.fieldnames or ()):
            raise ValueError("集保 CSV 欄名異常")
    dates, records, invalid = set(), {}, set()
    for row in rows:
        if not isinstance(row, dict) or not all(k in row for k in FIELDS):
            raise ValueError("集保資料欄位不足")
        day, code, band, n = (str(row[k]).strip() for k in FIELDS)
        dates.add(day)
        if code not in codes:
            continue
        series = records.setdefault(code, {})
        if not (band.isdecimal() and 1 <= int(band) <= 17 and n.isdecimal()):
            invalid.add(code)
            continue
        level = int(band)
        if level in series:
            invalid.add(code)
        series[level] = int(n)
    if len(dates) != 1:
        raise ValueError("集保資料混期或無日期")
    stamp = dates.pop()
    if len(stamp) != 8 or not stamp.isdecimal():
        raise ValueError("集保資料日期格式不明")
    observed = datetime.strptime(stamp, "%Y%m%d").date()
    if observed > today or observed.weekday() > 4:
        raise ValueError("集保日期錯誤")
    counts = {}
    for code, series in records.items():
        if code in invalid or set(series) != set(range(1, 18)):
            continue
        # Grade 16 is a share balance adjustment, not another investor bracket.
        total = series[17]
        if 0 < total < 2**53 and sum(series[k] for k in range(1, 16)) == total:
            counts[code] = total
    if not counts:
        raise ValueError("沒有可驗證的集保持有人數")
    return observed.isoformat(), counts


def _get(session, url):
    response = session.get(url, timeout=(8, 40))
    response.raise_for_status()
    return response.content


def collect(previous, codes, session, today):
    if not codes:
        raise ValueError("沒有 ETF 代號")
    counts = {c: dict(values) for c, values in previous.get("counts", {}).items()}
    sources = dict(previous.get("sources", {}))
    dates = sorted(previous.get("dates", []))
    if dates != sorted(sources) or any(
            d not in sources or type(n) is not int or not 0 < n < 2**53
            for values in counts.values() for d, n in values.items()):
        raise ValueError("舊集保資料不一致，保留原檔")
    warnings = []

    def include(day, weekly, url):
        # Corrections to a previously stored total need manual reconciliation.
        if any(day in counts.get(c, {}) and counts[c][day] != n
               for c, n in weekly.items()):
            warnings.append(day + " 集保合計與原檔不同，保留原檔，待核對。")
            return
        old_codes = {c for c, values in counts.items() if day in values}
        if not old_codes.issubset(weekly):
            warnings.append(day + " 集保本次資料較少，保留原檔。")
            return
        for code, n in weekly.items():
            counts.setdefault(code, {})[day] = n
        sources[day] = url

    for day, expected in SEED.items():
        if day in sources or day > today.isoformat():
            continue
        url = ARCHIVE + day + ".csv"
        try:
            raw = _get(session, url)
            # Match the recorded Git blob identity of the original archived bytes.
            blob = b"blob %d\0" % len(raw) + raw
            if hashlib.sha1(blob, usedforsecurity=False).hexdigest() != expected:
                raise ValueError("存檔識別碼不符")
            observed, weekly = _parse(raw, codes, today)
            if day != observed:
                raise ValueError("存檔日期不符")
            include(day, weekly, url)
        except (ValueError, requests.RequestException, csv.Error):
            warnings.append(day + " 集保歷史備份未能核對。")

    for url in (OFFICIAL, API):
        try:
            day, weekly = _parse(_get(session, url), codes, today)
            if sources and day < max(sources):
                continue
            include(day, weekly, url)
            break
        except (ValueError, requests.RequestException, csv.Error):
            continue
    else:
        warnings.append("本次未能取得有效集保週資料，最新日期請依留存資料判讀。")
    dates = sorted(sources)
    if dates:
        latest = dates[-1]
        missing = sorted(c for c in codes if latest not in counts.get(c, {}))
        if missing:
            warnings.append(latest + " 集保人數缺漏或待核 " + "、".join(missing))
        if (today - date.fromisoformat(latest)).days > 8:
            warnings.append("集保最近一期超過八日，請核對公告進度。")
        if len(dates) > 1:
            d1, d2 = (date.fromisoformat(d) for d in dates[-2:])
            if d1 - timedelta(days=d1.weekday()) + timedelta(days=7) != d2 - timedelta(days=d2.weekday()):
                warnings.append("最近兩筆資料非相鄰週，不宜稱為單週變化。")
    if len(dates) < 2:
        warnings.append("未滿兩期，暫不計算受益人數變化。")
    return {
        "dates": dates, "counts": counts, "sources": sources, "warnings": warnings,
        "dataset": "臺灣集中保管結算所 集保戶股權分散表，政府資料開放授權條款第 1 版",
        "reference": "https://data.gov.tw/dataset/11452",
        "method": "單檔按集保 ID 歸戶，部分專戶例外。第 17 級合計經第 1 至 15 級人數覆算，跨檔不可加總為不重複人數。",
        "history": "raw.githubusercontent.com 的歷史 CSV 為第三方保存的集保原檔，非本次官方下載。",
    }


def main():
    path = DATA / "holders.json"
    previous = json.loads(path.read_text("utf-8")) if path.exists() else {}
    codes = set(json.loads((DATA / "snapshot.json").read_text("utf-8"))["funds"])
    today = datetime.now(timezone(timedelta(hours=8))).date()
    with requests.Session() as session:
        result = collect(previous, codes, session, today)
    tmp = path.with_suffix(".json.tmp")
    try:
        tmp.write_text(json.dumps(result, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
                       encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    for day in result["dates"][-2:]:
        print("TDCC", day, sum(day in result["counts"].get(c, {}) for c in codes), "/", len(codes))
    for message in result["warnings"]:
        print("::warning::" + message)


if __name__ == "__main__":
    main()
