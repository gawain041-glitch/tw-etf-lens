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
        # Rows as published by TWSE for 2026 and 2027. The status is lower case there.
        self.holidays = {"2026":[["2026-01-02","國曆新年開始交易日","國曆新年開始交易。"],["2026-12-25","行憲紀念日","依規定放假1日。"]],
                         "2027":[["2027-01-01","中華民國開國紀念日","依規定放假1日。"],["2027-01-04","國曆新年開始交易日","國曆新年開始交易。"],
                                 ["2027-02-01","農曆春節前最後交易日","農曆春節前最後交易。\r\n2月2日及2月3日市場無交易，僅辦理結算交割作業。"],
                                 ["2027-02-02","市場無交易，僅辦理結算交割作業。",""],["2027-02-03","市場無交易，僅辦理結算交割作業。",""],
                                 ["2027-02-04","農曆除夕及春節","依規定於2月4日至2月10日放假7日。"]]}
        self.paid = [["115年12月21日","00713","元大台灣高息低波","1.250000","息"], ["115年12月21日","1101","台泥","1.0","權"],
                     ["115年12月23日","00907","永豐優息存股","0.268000","息"]]

    def get(self, url, timeout):
        if url.startswith(ev.CAL):
            month = "%d/%s/" % (int(url[-8:-4]) - 1911, url[-4:-2])
            return Reply({**self.cal, "data":[r for r in self.cal["data"] if r[0].startswith(month)]})
        if url == ev.DIV:
            return Reply(self.div)
        if url == ev.SPLIT:
            return Reply(self.split)
        if "holidaySchedule" in url:
            rows = self.holidays[url[-8:-4]]
            return Reply({"stat":"ok", "fields":["日期","名稱","說明"], "data":rows, "total":len(rows)})
        if url.startswith(ev.PAID):
            start, end = url.split("startDate=")[1].split("&endDate=")
            return Reply({"stat":"OK", "strDate":start, "endDate":end, "data":self.paid,
                          "fields":["資料日期","股票代號","股票名稱","權值+息值","權/息"]})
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

    def after_christmas(self):
        self.e.update(dates=["2026-12-23","2026-12-24"], through="2026-12-24")
        self.s.cal["data"] = [["115/12/23","500"], ["115/12/24","500"], ["115/12/28","500"]]
        self.s.split["date"] = "20261228"
        self.s.div.pop(0)

    def test_exchange_holiday_is_recognised(self):
        self.after_christmas()
        self.assertEqual(ev.sync_events(self.s, self.e, "2026-12-28"), dict(updated=True, warnings=[]))
        self.assertEqual(self.e["dates"], ["2026-12-23","2026-12-24","2026-12-28"])
        self.assertNotIn("dividendResults", self.e["eventChecks"][-1])

    def test_missing_weekday_is_not_a_holiday(self):
        self.after_christmas()
        self.s.holidays["2026"].pop()
        self.assertFalse(ev.sync_events(self.s, self.e, "2026-12-28")["updated"])
        self.assertEqual(self.e["through"], "2026-12-24")

    def test_only_closures_count_around_new_year(self):
        self.s.cal["data"] = [["116/01/29","1"], ["116/02/11","1"]]
        real = self.s.holidays["2027"]
        self.s.holidays["2027"] = real + [["2027-02-0%d" % d,"農曆除夕及春節",""] for d in (5,8,9)] + [["2027-02-10","農曆除夕及春節",""]]
        # The last session before the break must not be excused as a closure.
        with self.assertRaisesRegex(ValueError, "缺交易日 2027-02-01"):
            ev._sessions(self.s, "2027-01-29", "2027-02-11")

    def test_quiet_notice_list_uses_published_results(self):
        self.after_christmas()
        self.s.div.pop(0)
        self.assertEqual(ev.sync_events(self.s, self.e, "2026-12-28"), dict(updated=True, warnings=[]))
        self.assertEqual(self.e["events"], [])
        self.assertIn("endDate=20261228", self.e["eventChecks"][-1]["dividendResults"])

    def test_catch_up_recovers_dropped_dividend(self):
        self.s.div = self.s.div[2:]
        self.assertEqual(self.call(), dict(updated=True, warnings=[]))
        row = self.e["events"][0]
        self.assertEqual((len(self.e["events"]),row["code"],row["date"],row["amount"]), (1,"00907","2026-12-23",0.268))
        self.assertIn("startDate=20261123", row["source"])

    def test_catch_up_without_results_changes_nothing(self):
        self.s.div = self.s.div[2:]
        for rows in ([], self.s.paid[:2], [[*self.s.paid[2][:4],"權息"]], [[*self.s.paid[2][:3],"","息"]]):
            self.s.paid = rows
            self.unchanged()
