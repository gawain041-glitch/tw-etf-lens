import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import kgi

DAY = "2026-12-31"
EXAMPLES = {
    "00915": ("J015", "凱基優選高股息30", 13550030619, 479983000, 28.23),
    "00938": ("J017", "凱基優選30", 2676830199, 115516000, 23.17),
    "00952": ("J020", "凱基台灣AI 50", 3533917112, 248775000, 14.21),
    "009816": ("J023", "凱基台灣TOP50", 218561208152, 16436844000, 13.3),
    "00407A": ("J024", "主動凱基臺灣", 18119025785, 2627239000, 6.9),
}


def fixture(code="00915"):
    _, name, aum, units, nav = EXAMPLES[code]
    return f"""<h2>({code} {name})</h2>最新淨值 2026/12/31 28.25
        持股比重 (2026/12/31) <h4>基金資產</h4>
        <li>基金淨值資產價值 TWD${aum:,}</li>
        <li>基金在外流通單位數 {units:,}</li>
        <li>基金每單位淨值 {nav}</li><li>股票</li>
        證券代號 {code} ETF簡稱 {name} 成立日 2020/01/01"""


class TestKgi(unittest.TestCase):
    def test_all_funds_with_source_and_no_invented_change(self):
        for code, (identifier, name, aum, units, nav) in EXAMPLES.items():
            with self.subTest(code=code):
                row = kgi.parse(code, fixture(code), DAY)
                self.assertEqual(row["source"], "https://www.kgifund.com.tw/Fund/Detail?fundID=" + identifier)
                self.assertEqual((row["code"], row["date"], row["aum"], row["units"], row["nav"]),
                                 (code, DAY, aum, units, nav))
                self.assertIsNone(row["change"])

    def test_wrong_symbol_title_and_stale_holdings_are_not_accepted(self):
        for text in [fixture("00938"), fixture().replace("證券代號 00915", "證券代號 00938"),
                     fixture().replace("優選高股息30", "優選30", 1),
                     fixture().replace("(2026/12/31)", "(2026/12/30)"),
                     fixture().replace("ETF簡稱 凱基優選高股息30", "ETF簡稱 凱基優選30")]:
            with self.assertRaises(ValueError):
                kgi.parse("00915", text, DAY)

    def test_incomplete_or_ambiguous_balance_rows(self):
        for text in [fixture() + fixture(), fixture() + " 基金每單位淨值 28.23",
                     fixture().replace("TWD", "USD"), fixture().replace("479,983,000", "0"),
                     fixture().replace("28.23", "28.25"), fixture().replace("28.23", "28.234"),
                     fixture().replace("13,550", "13,55"), fixture().replace("479,983,000", "479,983,000.5")]:
            with self.assertRaises(ValueError):
                kgi.parse("00915", text, DAY)

    def test_redirects_and_unlisted_funds_fail_closed(self):
        response = SimpleNamespace(status_code=200, url=kgi.source("00938"),
                                   content=fixture().encode(), raise_for_status=lambda: None)
        session = SimpleNamespace(get=lambda *args, **kwargs: response)
        with self.assertRaises(ValueError):
            kgi.fetch(session, "00915", DAY)
        with self.assertRaises(ValueError):
            kgi.fetch(session, "00919", DAY)
