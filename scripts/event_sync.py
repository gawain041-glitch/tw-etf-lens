"""TWSE listed ETF events. Commit only a complete, consecutive interval."""
from datetime import date as Day, timedelta
from decimal import Decimal
import re
from urllib.parse import urlparse

API = "https://openapi.twse.com.tw/v1/exchangeReport/"
RWD = "https://www.twse.com.tw/rwd/zh/"
CAL = RWD + "afterTrading/FMTQIK?response=json"
HOLIDAYS = RWD + "holidaySchedule/holidaySchedule?response=json&date="
DIV = API + "TWT48U_ALL"
RESULTS = RWD + "exRight/TWT49U?response=json&startDate="
SPLIT = RWD + "split/TWTC9U?response=json"
SPLIT_WEB = "https://www.twse.com.tw/zh/ETFortune/split"
MARKET = RWD + "afterTrading/MI_INDEX?type=ALLBUT0999&response=json&date="
ETF = re.compile(r"00\d{2,4}[A-Z]?")


def _require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _date(value):
    s = re.sub(r"[/年月日-]", "", str(value).strip())
    _require(s.isdigit() and len(s) in (7, 8), "日期格式異常")
    y = int(s[:-4]) + (1911 if len(s) == 7 else 0)
    return Day(y, int(s[-4:-2]), int(s[-2:])).isoformat()


def _get(session, url):
    r = session.get(url, timeout=15)
    r.raise_for_status()
    _require(urlparse(getattr(r, "url", url)).netloc == urlparse(url).netloc, "非證交所回應")
    return r.json()


def _table(obj, label):
    _require(isinstance(obj, dict) and obj.get("stat") == "OK", label + "無法核對")
    fields, data = obj["fields"], obj["data"]
    _require(isinstance(fields, list) and isinstance(data, list) and data, label + "空表")
    _require(int(obj.get("total", len(data))) == len(data), label + "清單截斷")
    _require(all(isinstance(r, list) and len(r) == len(fields) for r in data), label + "欄數不符")
    return [re.sub(r"\s|<[^>]*>", "", x) for x in fields], data


def _closures(session, year):
    """Check the requested year, and count only positively identified closures."""
    url = HOLIDAYS + str(year) + "0101"
    payload = _get(session, url)
    # TWSE uses lowercase "ok" for this report, uppercase "OK" for FMTQIK.
    _require(isinstance(payload, dict) and payload.get("stat") in ("ok", "OK"), "休市表無法核對")
    fields, rows = _table(dict(payload, stat="OK"), "休市表")
    heading = str(year - 1911) + "年市場開休市日期"
    _require(payload.get("queryYear") == year and payload.get("date") == str(year) + "0101"
             and re.sub(r"\s+", "", payload.get("title", "")) == heading, "休市表年份不符")
    _require(fields == ["日期", "名稱", "說明"], "休市表欄位異常")
    closed, seen = set(), set()
    for date, name, note in rows:
        day = _date(date)
        _require(day.startswith(str(year) + "-") and day not in seen, "休市表日期重複或異年")
        seen.add(day)
        # A last trading day can also mention the following holiday in its note.
        if re.search("開始交易|最後交易|恢復交易|照常交易", name + note):
            continue
        if re.search("放假|補假|休市|市場無交易", name + note):
            closed.add(day)
    _require(closed, "休市表空白或無可核日期")
    return closed, url


def _check_gaps(session, start, end, traded, sources):
    cursor = Day.fromisoformat(start)
    holidays = {}
    while cursor.isoformat() < end:
        cursor += timedelta(days=1)
        if cursor.weekday() >= 5 or cursor.isoformat() in traded:
            continue
        if cursor.year not in holidays:
            holidays[cursor.year], url = _closures(session, cursor.year)
            if url not in sources:
                sources.append(url)
        _require(cursor.isoformat() in holidays[cursor.year], "缺交易日 " + cursor.isoformat())


