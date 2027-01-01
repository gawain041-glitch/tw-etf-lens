"""Public fund identity, double dating and value checks for Yuanta and Capital."""
from pathlib import Path
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from pcf_tw import PCF, _fetch, parse_pcf, fetch_previous


DATE = "2026-12-31"
CAPITAL_415 = """
<head><title>00415A 主動群益核心50｜申購買回清單</title></head>
熱門搜尋 00919 群益台灣精選高息 00923 群益台ESG低碳50
最新預估淨值 99.99
申購買回清單公告 基金淨資產價值(元) TWD 10,360,783,280
每受益權單位淨資產價值(元)-台幣交易 TWD 6.5
已發行受益權單位總數-台幣交易 1,594,190,000
與前日已發行單位差異數-台幣交易 -500,000
每現金申購單位之受益權單位數 500,000
2026-12-31每基數申購總價金差額(元)
2026-12-31每基數實際申購總價金(元)"""
YUANTA_51 = """
<h2>0051 Fund Simple Name：元大台灣中型100基金</h2>
Inkind Creation/Redemption PCF
Fund Net Asset Value NTD 3,078,813,907
Announce Date：2027/01/04
Total Outstanding Shares 26,500,000
Net Change in Outstanding Shares 0.00
2026/12/31 NAV Per Share NTD 116.18
Creation/Redemption Units per Basket 500,000
Total Outstanding Shares 5"""


class TestDisclosure(unittest.TestCase):
    def test_issuer_url_ids_are_distinct(self):
        self.assertEqual(len(PCF), len(set(PCF.values())))
        self.assertTrue(PCF["00923"].endswith("/365/buyback"))
        self.assertTrue(PCF["00982A"].endswith("/399/buyback"))
        self.assertTrue(PCF["006203"].endswith("/pcf/006203"))

    def test_active_etf_decrease_by_nav_day(self):
        r = parse_pcf("00415A", CAPITAL_415, DATE)
        self.assertEqual((r["units"], r["nav"], r["aum"], r["change"]),
                         (1594190000, 6.5, 10360783280, -500000))
        self.assertEqual(r["source"], PCF["00415A"])

    def test_related_search_is_not_fund_identity(self):
        for wrong in ("00919", "00923", "00992A"):
            with self.subTest(code=wrong), self.assertRaises(ValueError):
                parse_pcf(wrong, CAPITAL_415, DATE)
        for invalid in (CAPITAL_415.replace("主動群益核心50", "群益台灣精選高息"),
                        CAPITAL_415.replace(DATE, "2026-12-30", 1),
                        CAPITAL_415.replace("6.5", "6.6"),
                        CAPITAL_415 + "申購買回清單公告"):
            with self.assertRaises(ValueError):
                parse_pcf("00415A", invalid, DATE)

    def test_yuanta_english_pcf_uses_nav_date(self):
        r = parse_pcf("0051", YUANTA_51, DATE)
        self.assertEqual((r["units"], r["nav"], r["aum"], r["change"]),
                         (26500000, 116.18, 3078813907, 0))
        with self.assertRaises(ValueError):
            parse_pcf("0051", YUANTA_51, "2027-01-04")
        with self.assertRaises(ValueError):
            parse_pcf("0053", YUANTA_51, DATE)
        with self.assertRaises(ValueError):
            parse_pcf("0051", YUANTA_51 + "；0053 基金簡稱：元大台灣電子科技基金", DATE)

    def test_valid_body_from_wrong_url_is_rejected(self):
        response = SimpleNamespace(url=PCF["00919"], text=CAPITAL_415, raise_for_status=lambda: None)
        with self.assertRaises(ValueError):
            _fetch(SimpleNamespace(get=lambda *args, **kwargs: response), "00415A", DATE)


class TestYuantaPrevious(unittest.TestCase):
    def setUp(self):
        self.day = "2026-12-30"
        self.pcf = dict(fundid="1066", markcd="0050", fundname="元大台灣卓越50基金",
                        trandate="20261230", anndate="20261231", totalav=2490168590235,
                        osunit=27169000000, nav=91.65, issuesdiff=0)
        self.payload = {"PCF": self.pcf}
        self.status = 200
        self.url = ("https://etfapi.yuantaetfs.com/ectranslation/api/bridge?"
                    "APIType=ETFAPI&CompanyName=YUANTAFUNDS&PageName=/tradeInfo/pcf/"
                    "0050&DeviceId=null&FuncId=PCF/Daily&ticker=0050&date=20261231")
        self.response_url = self.url

    def get(self, url, **kwargs):
        self.assertEqual(url, self.url)
        self.assertFalse(kwargs["allow_redirects"])
        return SimpleNamespace(raise_for_status=lambda: None, status_code=self.status,
                               url=self.response_url, json=lambda: self.payload)

    def test_historical_row_is_dated_by_trade_day(self):
        row = fetch_previous(self, "0050", self.day, DATE)
        self.assertEqual((row["source"], row["date"], row["units"], row["change"],
                          row["aum"], row["nav"]),
                         (self.url, self.day, 27169000000, 0, 2490168590235, 91.65))

    def test_reject_bad_header_or_source(self):
        for code, day in [("00919", self.day), ("0050", DATE), ("0050", "2027-01-04")]:
            with self.assertRaises(ValueError):
                fetch_previous(self, code, day, DATE)
        for self.status, self.response_url in [(302, self.url), (200, PCF["0050"])]:
            with self.assertRaises(ValueError):
                fetch_previous(self, "0050", self.day, DATE)

    def test_historical_structure_and_fields(self):
        for self.payload in [None, [], {}, {"PCF": []}, {"PCF": None}]:
            with self.assertRaises(ValueError):
                fetch_previous(self, "0050", self.day, DATE)
        bad = [("markcd", "0056"), ("fundname", "元大台灣高股息基金"),
               ("trandate", "20261231"), ("anndate", "20270104"),
               ("osunit", True), ("osunit", "27169000000.05"), ("nav", "NaN"),
               ("nav", 91.66), ("totalav", 0), ("totalav", 10**17),
               ("issuesdiff", None), ("issuesdiff", 27169000000)]
        for field, value in bad:
            self.payload = {"PCF": {**self.pcf, field: value}}
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                fetch_previous(self, "0050", self.day, DATE)


if __name__ == "__main__":
    unittest.main()
