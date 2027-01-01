"""KGI Taiwan ETF balances from the dated holdings section of each fund page."""
from datetime import date as Day
from decimal import Decimal, ROUND_HALF_UP
import re
import unicodedata

from bs4 import BeautifulSoup


CODES = {"00915": "J015", "00938": "J017", "00952": "J020", "009816": "J023", "00407A": "J024"}
NAMES = {"00915": "凱基優選高股息30", "00938": "凱基優選30", "00952": "凱基台灣AI50",
         "009816": "凱基台灣TOP50", "00407A": "主動凱基台灣"}
BASE = "https://www.kgifund.com.tw/Fund/Detail?fundID="
INTEGER = r"(?:\d{1,3}(?:,\d{3})+|\d+)"


def source(code):
    if code not in CODES:
        raise ValueError("不支援的凱基基金代號")
    return BASE + CODES[code]


def parse(code, content, day):
    url = source(code)
    if not isinstance(day, str) or Day.fromisoformat(day).isoformat() != day:
        raise ValueError("凱基資料日期無效")
    soup = BeautifulSoup(content, "html.parser")
    for tag in soup.select("script,style,noscript,template"):
        tag.decompose()
    text = unicodedata.normalize("NFKC", soup.get_text(" ", strip=True)).replace("臺", "台")
    text = re.sub(r"\s+", "", text)
    # Match the basic-information block, not a menu or a company in the stock list.
    identity = re.findall(r"證券代號(00\d{2,4}[A-Z]?)ETF簡稱([^()]{1,40}?)成立日", text)
    if identity != [(code, NAMES[code])] or f"({code}{NAMES[code]})" not in text:
        raise ValueError("凱基代號或基金簡稱未確認")
    # The NAV widget and the positions section can be current as of different dates.
    balances = re.findall(
        rf"持股比重\((\d{{4}}/\d{{2}}/\d{{2}})\)基金資產"
        rf"基金淨值資產價值TWD\$({INTEGER})基金在外流通單位數({INTEGER})"
        r"基金每單位淨值(\d+(?:\.\d{1,2})?)(?=股票)", text)
    if len(balances) != 1 or any(text.count(label) != 1 for label in (
            "基金淨值資產價值", "基金在外流通單位數", "基金每單位淨值")):
        raise ValueError("凱基持股比重或基金資產欄位缺漏或不唯一")
    asof, aum, units, nav = balances[0]
    if asof.replace("/", "-") != day:
        raise ValueError(f"凱基持股比重資料日 {asof}，非 {day}")
    aum, units = int(aum.replace(",", "")), int(units.replace(",", ""))
    nav = Decimal(nav)
    if min(aum, units, nav) <= 0 or max(aum, units) > 2**53-1:
        raise ValueError("凱基淨資產、流通單位數或淨值無效")
    if (Decimal(aum)/units).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) != nav:
        raise ValueError("凱基淨資產除以流通單位數與公告淨值不符")
    return dict(code=code, date=day, units=units, aum=aum, nav=float(nav), change=None,
                source=url, note="凱基投信持股比重表，依基金資產欄日期，未列單位數增減")


def fetch(session, code, day):
    url = source(code)
    response = session.get(url, headers={"Accept-Language": "zh-TW,zh;q=0.9"},
                           timeout=15, allow_redirects=False)
    response.raise_for_status()
    if response.status_code != 200 or response.url != url:
        raise ValueError("凱基資料轉址或回應不符")
    return parse(code, response.content.decode("utf-8-sig"), day)
