import sys
import unittest
from pathlib import Path
from unittest.mock import Mock

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import taishin

DAY = "2026-12-30"
POSTED = "2026-12-31"
HTML = """
<button>查詢日期</button><h4>台新臺灣永續高息中小型ETF基金 (00936)</h4>
日期：<input value="2026-12-31">
申購買回清單公告
基金淨資產價值(元) TWD 3,529,903,919
每申購基數之預收申購總價金(元) TWD 10,690,000
每受益權單位淨資產價值(元) TWD 19.42
已發行受益權單位總數 181,797,000
與前日已發行單位差異數 (500,000)
每現金申購單位之受益權單位數 500,000
每現金申購單位約當市值(元) TWD 9,708,367
2026/12/30每基數實際申購總價金(元) TWD 9,720,075
2026/12/30每基數申購總價金差額(元) TWD (1,039,925)
"""


class TestTaishin(unittest.TestCase):
    def test_historical_notice_uses_value_date(self):
        r = taishin.parse("00936", HTML, DAY, POSTED)
        self.assertEqual((r["code"], r["date"], r["units"], r["change"], r["nav"], r["aum"]),
                         ("00936", DAY, 181797000, -500000, 19.42, 3529903919))
        self.assertEqual(r["source"], taishin.BASE + "00936?FundType=ALL&DataDate=2026-12-31")

    def test_us_dates_legacy_name_and_zero_are_valid(self):
        doc = (HTML.replace("00936", "00904")
               .replace("台新臺灣永續高息中小型ETF基金", "台新臺灣全市場半導體精選30ETF基金（原名稱:新光臺灣全市場半導體精選30ETF基金）")
               .replace("2026/12/30", "12/31/2026")
               .replace("3,529,903,919", "6,569,401,292").replace("19.42", "31.72")
               .replace("181,797,000", "207,112,000").replace("(500,000)", "0"))
        r = taishin.parse("00904", doc, POSTED)
        self.assertEqual((r["date"], r["units"], r["change"], r["nav"], r["aum"]),
                         (POSTED, 207112000, 0, 31.72, 6569401292))

    def test_identity_and_duplicate_guards(self):
        for code, doc in [("00962", HTML), ("00936", HTML + HTML), ("00936", "<script>" + HTML + "</script>"),
                          ("00905", HTML), ("00936", HTML.replace("台新臺灣", "其他台灣"))]:
            with self.subTest(code=code), self.assertRaises(ValueError):
                taishin.parse(code, doc, DAY)

    def test_separate_dates_and_calendar(self):
        for doc, day, posted in [(HTML, POSTED, None), (HTML, DAY, DAY), (HTML, DAY, "2026-12-29"),
                                 (HTML.replace("2026/12/30", "2026/12/29", 1), DAY, POSTED),
                                 (HTML.replace("2026/12/30", "2026/02/30"), DAY, POSTED)]:
            with self.subTest(posted=posted), self.assertRaises(ValueError):
                taishin.parse("00936", doc, day, posted)

    def test_malformed_and_unreconciled_numbers(self):
        for before, after in [("19.42", "19.43"), ("19.42", "19.421"),
                              ("181,797,000", "0"), ("3,529,903,919", "3,52,9903,919"),
                              ("(500,000)", "(500,000"), ("(500,000)", "181,797,000"),
                              ("TWD 19", "USD 19"), ("TWD 3,529", "TWD -3,529")]:
            with self.subTest(after=after), self.assertRaises(ValueError):
                taishin.parse("00936", HTML.replace(before, after), DAY)

    def test_delta_sign(self):
        for token, expected in [("+500,000", 500000), ("−500,000", -500000), ("500000", 500000)]:
            self.assertEqual(taishin.parse("00936", HTML.replace("(500,000)", token), DAY)["change"], expected)

    def test_get_origin_and_no_redirect(self):
        s = Mock()
        s.get.return_value = Mock(status_code=200, url=taishin.source("00936"), content=HTML.encode())
        self.assertEqual(taishin.fetch(s, "00936", DAY)["code"], "00936")
        self.assertFalse(s.get.call_args.kwargs["allow_redirects"])
        s.get.return_value.url = "https://example.org"
        with self.assertRaises(ValueError):
            taishin.fetch(s, "00936", DAY)
        s.get.side_effect = requests.Timeout()
        with self.assertRaises(ValueError):
            taishin.fetch(s, "00936", DAY)
