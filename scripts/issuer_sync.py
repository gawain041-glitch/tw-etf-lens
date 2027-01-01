"""Read public issuer disclosures. Preserve both original snapshots and confirmed history."""
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from time import monotonic, sleep
from urllib.parse import urlsplit
import requests
import ftft
import kgi
import pcf_tw
import taishin
from pcf_tw import _day, parse_pcf

TWSE = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json"
PCF = {c: ftft.BASE + number for c,number in ftft.CODES.items()}
PCF.update(pcf_tw.PCF)
PCF.update({c: kgi.source(c) for c in kgi.CODES})
PCF.update({c: taishin.source(c) for c in taishin.CODES})


def feed_names():
    return {**dict.fromkeys(ftft.CODES, "富蘭克林華美投信"),
            **dict.fromkeys(pcf_tw.YUANTA, "元大投信"),
            **dict.fromkeys(pcf_tw.CAPITAL, "群益投信"),
            **dict.fromkeys(kgi.CODES, "凱基投信"),
            **dict.fromkeys(taishin.CODES, "台新投信")}


def _fetch(session, code, day, posted=None):
    if code in ftft.CODES:
        return ftft.fetch(session, code, day)
    if code in kgi.CODES:
        return kgi.fetch(session, code, day)
    if code in taishin.CODES:
        return taishin.fetch(session, code, day, posted)
    if posted:
        return pcf_tw.fetch_previous(session, code, day, posted)
    return pcf_tw._fetch(session, code, day)


def merge_fact(evidence, row):
    """One row per security and NAV date. A snapshot may never stand in for a missing publication."""
    code, day = row['code'], _day(row['date'])
    units, aum, nav, change = (row.get(k) for k in ('units','aum','nav','change'))
    u = urlsplit(row.get('source', ''))
    allowed = {urlsplit(PCF[code]).hostname}
    if code in pcf_tw.YUANTA:
        allowed.add("etfapi.yuantaetfs.com")
    if (u.scheme != 'https' or u.hostname not in allowed or u.username or u.password
            or day != row['date'] or row.get('calc')):
        raise ValueError("來源、商品或淨值日不符")
    if (not all(type(x) is int and 0 < x <= 2**53-1 for x in (units, aum))
            or type(nav) not in (float,int) or not 0 < nav < 10**8
            or (change is not None and (type(change) is not int or not 0 < units-change <= 2**53-1))
            or (Decimal(aum)/units).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) != Decimal(str(nav))):
        raise ValueError("申購清單數值未通過驗算")
    facts = evidence.setdefault("facts", [])
    old = [f for f in facts if f["code"] == code and f["date"] == day]
    if len(old)>1 or old and not old[0].get("calc") and any(
        old[0].get(k) is not None and old[0][k] != row.get(k) for k in ("units","aum","nav","change")
    ):
        raise ValueError("投信清單與既有核對值衝突或重複，保留原值")
    days = evidence.get("dates", [])
    if day in days:
        pos = days.index(day)
        for neighbor in facts:
            if neighbor['code']!=code or neighbor.get('calc') or not neighbor.get('units'):
                continue
            if pos and neighbor["date"]==days[pos-1] and change is not None:
                if neighbor["units"] + change != units:
                    raise ValueError("單位增減與前次核對值不符，請確認日曆或分割")
            if pos+1<len(days) and neighbor["date"]==days[pos+1] and neighbor.get('change') is not None:
                if units + neighbor["change"] != neighbor["units"]:
                    raise ValueError("回補單位數與次一交易日清單不符")
    if old:
        old[0].update(row)
        old[0].pop('calc', None)
    else:
        facts.append(dict(row))


def sync_issuers(session, evidence, date, prices, price_source=TWSE, *, funds=None, pause=.75):
    date = _day(date)
    facts = evidence.setdefault("facts", [])
    quotes = evidence.setdefault("quote", {})
    sources = evidence.setdefault("quoteSources", {})
    updated, warnings, priced = [], [], []
    result = dict(updated=updated, warnings=warnings, priced=priced, repaired=[])
    feeds = evidence['issuerFeeds'] = feed_names()
    dates = evidence.get('dates', [])
    # Also try the preceding session, if a delayed publication was missed.
    prev = dates[-2] if len(dates)>=2 and dates[-1]==date else None
    last, stopped = {}, set()
    for code, issuer in feeds.items():
        if funds is not None:
            if code not in funds:
                continue
            if funds[code].get('issuer') != issuer:
                warnings.append(code+" 投信歸屬異動，等待確認")
                continue
        days = [date]
        if (prev and (code in ftft.CODES or code in pcf_tw.YUANTA or code in taishin.CODES)
                and not any(f['code']==code and f['date']==prev and not f.get('calc') for f in facts)):
            days.insert(0,prev)
        for day in days:
            if issuer in stopped:
                continue
            if isinstance(session,requests.Session) and issuer in last:
                sleep(max(0,pause+last[issuer]-monotonic()))
            try:
                row = _fetch(session,code,day,date if day!=date else None)
                if row['code'] != code or row['date'] != day:
                    raise ValueError("非指定商品或基準日")
                merge_fact(evidence,row)
                (updated if day==date else result['repaired']).append(code)
            except Exception as exc:
                err = exc.__cause__ or exc
                status = getattr(getattr(err, 'response',None),'status_code',None)
                if status in (401,403,429) or isinstance(err, (requests.Timeout, requests.ConnectionError)):
                    stopped.add(issuer)
                detail = str(exc)[:100] if isinstance(exc,ValueError) else type(exc).__name__
                warnings.append(f"{code} {day} 投信資料未更新，{detail}")
            finally:
                last[issuer] = monotonic()
    parsed=urlsplit(price_source or "")
    if parsed.scheme!="https" or not (parsed.hostname or "").endswith(".twse.com.tw"):
        warnings.append("未確認為上市官方行情來源，收盤價未更新")
        return result
    for code in sorted(set(quotes)|set(PCF)):
        try:
            v=prices.get(code)
            if v is None or isinstance(v,bool):
                raise ValueError("缺收盤價")
            p=Decimal(str(v))
            if not p.is_finite() or p<=0 or p>100000000:
                raise ValueError("收盤價無效")
            old=quotes.get(code,{}).get(date)
            if old is not None and Decimal(str(old))!=p:
                raise ValueError("與既有收盤衝突，保留原值")
            quotes.setdefault(code,{})[date]=float(p)
            sources.setdefault(code,{})[date]=price_source
            priced.append(code)
        except (InvalidOperation,ValueError,TypeError) as exc:
            warnings.append(code+" 行情未更新，"+(str(exc) if isinstance(exc,ValueError) else "收盤價格式無效"))
    return result
