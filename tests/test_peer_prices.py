import sys
import unittest
from pathlib import Path
from unittest.mock import Mock

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
import peer_prices as peer

DAY = "2026-12-31"
OLD = "2026-12-30"
NAMES = {"0050":"元大臺灣50", "00961":"FT臺灣永續高息 ETF基金"}


def report(day=DAY):
    return {"stat":"OK","date":day.replace("-", ""), "tables":[
        {"fields":["指數","收盤指數"],"data":[["發行量加權股價指數","37,000.10"]]},
        {"fields":["成交股數","證券名稱","收盤價","漲跌(+/-)","證券代號"],
         "total":2,"data":[
             ["12,000","元大台灣50","88.95","<span>+</span>","0050"],
             ["9,000","FT臺灣永續高息","12.25","<p>X</p>","00961"]]}]}


def response(data):
    r=Mock(status_code=200)
    r.json.return_value=data
    return r


class TestPeerPrices(unittest.TestCase):
    def test_high_volume_and_verified_alias(self):
        doc=report()
        doc["tables"][1]["data"][0][:2]=["142,000,000","富邦臺灣中小"]
        doc["tables"][1]["data"][0][-1]="00733"
        p,_,_,_=peer.parse_report(doc,DAY,{"00733":peer.ALIASES["00733"][0]},2)
        self.assertEqual(p,{"00733":88.95})

    def test_fields_by_name_and_sign(self):
        p,flags,index,w=peer.parse_report(report(),DAY,NAMES,2)
        self.assertEqual(p,{"0050":88.95,"00961":12.25})
        self.assertEqual(flags,{"00961":"X"})
        self.assertEqual(index,37000.1)
        self.assertEqual(w,[])

    def test_wrong_day_ambiguous_and_short_reports_fail(self):
        with self.assertRaises(ValueError):
            peer.parse_report(report(OLD),DAY,NAMES,2)
        for case in range(5):
            doc=report()
            t=doc["tables"][1]
            if case==0:t["total"]=7
            if case==1:t["data"][0].pop()
            if case==2:t["fields"][1]="其他"
            if case==3:t["data"][0][-1]="00961"
            if case==4:doc["tables"].append(t)
            with self.assertRaises(ValueError):
                peer.parse_report(doc,DAY,NAMES,2)

    def test_no_trade_and_mismatch_never_impute(self):
        for i,v in [(0,"0"),(2,"--"),(2,"0"),(2,"NaN"),(1,"錯誤名稱"),(4,"00962")]:
            doc=report()
            doc["tables"][1]["data"][1][i]=v
            p,flags,_,warnings=peer.parse_report(doc,DAY,NAMES,2)
            self.assertNotIn("00961",p)
            self.assertTrue(warnings)

    def test_cache_and_missing_days(self):
        s=Mock()
        s.get.side_effect=[response(report()),response(report(OLD))]
        sleep=Mock()
        first=peer.build(s,[DAY,OLD,DAY],NAMES,{}, {},sleep,2)
        sleep.assert_called_once()
        self.assertEqual(first["dates"],[OLD,DAY])
        self.assertEqual(s.get.call_count,2)
        self.assertEqual(first["sources"][DAY],peer.source(DAY))
        second=peer.build(s,[DAY,OLD],NAMES,{},first,sleep,2)
        self.assertEqual(first,second)
        self.assertEqual(s.get.call_count,2)

    def test_conflicting_research_price_excluded(self):
        s=Mock()
        s.get.return_value=response(report())
        d=peer.build(s,[DAY],NAMES,{"quote":{"00961":{DAY:12.30}}},{},Mock(),2)
        self.assertEqual(d["prices"]["00961"],{})
        self.assertNotIn("00961",d["flags"])
        self.assertTrue(d["warnings"])

    def test_server_limits_preserve_cache(self):
        s=Mock()
        r=Mock(status_code=429)
        r.raise_for_status.side_effect=requests.HTTPError()
        s.get.return_value=r
        cached={"prices":{"0050":{DAY:88.95}},"sources":{DAY:peer.source(DAY)}}
        d=peer.build(s,[DAY,OLD],NAMES,{},cached,Mock(),2)
        self.assertEqual(s.get.call_count,1)
        self.assertEqual(d["prices"]["0050"],{DAY:88.95})
        self.assertNotIn(OLD,d["sources"])
        self.assertTrue(d["warnings"])
