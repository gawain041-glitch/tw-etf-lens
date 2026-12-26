"""TPEx: exact-session close, no carry over across trading dates."""
import re
import math
import time
from datetime import date
from urllib.parse import urlencode

LATEST = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes"
DAILY = "https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes"
MIN_QUOTES = 450
RETRIES = 3
RETRY_WAIT = 180

def endpoint(day):
    return DAILY + "?" + urlencode({"response": "json", "date": day.replace("-", "/")})

def iso(text):
    s=str(text or "").strip()
    if s.isdigit() and len(s)==7:
        s=s[:3]+"/"+s[3:5]+"/"+s[5:]
    m=re.search(r"(?<!\d)(\d{3,4})(?:[年./-])?(\d{1,2})(?:[月./-])?(\d{1,2})(?:日)?(?!\d)",s)
    if not m:
        return None
    y,mo,d=map(int,m.groups())
    return date(y+1911 if y<1000 else y,mo,d).isoformat()

def num(s):
    try:
        x=float(str(s).strip().replace(",", "").replace("−","-").replace("－","-").replace("＋","+"))
        return x if math.isfinite(x) else None
    except ValueError:
        return None

def row_value(close, delta):
    price=num(close)
    if not price or price<=0:
        return None
    change=re.sub("<[^>]+>", "", str(delta if delta is not None else "")).strip()
    if "除" in change or change.lower().startswith("x"):
        return price, None, "除權息"
    diff=num(change)
    if diff is None or price-diff<=0:
        return price,None,"漲跌待查"
    return price,round(diff/(price-diff)*100,4),None

def parse(payload, day, minimum=MIN_QUOTES):
    if date.fromisoformat(day).isoformat()!=day:
        raise ValueError("日期格式")
    values={}
    def collect(k,px,chg):
        code=str(k).strip()
        if not re.fullmatch(r"[0-9]{4,6}[A-Z0-9]{0,2}",code):
            return
        v=row_value(px,chg)
        if not v:
            return
        if code in values and values[code]!=v:
            raise ValueError("重複且矛盾的行情 "+code)
        values[code]=v
    if isinstance(payload,list):
        for r in payload:
            if iso(r.get("Date"))!=day:
                raise ValueError("TPEx OpenAPI 交易日不符")
            collect(r["SecuritiesCompanyCode"],r["Close"],r.get("Change"))
    elif isinstance(payload,dict):
        if str(payload.get("stat","ok")).lower() not in ("ok","success"):
            raise ValueError("櫃買查無資料")
        for table in payload.get("tables",[]):
            headers=[str(k).strip() for k in table.get("fields",[])]
            def find(*names):
                return next((headers.index(k) for k in names if k in headers),None)
            code=find("代號","證券代號","股票代號")
            close=find("收盤","收盤價")
            change=find("漲跌","漲跌價差","漲跌(+/-)","漲跌價")
            if None in (code,close,change):
                continue
            dates=[iso(t) for t in [payload.get("date"),table.get("date"),table.get("title"),payload.get("reportDate")]]
            if set(filter(None,dates))!={day}:
                raise ValueError("櫃買報表交易日不符或未載明日期")
            for r in table["data"]:
                collect(r[code],r[close],r[change])
    if sum(1 for k in values if len(k)==4 and k.isdigit() and k[0]!='0')<minimum:
        raise ValueError(f"櫃買回應筆數不足，僅 {len(values)} 列")
    return values

def fetch(session, day, *, history=False, minimum=MIN_QUOTES, sleep=time.sleep, require=()):
    """Prefer the dated report. Retry timeout once. Check real coverage when known."""
    log=[]
    best=None
    urls=[endpoint(day)] if history else [LATEST,endpoint(day)]
    for url in urls+[endpoint(day)]:
        if log:
            sleep(1.25)
        try:
            response=session.get(url,timeout=(6,35),allow_redirects=False)
            if response.status_code!=200:
                if response.status_code in (403,429):
                    log.append(f"HTTP {response.status_code}")
                    break
                raise ValueError(f"HTTP {response.status_code}")
            response.encoding="utf-8"
            values=parse(response.json(),day,minimum)
            missing=set(require)-values.keys()
            if not missing:
                return values,url,log
            log.append(f"{day} missing {len(missing)} expected quotes")
            if best is None or len(missing)<best[0]:
                best=len(missing),values,url
        except Exception as exc:
            log.append(f"{type(exc).__name__} {str(exc)[:110]}")
    if best:
        return best[1],best[2],log
    raise ValueError("TPEx "+day+" "+" / ".join(log))

def fetch_patiently(session, day, *, retries=RETRIES, wait=RETRY_WAIT, sleep=time.sleep, **options):
    """TPEx read timeouts usually clear within minutes, so space whole rounds apart."""
    log=[]
    for attempt in range(retries+1):
        if attempt:
            sleep(wait)
        try:
            values,url,notes=fetch(session,day,sleep=sleep,**options)
            return values,url,log+notes
        except ValueError as exc:
            log.append(f"round {attempt+1}/{retries+1}: {exc}")
            print("TPEx",log[-1],flush=True)
    raise ValueError(f"TPEx {day} unavailable after {retries} retries")

def append_quotes(snap, values, source, day, *, partial=False):
    """Only fill missing prices. Do not overwrite any existing market or mix dates."""
    q=snap['quotes']
    if snap['rankingDate']!=day or q.get('twseDate')!=day or q.get('date')!=day or q.get('tpexDate') not in (day,"",None):
        raise ValueError("拒絕跨日補價")
    universe={r[0] for f in snap['funds'].values() for r in f['stocks']}
    added=[]
    for code in sorted(universe & values.keys()):
        price,ret,reason=values[code]
        if code in q['prices']:
            if q['markets'].get(code)=='TPEx' and q['prices'][code]!=price:
                raise ValueError("同日收盤衝突 "+code)
            continue
        if not math.isfinite(price) or price<=0 or (ret is None and not reason) or (ret is not None and not math.isfinite(ret)):
            raise ValueError("無法核對收盤報酬 "+code)
        q['markets'][code]='TPEx'
        q['prices'][code]=price
        if ret is not None:
            q['returns'][code]=ret
        if reason:
            q['excludedReasons'][code]=reason
        added.append(code)
    if added:
        q.pop('carried',None)
        q['tpexDate']=day
        q['datesMatch']=True
        q.setdefault('repairs',[]).append({'date':day,'source':source,'count':len(added),'codes':added,'partial':partial})
        snap['stats']['quotedStocks']=len(q['prices'])
    return len(added)