def _sessions(session, old, target):
    # Read all relevant monthly records, including the month of the last known session.
    first = Day.fromisoformat(old).replace(day=1)
    days, sources = [], []
    _require((Day.fromisoformat(target) - Day.fromisoformat(old)).days <= 31, "缺口過長，需另核歷史公告")
    while first.isoformat()[:7] <= target[:7]:
        url = CAL + "&date=" + first.strftime("%Y%m%d")
        payload = _get(session, url)
        fields, rows = _table(payload, "市場成交資訊")
        _require(fields[:2] == ["日期", "成交股數"], "市場日期欄異常")
        month = [_date(r[0]) for r in rows]
        _require(all(d.startswith(first.isoformat()[:7]) for d in month), "成交月份不符")
        _require(all(int(str(r[1]).replace(",", "")) > 0 for r in rows), "缺成交量")
        days.extend(month)
        sources.append(url)
        first = (first + timedelta(days=32)).replace(day=1)
    _require(days == sorted(set(days)) and old in days and target in days, "未涵蓋首尾交易日")
    add = [d for d in days if old < d <= target]
    # Missing weekdays must be positively identified as exchange holidays.
    _check_gaps(session, old, target, add, sources)
    return add, sources


def _payout(code, name, when, amount, url, label):
    amt = Decimal(str(amount).strip())
    _require(amt.is_finite() and 0 < amt <= 1000000, code + " 金額未公告")
    return dict(code=code, name=name.strip(), date=when, payDate=None,
                amount=float(amt), amountStatus="確定", partsStatus="未知", parts=None,
                source=url, sourceName=label)


def _result_dividends(session, days, old, existing, scope):
    """Recover expired advance notices from the exchange's final ex-date results."""
    # Include the most recent confirmed payout as a control where possible.
    # A day with no corporate actions can have no rows even in a complete report.
    last = days[-1]
    anchors = {key: event for key, event in existing.items()
               if key[1] <= old and event["amountStatus"] == "確定"
               and (scope is None or key[0] in scope)
               and (Day.fromisoformat(last) - Day.fromisoformat(key[1])).days <= 31}
    first = max((key[1] for key in anchors), default=days[0])
    start, end = first.replace("-", ""), last.replace("-", "")
    url = RESULTS + start + "&endDate=" + end
    result = _get(session, url)
    cols, rows = _table(result, "除權除息計算結果")
    _require(result.get("strDate", result.get("startDate")) == start and result.get("endDate") == end
             and "除權除息計算結果" in result.get("title", ""), "除權息結果期間不符")
    _require(cols[:7] == ["資料日期", "股票代號", "股票名稱", "除權息前收盤價",
                          "除權息參考價", "權值+息值", "權/息"], "除權息結果欄位異常")
    seen, actual = set(), {}
    counts = {day: 0 for day in days}
    for row in rows:
        when, code, name = _date(row[0]), row[1].strip(), row[2].strip()
        _require(first <= when <= last and (when <= old or when in counts), "除權息結果日期異常")
        _require(re.fullmatch(r"[0-9A-Z]{4,8}", code) and name, "除權息結果代號或名稱異常")
        key = code, when
        _require(key not in seen, "除權息結果重複")
        seen.add(key)
        if when > old:
            counts[when] += 1
        if not code.startswith("00") or (when <= old and key not in anchors):
            continue
        _require(ETF.fullmatch(code) and row[6].strip() == "息", code + " 除權息類別待核")
        actual[key] = _payout(code, name, when, row[5], url, "證交所除權除息計算結果表")
    for key, prior in anchors.items():
        if key[1] == first:
            _require(key in actual and actual[key]["amount"] == prior["amount"], "除息歷史對照不符")
    events = [r for key, r in actual.items() if key[1] > old]
    return events, dict(url=url, after=old, fromDate=first, through=last, rowsByDay=counts)


