import hashlib
import json
import sys
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import holder_sync as h


TODAY = date(2027, 1, 1)
# 00905, 2026-12-24, TDCC 1-5, rounded amounts and ratios not used.
PEOPLE = [5673, 23849, 6558, 2462, 1645, 1406, 634, 468, 668, 198,
          37, 11, 2, 0, 6, 0, 43617]


def rows(day="20261224", code="00905", people=PEOPLE):
    return [[day, code + " ", str(i), str(n)] for i, n in enumerate(people, 1)]


def csv_bytes(data):
    return "\r\n".join(",".join(r) for r in [h.FIELDS, *data]).encode("utf-8-sig")


def mock_session(*responses):
    session = Mock()
    session.get.side_effect = [Mock(content=r) if isinstance(r, bytes) else r
                               for r in responses]
    return session


@patch.dict(h.SEED, {}, clear=True)
class HolderTests(unittest.TestCase):
    def test_observed_grade_17_prevents_double_count(self):
        data = csv_bytes(rows() + rows(code="2330"))
        self.assertEqual(h._parse(data, {"00905"}, TODAY),
                         ("2026-12-24", {"00905": 43617}))

    def test_incomplete_duplicate_invalid_conflicting_or_zero_skip_only_affected_fund(self):
        bad = rows(code="0050")
        for broken in (bad[:-1], bad + [bad[-1]], rows(code="0050", people=[0]*17),
                       rows(code="0050", people=PEOPLE[:-1] + [43618]),
                       rows(code="0050", people=PEOPLE[:-1] + [""])):
            with self.subTest(last=broken[-1]):
                result = h.collect({}, {"00905", "0050"}, mock_session(csv_bytes(rows()+broken)), TODAY)
                self.assertEqual(result["counts"], {"00905": {"2026-12-24": 43617}})
                self.assertIn("0050", " ".join(result["warnings"]))

    def test_bad_dates_bad_columns_empty_rejected(self):
        for data in (b"<html>error</html>", b"[]", csv_bytes(rows("20270108")),
                     csv_bytes(rows("20261226")), csv_bytes(rows()+rows("20261218", "2330"))):
            with self.assertRaises(ValueError):
                h._parse(data, {"00905"}, TODAY)

    def test_seed_then_json_fallback_holiday_week(self):
        seed = csv_bytes(rows("20261218", people=[43643]+[0]*15+[43643]))
        sha = hashlib.sha1(b"blob %d\0" % len(seed) + seed, usedforsecurity=False).hexdigest()
        api = json.dumps([dict(zip(h.FIELDS, row)) for row in rows()]).encode()
        session = mock_session(seed, requests.Timeout(), api)
        with patch.dict(h.SEED, {"2026-12-18": sha}):
            result = h.collect({}, {"00905"}, session, TODAY)
        self.assertEqual(result["dates"], ["2026-12-18", "2026-12-24"])
        self.assertEqual(result["counts"]["00905"], {"2026-12-18": 43643, "2026-12-24": 43617})
        self.assertEqual(result["sources"]["2026-12-24"], h.API)
        self.assertTrue(result["sources"]["2026-12-18"].startswith(h.ARCHIVE))
        self.assertFalse(result["warnings"])

    def test_offline_older_or_conflicting_live_data_preserves_existing(self):
        old = h.collect({}, {"00905"}, mock_session(csv_bytes(rows())), TODAY)
        for data in (requests.ConnectionError(), csv_bytes(rows("20261218")),
                     csv_bytes(rows(people=[1] + [0]*15 + [1]))):
            result = h.collect(old, {"00905"}, mock_session(data, data), TODAY)
            self.assertEqual(result["counts"]["00905"], {"2026-12-24": 43617})
            self.assertEqual(result["sources"], old["sources"])
            self.assertGreater(len(result["warnings"]), 1)

    def test_weeks_apart_and_stale(self):
        old = h.collect({}, {"00905"}, mock_session(csv_bytes(rows("20261211"))), TODAY)
        result = h.collect(old, {"00905"}, mock_session(csv_bytes(rows())), date(2027, 1, 5))
        self.assertIn("非相鄰週", " ".join(result["warnings"]))
        self.assertIn("超過八日", " ".join(result["warnings"]))

    def test_corrupt_archive_cannot_populate_data(self):
        with patch.dict(h.SEED, {"2026-12-24": "bad"}):
            result = h.collect({}, {"00905"}, mock_session(csv_bytes(rows()), b"", b""), TODAY)
        self.assertFalse(result["counts"])
        self.assertFalse(result["dates"])
        self.assertIn("未能核對", " ".join(result["warnings"]))

    def test_previous_corruption_must_be_reconciled(self):
        with self.assertRaises(ValueError):
            h.collect({"counts": {"0050": {"2026-12-24": 0}}}, {"0050"}, Mock(), TODAY)


if __name__ == "__main__":
    unittest.main()
