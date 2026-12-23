"""Issuer PCF observations and official TWSE closing prices, no disk writes."""
from datetime import date as Day
from decimal import Decimal, ROUND_HALF_UP, InvalidOperation
from urllib.parse import urlsplit
from bs4 import BeautifulSoup
import re
import unicodedata

PCF = {code: "https://www.yuantaetfs.com/tradeInfo/pcf/"+code for code in ("0050","0056","00713")}
PCF["00919"] = "https://www.capitalfund.com.tw/etf/product/detail/195/buyback"
TWSE = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json"
D = r"\d{4}[-/]\d{2}[-/]\d{2}"
I = r"(?:\d{1,3}(?:,\d{3})+|\d+)(?![\d,.])"
N = r"\d+(?:\.\d{1,6})?(?![\d,.])"
M = r"(?:TWD|NTD)"


def _day(d):
    d = str(d)
    if not re.fullmatch(D,d):
        raise ValueError("日期無效")
    return Day.fromisoformat(d.replace("/","-")).isoformat()


def _int(s):
    if not re.fullmatch(rf"[+-]?{I}",s):
        raise ValueError("單位數或金額格式異常")
    number=int(s.replace(",",""))
    if abs(number)>9007199254740991:
        raise ValueError("超出網頁整數精度")
    return number


def parse_pcf(code,content,date):
    """Select the NAV date, independently of upload, split and announcement dates."""
    date=_day(date)
    soup=BeautifulSoup(content,"html.parser")
    for tag in soup.select("script,style,noscript,template"):
        tag.decompose()
    text=unicodedata.normalize("NFKC",soup.get_text(" ",strip=True)).replace("−","-")
    text=re.sub(r"\s+","",text)

    def one(pattern,field):
        matches=re.findall(pattern,text,re.I)
        if len(matches)!=1:
            raise ValueError(field+"缺漏或不唯一")
        return matches[0]

    if code=="00919":
        if "00919群益台灣精選高息" not in text or "申購買回清單公告" not in text:
            raise ValueError("群益基金身分或申購買回清單未確認")
        text=text.split("申購買回清單公告",1)[1].split("股票代號",1)[0]
        d=one(rf"({D})每基數申購總價金差額","群益價金差額日")
        if _day(d)!=_day(one(rf"({D})每基數實際申購總價金","群益實際價金日")):
            raise ValueError("群益日期不一致")
        aum=one(rf"基金淨資產價值\(元\){M}({I})","淨資產")
        nav=one(rf"每受益權單位淨資產價值\(元\)-台幣交易{M}({N})","淨值")
        units=one(rf"已發行受益權單位總數-台幣交易({I})","單位總數")
        change=one(rf"與前日已發行單位差異數-台幣交易([+-]?{I})","單位差異")
        note="群益投信申購買回清單，兩項每基數申購價金日期一致"
    elif code in PCF:
        if not re.search(rf"(?<!\d){code}(?:基金簡稱|FundSimpleName):元大",text,re.I):
            raise ValueError("元大基金身分未確認，可能維護中")
        section=re.search(r"(?:實物|現金)申購買回清單公告|(?:Cash|Inkind)Creation/RedemptionPCF",text,re.I)
        if not section:
            raise ValueError("元大公告未載入")
        text=re.split(r"基金權重|投資區域|每(?:現金|實物)申購單位之受益權單位數",text[section.end():],maxsplit=1)[0]
        aum=one(rf"(?:基金淨資產價值|FundNetAssetValue)(?:\(元\))?{M}({I})","淨資產")
        posted=_day(one(rf"(?:公告日期|AnnounceDate):({D})","公告日期"))
        units=one(rf"(?:已發行受益權單位總數|TotalOutstandingShares)({I})","單位總數")
        change,d,nav=one(rf"(?:與前日已發行單位差異數|NetChangeinOutstandingShares)([+-]?[\d,]+(?:\.0+)?)"
                         rf"({D})(?:每受益權單位淨資產價值\(元\)|NAVPerShare){M}({N})","淨值日及單位差異")
        change=change.split(".")[0]
        if posted<_day(d):
            raise ValueError("公告日期早於淨值日")
        note=f"元大申購買回清單，按淨值日歸屬，公告日 {posted}"
    else:
        raise ValueError("不支援該基金")
    if _day(d)!=date:
        raise ValueError(f"清單資料日 {_day(d)}，非 {date}")
    units,aum,change=map(_int,(units,aum,change))
    nav=Decimal(nav)
    if min(units,aum,nav)<=0 or units-change<=0:
        raise ValueError("單位、規模或淨值非正數")
    if (Decimal(aum)/units).quantize(Decimal("0.01"),rounding=ROUND_HALF_UP)!=nav:
        raise ValueError("清單淨資產除以單位數與公告淨值不符")
    return dict(code=code,date=date,units=units,aum=aum,nav=float(nav),change=change,source=PCF[code],note=note)


def _fetch(session,code,date):
    url=PCF[code]
    res=session.get(url,headers={"Accept-Language":"zh-TW,zh;q=0.9"},timeout=15)
    res.raise_for_status()
    expected,actual=urlsplit(url),urlsplit(getattr(res,"url",None) or url)
    if actual.scheme!="https" or actual.hostname not in {expected.hostname,expected.hostname[4:]} or actual.path.rstrip("/")!=expected.path:
        raise ValueError("維護中或轉址不符，未取得申購買回清單")
    raw=getattr(res,"content",None)
    return parse_pcf(code,raw.decode("utf-8-sig") if isinstance(raw,bytes) else res.text,date)


def sync_issuers(session,evidence,date,prices,price_source=TWSE):
    date=_day(date)
    facts=evidence.setdefault("facts",[])
    quotes=evidence.setdefault("quote",{})
    sources=evidence.setdefault("quoteSources",{})
    updated,warnings,priced=[],[],[]
    result=dict(updated=updated,warnings=warnings,priced=priced)
    for code in PCF:
        try:
            row=_fetch(session,code,date)
            old=[f for f in facts if f["code"]==code and f["date"]==date]
            if len(old)>1 or old and not old[0].get("calc") and any(
                old[0].get(k) is not None and old[0][k]!=row[k] for k in ("units","aum","nav","change")
            ):
                raise ValueError("投信清單與既有核對值衝突或重複，保留原值")
            days=sorted(set(evidence.get("dates",[]))|{date})
            pos=days.index(date)
            if pos and (Day.fromisoformat(date)-Day.fromisoformat(days[pos-1])).days<=4:
                prior=next((f for f in facts if f["code"]==code and f["date"]==days[pos-1]
                            and f.get("units") and not f.get("calc")),None)
                if prior and prior["units"]+row["change"]!=row["units"]:
                    raise ValueError("單位增減與前次核對值不符，請確認日曆或分割")
            if old:
                old[0].update(row)
                old[0].pop("calc",None)
            else:
                facts.append(row)
            updated.append(code)
        except Exception as exc:
            warnings.append(code+" 投信資料未更新，"+(str(exc) if isinstance(exc,ValueError) else type(exc).__name__))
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
