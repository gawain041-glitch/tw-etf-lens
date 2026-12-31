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


def html_table(fields, rows):
    def tr(row):
        return "<tr>" + "".join("<td>" + v + "</td>" for v in row) + "</tr>"
    return ("<table>" + tr(fields) + "".join(map(tr, rows)) + "</table>").encode()


def calendar(year, rows):
    return dict(stat="ok", date=str(year) + "0101", title=str(year - 1911) + " 年市場開休市日期",
                fields=["日期", "名稱", "說明"], data=rows, queryYear=year, total=len(rows))


class Fake:
    def __init__(self):
        self.cal = {"stat":"OK", "fields":["日期", "成交股數"],
                    "data":[["115/12/21","300"], ["115/12/22","400"], ["115/12/23","500"]]}
        self.div = [dict(Date="1151221", Code="00713", Name="元大台灣高息低波", CashDividend="1.25", Exdividend="息"),
                    dict(Date="1151223", Code="00907", Name="永豐優息存股", CashDividend="0.268000", Exdividend="息"),
                    dict(Date="1160107", Code="00940", Name="元大台灣價值高息", CashDividend="", Exdividend="息")]
        self.results = None
        self.split = {"stat":"OK", "date":"20261223",
                      "fields":["停止買賣日期","ETF代號","分割(反分割)","恢復買賣日期"],
                      "data":[["115/12/02","0053","分割","115/12/08"]]}
        self.sign = "<p>X</p>"
        self.holidays = {
            "2026": calendar(2026, [["2026-12-25", "行憲紀念日", "依規定放假1日。"]]),
            "2027": calendar(2027, [["2027-01-01", "中華民國開國紀念日", "依規定放假1日。"],
                                   ["2027-01-04", "國曆新年開始交易日", "國曆新年開始交易。"],
                                   ["2027-02-01", "農曆春節前最後交易日", "2月2日及2月3日市場無交易。"],
                                   ["2027-02-02", "市場無交易，僅辦理結算交割作業。", ""],
                                   ["2027-03-01", "和平紀念日", "於3月1日補假1日。"]])
        }

    def get(self, url, timeout):
        if url.startswith(ev.CAL):
            return Reply(self.cal)
        if url == ev.DIV:
            return Reply(self.div)
        if url.startswith(ev.RESULTS) and self.results is not None:
            return Reply(self.results)
        if url == ev.SPLIT:
            return Reply(self.split)
        if url.startswith(ev.HOLIDAYS):
            return Reply(self.holidays[url[-8:-4]])
        if url == ev.SPLIT_WEB:
            r = Reply(None)
            r.url, r.headers = url, {"Date":"Thu, 31 Dec 2026 17:00:00 GMT"}
            r.content = html_table(self.split["fields"], self.split["data"])
            return r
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
        self.target = "2026-12-23"

    def call(self):
        return ev.sync_events(self.s, self.e, self.target)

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

    def year_end(self):
        self.target = "2026-12-31"
        self.e.update(dates=["2026-12-24"], through="2026-12-24")
        self.s.cal["data"] = [["115/12/" + str(d), "600"] for d in (24, 28, 29, 30, 31)]
        self.s.split["date"] = "20270101"

    def test_year_end_with_holidays_and_no_dividends(self):
        self.year_end()
        del self.s.split["date"]  # HTML response sent on New Year's Day in Taipei.
        result = ev.sync_events(self.s, self.e, self.target, ["0050", "0056"])
        self.assertEqual(result, dict(updated=True, warnings=[]))
        audit = self.e["eventChecks"][-1]
        self.assertEqual(audit["sessions"], ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"])
        self.assertEqual([ev.HOLIDAYS + y for y in ("20260101", "20270101")], audit["calendar"][1:])
        self.assertEqual((audit["split"], audit["splitObserved"]), (ev.SPLIT_WEB, "2027-01-01"))
        self.assertEqual((len(audit["market"]), audit["dividendCount"]), (4, 0))
        self.assertEqual(self.e["eventScope"]["2026-12-31"], ["0050", "0056"])

    def expired(self):
        self.s.div = self.s.div[-1:]
        self.s.results = dict(stat="OK", strDate="20261223", endDate="20261223",
                              title="115年12月23日 至 115年12月23日 除權除息計算結果表",
                              fields=["資料日期", "股票代號", "股票名稱", "除權息前收盤價",
                                      "除權息參考價", "權值+息值", "權/息"],
                              data=[["115年12月23日", "00907", "永豐優息存股", "16.31", "16.04", "0.268000", "息"]])

    def test_expired_notice_recovers_amount_and_source(self):
        self.expired()
        self.assertEqual(self.call(), dict(updated=True, warnings=[]))
        record = self.e["eventChecks"][-1]["dividendResults"]
        self.assertEqual(record["rowsByDay"], {"2026-12-23": 1})
        self.assertEqual(self.e["events"][0]["source"], record["url"])
        self.assertEqual(self.e["events"][0]["amount"], 0.268)

    def year_end_expired(self):
        self.year_end()
        self.expired()
        self.e["dates"].insert(0, "2026-12-23")
        self.e["events"].append(dict(code="00907", date="2026-12-23", amount=0.268, amountStatus="確定"))
        self.s.results.update(endDate="20261231", title="115年12月23日 至 115年12月31日 除權除息計算結果表")
        self.s.results["data"].append(["115年12月31日", "6885", "全福生技", "23.35", "23.04", "0.305938", "權"])

    def test_expired_year_end_checks_anchor_and_all_sessions(self):
        self.year_end_expired()
        result = ev.sync_events(self.s, self.e, self.target, ["0050", "0056", "00907"])
        self.assertEqual(result, dict(updated=True, warnings=[]))
        self.assertEqual(len(self.e["events"]), 1)
        audit = self.e["eventChecks"][-1]
        self.assertEqual(len(audit["market"]), 4)
        self.assertEqual(audit["dividendCount"], 0)
        self.assertEqual(audit["dividendResults"]["fromDate"], "2026-12-23")
        self.assertEqual(list(audit["dividendResults"]["rowsByDay"].values()), [0, 0, 0, 1])

    def test_expired_bad_anchor_or_unverified_market(self):
        self.year_end_expired()
        self.s.results["data"][0][5] = "0.25"
        self.unchanged()
        self.s.results["data"].pop(0)
        self.unchanged()
        self.year_end_expired()
        self.s.results["data"].append(["115年12月29日","0050","元大台灣50","90","89","1","息"])
        self.unchanged()
        self.year_end_expired()
        before = deepcopy(self.e)
        result = ev.sync_events(self.s, self.e, self.target, ["0050", "00907", "00940"])
        self.assertFalse(result["updated"])
        self.assertEqual(self.e, before)

    def test_expired_bad_dates_or_empty_or_truncated(self):
        self.expired()
        original = self.s.results
        for change in (dict(strDate="20261222"), dict(endDate="20261224"), dict(data=[]),
                       dict(total=2), dict(title="其他報表"), dict(stat="查無資料")):
            self.s.results = dict(original, **change)
            self.unchanged()
        self.s.results = original
        self.s.results["data"][0][0] = "115年12月22日"
        self.unchanged()

    def test_expired_message_must_agree_with_existing_notice_and_ex_sign(self):
        self.expired()
        self.s.results["data"][0][1] = "0050"
        self.unchanged()
        self.expired()
        self.s.div = [Fake().div[1]]
        self.s.results["data"][0][5] = "0.25"
        self.unchanged()
        self.s.results["data"][0][6] = "權"
        self.unchanged()

    def test_trading_day_notes_are_not_closures(self):
        days, _ = ev._closures(self.s, 2027)
        self.assertEqual(days, {"2027-01-01", "2027-02-02", "2027-03-01"})

    def test_holiday_table_mismatch(self):
        self.year_end()
        original = self.s.holidays["2026"]
        for changes in (dict(stat="error"), dict(total=2), dict(queryYear=2025),
                        dict(fields=["日期", "說明", "名稱"])):
            self.s.holidays["2026"] = dict(original, **changes)
            self.unchanged()
        self.s.holidays["2026"] = self.s.holidays["2027"]
        self.unchanged()

    def test_holiday_does_not_cover_another_missing_session(self):
        self.year_end()
        self.s.cal["data"].pop(1)
        self.unchanged()

    def test_split_cannot_skip_next_trading_day(self):
        self.year_end()
        self.s.split["date"] = "20270104"
        self.unchanged()
        self.s.split["date"] = "20270103"
        self.assertTrue(self.call()["updated"])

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
