"""Taishin domestic ETF PCFs. DataDate selects a notice, not its NAV date."""
from datetime import date as Day, datetime
from decimal import Decimal, ROUND_HALF_UP
import re
import unicodedata

from bs4 import BeautifulSoup
import requests

CODES = {
    "00947": "台新台灣IC設計動能ETF基金",
    "00904": "台新台灣全市場半導體精選30ETF基金",
    "00416A": "台新台灣中小主動式ETF基金",
    "00936": "台新台灣永續高息中小型ETF基金",
    "00962": "台新台灣AI優息動能ETF基金",
    "00987A": "台新台灣優勢成長主動式ETF基金",
}
BASE = "https://www.tsit.com.tw/ETF/Home/Pcf/"
DATE = r"(?:[0-9]{4}/[0-9]{2}/[0-9]{2}|[0-9]{2}/[0-9]{2}/[0-9]{4})"
INT = r"(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)"


def _iso(value):
    if not isinstance(value, str) or Day.fromisoformat(value).isoformat() != value:
        raise ValueError("台新日期無效")
    return value


def _listed_date(value):
    # The server renders both YYYY/MM/DD and MM/DD/YYYY.
    fmt = "%Y/%m/%d" if value[4] == "/" else "%m/%d/%Y"
    return datetime.strptime(value, fmt).date().isoformat()


def source(code, posted=None):
    if code not in CODES:
        raise ValueError("未收錄此台新代號")
    return BASE + code + "?FundType=ALL" + ("&DataDate=" + _iso(posted) if posted is not None else "")


def parse(code, content, day, posted=None):
    url = source(code, posted)
    if posted is not None and posted <= _iso(day):
        raise ValueError("台新清單適用日應晚於淨值日")
    soup = BeautifulSoup(content, "html.parser")
    for node in soup.select("script,style,noscript,template"):
        node.decompose()
    text = unicodedata.normalize("NFKC", soup.get_text(" ", strip=True))
    text = re.sub(r"\s+", "", text).replace("臺", "台").replace("−", "-")

    def one(pattern, name):
        matches = re.findall(pattern, text)
        if len(matches) != 1:
            raise ValueError("台新" + name + "缺漏或不唯一")
        return matches[0]

    label = re.escape(CODES[code])
    if code == "00904":
        label += r"(?:\(原名稱:新光台灣全市場半導體精選30ETF基金\))?"
    one(rf"查詢日期{label}\({code}\)日期:", "基金身分")
    if text.count("申購買回清單公告") != 1:
        raise ValueError("台新清單公告不唯一")
    text = text.split("申購買回清單公告", 1)[1]
    actual = _listed_date(one(rf"({DATE})每基數實際申購總價金\(元\)", "實際申購價金日"))
    diff = _listed_date(one(rf"({DATE})每基數申購總價金差額\(元\)", "價金差額日"))
    if actual != diff or actual != _iso(day):
        raise ValueError(f"台新兩項申購價金日期為 {actual}、{diff}，未同時符合 {day}")
    aum = one(rf"基金淨資產價值\(元\)TWD({INT})每申購基數之預收申購總價金", "淨資產")
    nav = Decimal(one(r"每受益權單位淨資產價值\(元\)TWD([0-9]+(?:\.[0-9]{1,2})?)已發行受益權", "淨值"))
    units = one(rf"已發行受益權單位總數({INT})與前日已發行單位差異數", "單位數")
    delta = one(rf"與前日已發行單位差異數(\({INT}\)|[+-]?{INT})每現金申購單位之受益權單位數", "單位增減")
    if delta.startswith("("):
        delta = "-" + delta[1:-1]
    aum, units, change = (int(x.replace(",", "")) for x in (aum, units, delta))
    if min(aum, units, nav, units-change) <= 0 or max(aum, units, abs(change), units-change) > 2**53 - 1:
        raise ValueError("台新清單單位數、淨資產或淨值超出範圍")
    if (Decimal(aum)/units).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) != nav:
        raise ValueError("台新淨資產除以單位數與公告淨值不符")
    return dict(code=code, date=day, units=units, aum=aum, nav=float(nav), change=change, source=url,
                note="台新投信申購買回清單，實際申購價金與價金差額日期一致")


def fetch(session, code, day, posted=None):
    url = source(code, posted)
    try:
        r = session.get(url, headers={"Accept-Language": "zh-TW,zh;q=0.9"},
                        timeout=15, allow_redirects=False)
        r.raise_for_status()
    except requests.RequestException as exc:
        raise ValueError("台新清單下載失敗 " + type(exc).__name__) from exc
    if r.status_code != 200 or r.url != url:
        raise ValueError("台新清單來源或網址不符")
    return parse(code, r.content.decode("utf-8-sig"), day, posted)
