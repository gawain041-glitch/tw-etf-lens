"""Yuanta and Capital ETF creation/redemption disclosures by NAV date."""
from datetime import date as Day
from decimal import Decimal, ROUND_HALF_UP
from urllib.parse import urlsplit
from bs4 import BeautifulSoup
import re
import unicodedata

YUANTA = ("0050", "0056", "00713", "0051", "0053", "0055", "006203", "00850", "00940")
# Use issuer title names, which can differ from exchange short names.
CAPITAL = {
    "00919": (195, "群益台灣精選高息"),
    "00923": (365, "群益台灣ESG低碳50"),
    "00927": (366, "群益半導體收益"),
    "00946": (388, "群益科技高息成長"),
    "00982A": (399, "群益台灣精選強棒主動"),
    "00992A": (500, "群益台灣科技創新主動式ETF"),
    "00415A": (504, "主動群益核心50"),
}
PCF = {code: "https://www.yuantaetfs.com/tradeInfo/pcf/"+code for code in YUANTA}
PCF.update({code: f"https://www.capitalfund.com.tw/etf/product/detail/{n}/buyback"
            for code, (n, _) in CAPITAL.items()})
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

    if code in CAPITAL:
        # Every product page also mentions other funds in the popular-search box.
        titles = soup.find_all("title")
        name = titles[0].get_text(strip=True) if len(titles) == 1 else ""
        name = re.sub(r"\s+", "", unicodedata.normalize("NFKC", name)).replace("臺", "台")
        if (not name.startswith(code + CAPITAL[code][1]) or "申購買回清單" not in name
                or text.count("申購買回清單公告") != 1):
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
    elif code in YUANTA:
        codes = re.findall(r"(?<!\d)(00\d{2,4}[A-Z]?)(?:基金簡稱|FundSimpleName):元大", text, re.I)
        if codes != [code]:
            raise ValueError("元大基金身分未確認，可能維護中")
        section=re.search(r"(?:實物|現金)申購買回清單公告|(?:Cash|Inkind)Creation/RedemptionPCF",text,re.I)
        if not section:
            raise ValueError("元大公告未載入")
        text=re.split(r"基金權重|投資區域|每(?:現金|實物)申購單位之受益權單位數|Creation/RedemptionUnitsperBasket",text[section.end():],maxsplit=1,flags=re.I)[0]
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


_YUANTA_NAMES = {
    "0050": "元大台灣卓越50基金",
    "0051": "元大台灣中型100基金",
    "0053": "元大台灣電子科技基金",
    "0055": "元大台灣金融基金",
    "0056": "元大台灣高股息基金",
    "006203": "元大摩台基金",
    "00713": "元大台灣高股息低波動ETF基金",
    "00850": "元大台灣ESG永續ETF基金",
    "00940": "元大台灣價值高息ETF基金",
}


def fetch_previous(session, code, day, posted):
    """Query a PCF by announcement date, and return only the requested NAV date."""
    day, posted = _day(day), _day(posted)
    if code not in _YUANTA_NAMES or day >= posted:
        raise ValueError("元大歷史清單代號或日期次序無效")
    query_date = posted.replace("-", "")
    url = ("https://etfapi.yuantaetfs.com/ectranslation/api/bridge?"
           "APIType=ETFAPI&CompanyName=YUANTAFUNDS&PageName=/tradeInfo/pcf/"
           f"{code}&DeviceId=null&FuncId=PCF/Daily&ticker={code}&date={query_date}")
    res = session.get(url, timeout=15, allow_redirects=False)
    res.raise_for_status()
    if res.status_code != 200 or res.url != url:
        raise ValueError("元大歷史清單網址或狀態不符")
    payload = res.json()
    p = payload.get("PCF") if isinstance(payload, dict) else None
    if not isinstance(p, dict) or p.get("markcd") != code:
        raise ValueError("元大歷史清單基金代號不符")
    name = unicodedata.normalize("NFKC", str(p.get("fundname", ""))).replace("臺", "台")
    if re.sub(r"\s+", "", name) != _YUANTA_NAMES[code]:
        raise ValueError("元大歷史清單基金簡稱不符")
    if p.get("trandate") != day.replace("-", "") or p.get("anndate") != query_date:
        raise ValueError("元大歷史清單淨值日或公告日不符")

    def amount(field):
        value = str(p.get(field))
        if not re.fullmatch(r"[+-]?\d+(?:\.0+)?", value):
            raise ValueError("元大歷史清單整數欄位異常 " + field)
        return _int(value.split(".")[0])

    aum, units, change = map(amount, ("totalav", "osunit", "issuesdiff"))
    raw_nav = str(p.get("nav"))
    if not re.fullmatch(N, raw_nav):
        raise ValueError("元大歷史清單淨值格式異常")
    nav = Decimal(raw_nav)
    if min(aum, units, nav) <= 0 or units - change <= 0:
        raise ValueError("元大歷史清單單位數、淨資產或淨值非正數")
    if (Decimal(aum)/units).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) != nav:
        raise ValueError("元大歷史清單淨資產除以單位數與公告淨值不符")
    return dict(code=code, date=day, units=units, aum=aum, nav=float(nav), change=change,
                source=url, note=f"元大歷史申購買回清單，按淨值日歸屬，公告日 {posted}")
