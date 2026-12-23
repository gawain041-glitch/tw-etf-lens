"""Run python -B -m unittest discover -s tests -p test_event_sync.py"""
import unittest
from copy import deepcopy
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import event_sync as ev


class Reply:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


class Fake:
    def __init__(self):
        self.cal = {"stat":"OK", "fields":["日期", "成交股數"],
                    "data":[["115/12/21","300"], ["115/12/22","400"], ["115/12/23","500"]]}
        self.div = [dict(Date="1151221", Code="00713", Name="元大台灣高息低波", CashDividend="1.25", Exdividend="息"),
                    dict(Date="1151223", Code="00907", Name="永豐優息存股", CashDividend="0.268000", Exdividend="息"),
                    dict(Date="1160107", Code="00940", Name="元大台灣價值高息", CashDividend="", Exdividend="息")]
        self.split = {"stat":"OK", "date":"20261223",
                      "fields":["停止買賣日期","ETF代號","分割(反分割)","恢復買賣日期"],
                      "data":[["115/12/02","0053","分割","115/12/08"]]}
        self.sign = "<p>X</p>"

    def get(self, url, timeout):
        if url.startswith(ev.CAL):
            return Reply(self.cal)
        if url == ev.DIV:
            return Reply(self.div)
        if url == ev.SPLIT:
            return Reply(self.split)
        if url.startswith(ev.MARKET):
            date = url[-8:]
            rows = [[str(i), "31.1", "+"] for i in range(1101, 1602)]
            rows.extend([["0050","90","+"], ["0056","45","-"], ["00907","15",self.sign if date=="20261223" else "+"]])
            return Reply({"stat":"OK", "date":date, "tables":[
                {"fields":["證券代號","收盤價","漲跌(+/-)"],"data":rows}]})
        raise OSError("無回應")


class Checks(unittest.TestCase):
    def setUp(self):
        self.e = dict(through="2026-12-22", dates=["2026-12-21","2026-12-22"], events=[])
        self.s = Fake()

    def call(self):
        return ev.sync_events(self.s, self.e, "2026-12-23")

    def unchanged(self):
        original = deepcopy(self.e)
        result = self.call()
        self.assertFalse(result["updated"])
        self.assertTrue(result["warnings"])
        self.assertEqual(self.e, original)

    def test_event(self):
        self.assertEqual(self.call(), dict(updated=True, warnings=[]))
        self.assertEqual(self.e["through"], "2026-12-23")
        self.assertEqual(len(self.e["events"]), 1)
        row = self.e["events"][0]
        self.assertEqual((row["code"],row["amount"]), ("00907",0.268))
        self.assertIsNone(row["parts"])
        self.assertIsNone(row["payDate"])
        self.assertFalse(self.call()["updated"])

    def test_catch_up(self):
        self.e.update(dates=["2026-12-21"],through="2026-12-21")
        self.assertTrue(self.call()["updated"])
        self.assertEqual(self.e["dates"][-2:], ["2026-12-22","2026-12-23"])

    def test_missing_session(self):
        self.e.update(dates=["2026-12-21"],through="2026-12-21")
        self.s.cal["data"].pop(1)
        self.unchanged()

    def test_late_calendar(self):
        self.s.cal["data"].pop()
        self.unchanged()

    def test_incomplete_distribution(self):
        self.s.div[1]["CashDividend"] = ""
        self.unchanged()
        self.s.div = []
        self.unchanged()

    def test_omitted_event_in_middle_of_list(self):
        self.s.div.pop(1)
        self.unchanged()

    def test_missing_ex_marker(self):
        self.s.sign = "-"
        self.unchanged()

    def test_stale_or_partial(self):
        self.s.div.pop()
        self.unchanged()
        self.s = Fake()
        self.s.split["date"] = "20261222"
        self.unchanged()
        self.s = Fake()
        self.s.split["total"] = 2
        self.unchanged()

    def test_empty_or_active_split(self):
        self.s.split["data"][0][-1] = "115/12/23"
        self.unchanged()
        self.s.split["data"] = []
        self.unchanged()

    def test_existing_announcement_discrepancy(self):
        self.e["events"].append(dict(code="00907",date="2026-12-23",amount=0.256,amountStatus="確定"))
        self.unchanged()
