"""Verified TWSE session dates for the issuer-only calendar-day windows."""
from datetime import date as Day, timedelta
import json
from pathlib import Path
import re

from event_sync import CAL, _closures, _date, _get, _require, _table

RESEARCH = Path(__file__).resolve().parents[1] / "data" / "research.json"
# Unscheduled typhoon closure, independently corroborated by the absence of
# turnover in the exchange monthly report. Do not infer other special closures.
SPECIAL = {
    "2026-10-23": (
        "https://www.cna.com.tw/news/afe/202610220388.aspx",
        "https://wwwc.twse.com.tw/zh/announcement/announcement/detail.html?233B3393D1E411F19A80005056BE3760=",
    ),
}


def _check_archive(dates):
    archive = json.loads(RESEARCH.read_text(encoding="utf-8"))
    saved = archive["dates"]
    _require(saved and saved == sorted(set(saved)) and saved[0] == archive["from"]
             and saved[-1] == archive["through"], "站內事件日期起訖或順序不符")
    start, stop = max(saved[0], dates[0]), min(saved[-1], dates[-1])
    _require([d for d in dates if start <= d <= stop] == [d for d in saved if start <= d <= stop],
             "投信交易日與站內除息及分割查核日曆不符")


def calendar(session, end, count=90):
    """Include the session preceding the first calendar day, even across a holiday."""
    _require(isinstance(end, str) and Day.fromisoformat(end).isoformat() == end, "截止日格式無效")
    _require(type(count) is int and 1 <= count <= 90, "查核天數須介於 1 和 90")
    last = Day.fromisoformat(end)
    first = last - timedelta(days=count-1)
    # Check a full week ahead of the usual baseline to catch omitted weekdays.
    start = first - timedelta(days=8)
    one = timedelta(days=1)
    closed, refs = set(), []

    def add_year(year):
        holidays, url = _closures(session, year)
        closed.update(holidays)
        closed.update(d for d in SPECIAL if d.startswith(str(year) + "-"))
        refs.append(url)

    for year in range(start.year, last.year+1):
        add_year(year)

    def traded(day):
        return day.weekday() < 5 and day.isoformat() not in closed

    _require(traded(last), "截止日為休市日")
    baseline = first - one
    while not traded(baseline):
        baseline -= one
        if baseline < start:
            if baseline.year < start.year:
                add_year(baseline.year)
            start = baseline
    expected = []
    for date, urls in SPECIAL.items():
        if start.isoformat() <= date <= end:
            refs.extend(urls)
    day = start
    while day <= last:
        if traded(day):
            expected.append(day.isoformat())
        day += one

    sessions = []
    month = start.replace(day=1)
    while month <= last:
        query = month.strftime("%Y%m%d")
        url = CAL + "&date=" + query
        payload = _get(session, url)
        fields, rows = _table(payload, "證交所市場成交資訊")
        _require(payload.get("date") == query and fields[:2] == ["日期", "成交股數"],
                 "市場成交資訊查詢月份或欄位不符")
        month_dates = [_date(row[0]) for row in rows]
        _require(month_dates == sorted(set(month_dates)) and
                 all(d[:7] == month.isoformat()[:7] for d in month_dates), "交易日月份、順序或唯一性異常")
        for row, d in zip(rows, month_dates):
            volume = str(row[1])
            _require(re.fullmatch(r"(?:\d+|\d{1,3}(?:,\d{3})+)", volume)
                     and int(volume.replace(",", "")) > 0, "成交量異常 " + d)
            if start.isoformat() <= d <= end:
                sessions.append(d)
        refs.append(url)
        month = (month + timedelta(days=32)).replace(day=1)

    _require(sessions == expected, "成交紀錄與開休市日曆不符 " + "、".join(sorted(set(sessions)^set(expected))))
    _check_archive(sessions)
    return {"dates": sessions[sessions.index(baseline.isoformat()):], "sources": refs}