def _dividends(session, old, target, days, existing, scope):
    notice = _get(session, DIV)
    _require(isinstance(notice, list) and notice, "除息預告空白")
    selected, seen, etf_dates = [], set(), []
    for row in notice:
        when = _date(row["Date"])
        code = row["Code"].strip()
        _require(re.fullmatch(r"[0-9A-Z]{4,8}", code), "證券代號異常")
        if not code.startswith("00"):
            continue
        _require(ETF.fullmatch(code) and row["Name"].strip(), "ETF 名稱或代號異常")
        key = code, when
        _require(key not in seen, "重複除息預告")
        seen.add(key)
        etf_dates.append(when)
        if not old < when <= target:
            continue
        _require(when in days and row["Exdividend"] == "息", "除息日或權息別待核")
        selected.append(_payout(code, row["Name"], when, row["CashDividend"], DIV, "證交所除權除息預告表"))
    backup = None
    if not etf_dates or min(etf_dates) > days[0] or max(etf_dates) <= target:
        notices = selected
        selected, backup = _result_dividends(session, days, old, existing, scope)
        results = {(r["code"], r["date"]): r["amount"] for r in selected}
        _require(all(results.get((r["code"], r["date"])) == r["amount"] for r in notices),
                 "除息預告與計算結果不符")
    keyed = {(r["code"], r["date"]): r for r in selected}
    for key, event in existing.items():
        if old < key[1] <= target:
            _require(key in keyed and event["amount"] == keyed[key]["amount"], "既存公告與新資料不符")
    return selected, backup


def _check_market(session, days, events, scope=None):
    """Do not infer zero dividends solely from a gap in the announcement list."""
    urls = []
    for day in days:
        url = MARKET + day.replace("-", "")
        data = _get(session, url)
        _require(data.get("stat") == "OK" and _date(data["date"]) == day, "行情交叉核對日期不符")
        sheets = [t for t in data["tables"] if "證券代號" in (t.get("fields") or [])
                  and "收盤價" in t["fields"]]
        _require(len(sheets) == 1, "缺唯一完整上市行情表")
        sheet = sheets[0]
        fields, rows = sheet["fields"], sheet["data"]
        _require(len(rows) > 500 and int(sheet.get("total", len(rows))) == len(rows), "行情清單不完整")
        code_idx = fields.index("證券代號")
        sign_idx = next(i for i, name in enumerate(fields) if "漲跌" in name and "+" in name)
        marked, seen = set(), set()
        for row in rows:
            _require(len(row) == len(fields), "上市行情欄位不完整")
            code = str(row[code_idx]).strip()
            if not ETF.fullmatch(code):
                continue
            _require(code not in seen, "上市行情代號重複")
            seen.add(code)
            sign = re.sub(r"<[^>]*>", "", str(row[sign_idx])).strip()
            if "X" in sign.upper() or "除息" in sign:
                marked.add(code)
        _require("0050" in seen and "0056" in seen, "缺主要 ETF 行情")
        announced = {r["code"] for r in events if r["date"] == day}
        # Leveraged, inverse or commodity funds can have an X for a new
        # reference price without a cash payout. Verify only the research universe.
        if scope is not None:
            _require(scope and scope <= seen, "部分受查代號未列上市行情表，請確認分割或停牌")
            marked &= scope
            announced &= scope
        _require(marked == announced, day + " 行情除息標記與公告不符，待查 " +
                 "、".join(sorted(marked ^ announced)))
        urls.append(url)
    return urls


