"""Calendar windows for issuer balances do not share the price archive's cutoff."""
from datetime import date, timedelta
import json
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import issuer_calendar as cal
from event_sync import HOLIDAYS


CLOSURES = ["2026-09-25", "2026-09-28", "2026-10-09", "2026-10-26", "2026-12-25", "2027-01-01"]
SPECIAL = "2026-10-23"
END = "2026-12-31"


class Reports:
    def __init__(self):
        self.payloads = {}
        self.requested = []
        self.dates = []
        for year in (2026, 2027):
            rows = [[d, "假期", "依規定放假1日。"] for d in CLOSURES if d.startswith(str(year))]
            self.payloads[HOLIDAYS + str(year) + "0101"] = dict(
                stat="ok", date=str(year) + "0101", title=f"{year-1911} 年市場開休市日期",
                queryYear=year, fields=["日期", "名稱", "說明"], data=rows, total=len(rows))
        day = date(2026, 9, 1)
        while day <= date(2027, 1, 8):
            if day.weekday() < 5 and day.isoformat() not in CLOSURES + [SPECIAL]:
                query = day.strftime("%Y%m01")
                entry = self.payloads.setdefault(
                    cal.CAL + "&date=" + query,
                    dict(stat="OK", date=query, fields=["日期", "成交股數"], data=[]))
                self.dates.append(day.isoformat())
                entry["data"].append([str(day.year-1911) + day.strftime("/%m/%d"), "1,234,567"])
            day += timedelta(days=1)
        self.research = dict(dates=[d for d in self.dates if "2026-12-09" <= d <= END],
                             through=END, **{"from": "2026-12-09"})

    def get(self, url, timeout):
        self.requested.append(url)
        return SimpleNamespace(url=url, raise_for_status=lambda: None, json=lambda: self.payloads[url])


class TestIssuerCalendar(TestCase):
    def setUp(self):
        self.s = Reports()
        fake = SimpleNamespace(read_text=lambda encoding: json.dumps(self.s.research))
        replaced = patch.object(cal, "RESEARCH", fake)
        replaced.start()
        self.addCleanup(replaced.stop)

    def test_calendar_windows_with_extra_preceding_close(self):
        for n, base, first, intervals in [(7, "2026-12-24", "2026-12-28", 4),
                                           (30, "2026-12-01", "2026-12-02", 21),
                                           (90, "2026-10-02", "2026-10-05", 60)]:
            with self.subTest(count=n):
                self.s.requested.clear()
                result = cal.calendar(self.s, END, n)
                dates = result["dates"]
                self.assertEqual(dates[:2], [base, first])
                self.assertEqual(dates[-1], END)
                self.assertEqual(len(dates), intervals+1)
                self.assertEqual(dates, sorted(set(dates)))
                self.assertNotIn(SPECIAL, dates)
                self.assertEqual(len(self.s.requested), len(set(self.s.requested)))
                self.assertTrue(set(self.s.requested).issubset(result["sources"]))
        self.assertIn(cal.CAL + "&date=20260901", result["sources"])
        self.assertTrue(set(cal.SPECIAL[SPECIAL]).issubset(result["sources"]))

    def test_rollover_reads_next_official_calendar_without_looking_ahead(self):
        r = cal.calendar(self.s, "2027-01-04", 7)
        self.assertEqual(r["dates"], ["2026-12-28", "2026-12-29", "2026-12-30", END, "2027-01-04"])
        self.assertIn(HOLIDAYS + "20270101", r["sources"])

    def test_missing_weekday_is_not_a_holiday(self):
        self.s.payloads[cal.CAL + "&date=20261001"]["data"].pop(4)
        with self.assertRaisesRegex(ValueError, "開休市日曆"):
            cal.calendar(self.s, END)

    def test_turnover_on_an_emergency_closure_requires_manual_review(self):
        rows = self.s.payloads[cal.CAL + "&date=20261001"]["data"]
        rows.append(["115/10/23", "100"])
        rows.sort()
        with self.assertRaisesRegex(ValueError, "2026-10-23"):
            cal.calendar(self.s, END)

    def test_declared_coverage_does_not_tolerate_missing_archived_day(self):
        self.s.research["dates"].pop(-2)
        with self.assertRaisesRegex(ValueError, "站內"):
            cal.calendar(self.s, END)

    def test_request_and_source_must_be_consistent(self):
        for d, n in [("2026-12-25", 7), (END, 0), (END, 91), (END, True), ("20261231", 7)]:
            with self.subTest(end=d, count=n), self.assertRaises(ValueError):
                cal.calendar(self.s, d, n)
        self.s.payloads[cal.CAL + "&date=20261201"]["date"] = "20261101"
        with self.assertRaisesRegex(ValueError, "月份"):
            cal.calendar(self.s, END)

    def test_zero_turnover_rejected(self):
        self.s.payloads[cal.CAL + "&date=20261201"]["data"][-1][1] = "0"
        with self.assertRaisesRegex(ValueError, "成交量"):
            cal.calendar(self.s, END)
