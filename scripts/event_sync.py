"""TWSE listed ETF events. Commit only a complete, consecutive interval."""
from datetime import date as Day, timedelta
from decimal import Decimal
import re
from urllib.parse import urlparse

API = "https://openapi.twse.com.tw/v1/exchangeReport/"
RWD = "https://www.twse.com.tw/rwd/zh/"
CAL = RWD + "afterTrading/FMTQIK?response=json"
DIV = API + "TWT48U_ALL"
PAID = RWD + "exRight/TWT49U?response=json"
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
    _require(isinstance(obj, dict) and str(obj.get("stat")).upper() == "OK", label + "無法核對")
    fields, data = obj["fields"], obj["data"]
    _require(isinstance(fields, list) and isinstance(data, list) and data, label + "空表")
    _require(int(obj.get("total", len(data))) == len(data), label + "清單截斷")
    _require(all(isinstance(r, list) and len(r) == len(fields) for r in data), label + "欄數不符")
    return [re.sub(r"\s|<[^>]*>", "", x) for x in fields], data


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
    cursor = Day.fromisoformat(old)
    holidays = {}
    while cursor.isoformat() < target:
        cursor += timedelta(days=1)
        if cursor.weekday() >= 5 or cursor.isoformat() in add:
            continue
        if cursor.year not in holidays:
            url = RWD + "holidaySchedule/holidaySchedule?response=json&date=" + str(cursor.year) + "0101"
            cols, rows = _table(_get(session, url), "休市表")
            when, name = cols.index("日期"), cols.index("名稱")
            # The table lists closures, plus sessions named 最後交易日 or 開始交易日.
            holidays[cursor.year] = {_date(row[when]) for row in rows if "交易日" not in row[name]}
            sources.append(url)
        _require(cursor.isoformat() in holidays[cursor.year], "缺交易日 " + cursor.isoformat())
    return add, sources


def _past_dividends(session, first, target):
    """Ex-dividend results stay available after the short notice list has dropped them."""
    # A month of context keeps an ordinary quiet week from looking like a broken report.
    start = (Day.fromisoformat(first) - timedelta(days=30)).isoformat()
    url = PAID + "&startDate=" + start.replace("-", "") + "&endDate=" + target.replace("-", "")
    payload = _get(session, url)
    cols, rows = _table(payload, "除權息結果")
    _require(_date(payload["strDate"]) == start and _date(payload["endDate"]) == target, "除權息結果期間不符")
    day, code, name, amount, kind = (cols.index(c) for c in ("資料日期", "股票代號", "股票名稱", "權值+息值", "權/息"))
    found = {}
    for row in rows:
        key = row[code].strip(), _date(row[day])
        _require(start <= key[1] <= target, "除權息結果期間不符")
        if not key[0].startswith("00") or key[1] < first:
            continue
        _require(ETF.fullmatch(key[0]) and row[name].strip(), "除權息結果異常")
        _require(key not in found and row[kind].strip() == "息", key[0] + " 除權息結果待核")
        amt = Decimal(row[amount].strip())
        _require(amt.is_finite() and 0 < amt <= 1000000, key[0] + " 除息金額異常")
        found[key] = dict(code=key[0], name=row[name].strip(), date=key[1], payDate=None,
                          amount=float(amt), amountStatus="確定", partsStatus="未知", parts=None,
                          source=url, sourceName="證交所除權除息計算結果表")
    return found, url


def _dividends(session, old, target, days, existing):
    notice = _get(session, DIV)
    _require(isinstance(notice, list) and notice, "除息預告空白")
    selected, seen, notice_dates = [], set(), []
    for row in notice:
        when = _date(row["Date"])
        notice_dates.append(when)
        code = row["Code"].strip()
        _require(re.fullmatch(r"[0-9A-Z]{4,8}", code), "證券代號異常")
        if not code.startswith("00"):
            continue
        _require(ETF.fullmatch(code) and row["Name"].strip(), "ETF 名稱或代號異常")
        key = code, when
        _require(key not in seen, "重複除息預告")
        seen.add(key)
        if not old < when <= target:
            continue
        _require(when in days and row["Exdividend"] == "息", "除息日或權息別待核")
        amt = Decimal(str(row["CashDividend"]).strip())
        _require(amt.is_finite() and 0 < amt <= 1000000, code + " 金額未公告")
        selected.append(dict(code=code, name=row["Name"].strip(), date=when, payDate=None,
                             amount=float(amt), amountStatus="確定", partsStatus="未知", parts=None,
                             source=DIV, sourceName="證交所除權除息預告表"))
    _require(max(notice_dates) > target, "除息預告涵蓋不足")
    keyed = {(r["code"], r["date"]): r for r in selected}
    past_url = None
    if min(notice_dates) > days[0]:
        past, past_url = _past_dividends(session, days[0], target)
        _require(all(past.get(k, r)["amount"] == r["amount"] for k, r in keyed.items()), "除息預告與結果不符")
        keyed = {**past, **keyed}
    for key, event in existing.items():
        if old < key[1] <= target:
            _require(key in keyed and event["amount"] == keyed[key]["amount"], "既存公告與新資料不符")
    return list(keyed.values()), past_url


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


def _split_html(session, target):
    from bs4 import BeautifulSoup
    from email.utils import parsedate_to_datetime
    from datetime import timezone
    r=session.get(SPLIT_WEB,timeout=20)
    r.raise_for_status()
    _require(r.url.rstrip("/")==SPLIT_WEB, "分割來源異常")
    sent=parsedate_to_datetime(r.headers["Date"]).astimezone(timezone(timedelta(hours=8)))
    _require(sent.date().isoformat()==target,"分割清單回應非當日")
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
    return {"date":target,"stat":"OK","fields":rows[0],"data":rows[1:]}

def _splits(session, old, target):
    source=SPLIT
    try:
        p = _get(session, SPLIT)
    except Exception:
        p = _split_html(session, target)
        source=SPLIT_WEB
    if isinstance(p,dict) and p.get("stat")=="OK" and not p.get("date"):
        p = _split_html(session,target)
        source=SPLIT_WEB
    cols, rows = _table(p, "ETF 分割預告")
    _require(_date(p.get("date", "")) == target, "分割預告日期不符")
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
    return len(rows),source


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
        events, past_url = _dividends(session, old, target, days, table)
        n_splits,split_source = _splits(session, old, target)
        scope = set(listed_codes) if listed_codes is not None else None
        market_refs = _check_market(session, days, events,scope)
        for row in events:
            k = row["code"], row["date"]
            if k not in table or table[k]["amountStatus"] != "確定":
                table[k] = row
        audit = {"after": old, "through": target, "sessions": days, "calendar": refs, "market": market_refs,
                 "dividends": DIV, "dividendCount": len(events), "split": split_source, "splitRows": n_splits}
        if past_url:
            audit["dividendResults"] = past_url
        updated = dict(events=sorted(table.values(), key=lambda e: e["date"], reverse=True),
                       dates=dates + days, through=target, eventChecks=[*evidence.get("eventChecks", []), audit])
        if scope is not None:
            updated['eventScope']={**evidence.get('eventScope',{}),**{d:sorted(scope) for d in days}}
    except Exception as exc:
        return {"updated": False, "warnings": ["證交所交易日、配息或分割待查，保留原截止日。 " + str(exc)[:220]]}
    evidence.update(updated)
    return {"updated": True, "warnings": []}