def _split_html(session):
    from bs4 import BeautifulSoup
    from email.utils import parsedate_to_datetime
    from datetime import timezone
    r=session.get(SPLIT_WEB,timeout=20)
    r.raise_for_status()
    _require(r.url.rstrip("/")==SPLIT_WEB, "分割來源異常")
    sent=parsedate_to_datetime(r.headers["Date"]).astimezone(timezone(timedelta(hours=8)))
    doc=BeautifulSoup(r.content.decode('utf-8-sig'),"html.parser")
    rows=[]
    for table in doc.select("table"):
        if "恢復買賣日期" not in table.get_text() or "ETF代號" not in table.get_text():
            continue
        for tr in table.select("tr"):
            vals=[cell.get_text(strip=True) for cell in tr.select("th,td")]
            if vals:
                rows.append(vals)
    _require(len(rows)>1,"分割備援清單缺漏")
    return {"date":sent.date().isoformat(),"stat":"OK","fields":rows[0],"data":rows[1:]}

def _splits(session, old, target, refs):
    source=SPLIT
    try:
        p = _get(session, SPLIT)
    except Exception:
        p = _split_html(session)
        source=SPLIT_WEB
    if isinstance(p,dict) and p.get("stat")=="OK" and not p.get("date"):
        p = _split_html(session)
        source=SPLIT_WEB
    cols, rows = _table(p, "ETF 分割預告")
    observed = _date(p.get("date", ""))
    # On weekends/holidays the response can postdate the latest TWSE close.
    # Never accept a stale list or one that crosses another trading session.
    lag = (Day.fromisoformat(observed) - Day.fromisoformat(target)).days
    _require(0 <= lag <= 10, "分割預告日期不符")
    if lag:
        _check_gaps(session, target, observed, [], refs)
    _require("分割" in "".join(cols), "非分割清單")
    def col(part):
        choices = [i for i, c in enumerate(cols) if part in c]
        _require(len(choices) == 1, "缺分割欄位 " + part)
        return choices[0]
    ci, si, ri = col("代號"), col("停止買賣日"), col("恢復買賣日")
    for row in rows:
        code = row[ci].strip()
        start, resume = _date(row[si]), _date(row[ri])
        _require(ETF.fullmatch(code) and start <= resume, "分割紀錄異常")
        # Current JS treats every covered day as split=false. Stop before crossing a split.
        _require(resume <= old or start > target, code + " 分割期間須另核單位")
    return len(rows),source,observed


def sync_events(session, evidence, date, listed_codes=None):
    """date must be the confirmed TWSE close date, in ISO format."""
    try:
        target, old = _date(date), _date(evidence["through"])
        dates = evidence["dates"]
        _require(dates and dates == sorted(set(dates)) and old == dates[-1], "原交易日及截止日不符")
        _require(target >= old, "交易日期倒退")
        if target == old:
            return {"updated": False, "warnings": []}
        days, refs = _sessions(session, old, target)
        table = {(r["code"], r["date"]): r for r in evidence["events"]}
        _require(len(table) == len(evidence["events"]), "原始公告重複")
        scope = set(listed_codes) if listed_codes is not None else None
        events,backup = _dividends(session, old, target, days, table, scope)
        n_splits,split_source,split_date = _splits(session, old, target, refs)
        market_refs = _check_market(session, days, events,scope)
        for row in events:
            k = row["code"], row["date"]
            if k not in table or table[k]["amountStatus"] != "確定":
                table[k] = row
        audit = {"after": old, "through": target, "sessions": days, "calendar": refs, "market": market_refs,
                 "dividends": DIV, "dividendCount": len(events), "split": split_source, "splitRows": n_splits,
                 "splitObserved": split_date}
        if backup is not None:
            audit["dividendResults"] = backup
        updated = dict(events=sorted(table.values(), key=lambda e: e["date"], reverse=True),
                       dates=dates + days, through=target, eventChecks=[*evidence.get("eventChecks", []), audit])
        if scope is not None:
            updated['eventScope']={**evidence.get('eventScope',{}),**{d:sorted(scope) for d in days}}
    except Exception as exc:
        return {"updated": False, "warnings": ["證交所交易日、配息或分割待查，保留原截止日。 " + str(exc)[:220]]}
    evidence.update(updated)
    return {"updated": True, "warnings": []}
