import json
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import Mock
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
import ftft
import issuer_sync

DAY="2026-12-31"
OLD="2026-12-30"
SAMPLE={"FundID":"162","StockCode":"00961","FundName":"富蘭克林華美臺灣ESG永續高息ETF基金",
        "AssetDate":"2026-12-30T16:00:00Z","FundNetAssetValue":9096958718,
        "TotalUnitsOutstanding":732011000,"NetAssetValuePerUnit":12.43,"NetAssetValuePrecision":2}


class TestFT(unittest.TestCase):
    def test_dated_assets(self):
        row=ftft.parse("00961",SAMPLE,DAY)
        self.assertEqual((row['date'],row['aum'],row['units'],row['nav'],row['change']),
                         (DAY,9096958718,732011000,12.43,None))
        self.assertEqual(row['source'],"https://www.ftft.com.tw/official/api/etf/shares/162?date=20261231")
        other=dict(SAMPLE,FundID="131",StockCode="00905",FundName="富蘭克林華美臺灣Smart ETF基金",
                   FundNetAssetValue=7630442931,TotalUnitsOutstanding=365327000,NetAssetValuePerUnit=20.89)
        self.assertEqual(ftft.parse("00905",other,DAY)['nav'],20.89)

    def test_reject_wrong_fund_dates_values(self):
        for key,v in (('FundID','131'),('StockCode','00905'),('FundName','未知'),
                      ('AssetDate','2026-12-30T15:59:59Z'),('AssetDate','2026-12-31T00:00:00'),
                      ('FundNetAssetValue',0),('TotalUnitsOutstanding',True),
                      ('NetAssetValuePerUnit',12.46),('NetAssetValuePrecision',3)):
            with self.subTest(key=key), self.assertRaises(ValueError):
                ftft.parse('00961',dict(SAMPLE,**{key:v}),DAY)
        with self.assertRaises(ValueError):
            ftft.parse('00961',SAMPLE,OLD)

    def test_redirect_never_accepted(self):
        fake=Mock()
        fake.get.return_value=Mock(status_code=200,url="https://example.org")
        with self.assertRaises(ValueError):
            ftft.fetch(fake,'00961',DAY)

    def test_backfill_replay_and_provenance(self):
        dates=[OLD,DAY]
        e={'dates':dates,'facts':[]}
        funds={'00961':{'issuer':'富蘭克林華美投信'}}
        class Session:
            def get(self,url,**kw):
                r=Mock(status_code=200,url=url)
                r.json.return_value=SAMPLE if url.endswith('1231') else dict(
                    SAMPLE,AssetDate="2026-12-29T16:00:00Z",FundNetAssetValue=9136028705,
                    TotalUnitsOutstanding=733511000,NetAssetValuePerUnit=12.46)
                return r
        result=issuer_sync.sync_issuers(Session(),e,DAY,{'00961':12.4},funds=funds)
        self.assertEqual(result['repaired'],['00961'])
        self.assertEqual(result['updated'],['00961'])
        self.assertEqual([r['date'] for r in e['facts']],dates)
        self.assertEqual(e["facts"][1]['units']-e["facts"][0]['units'],-1500000)
        before=deepcopy(e)
        issuer_sync.sync_issuers(Session(),e,DAY,{'00961':12.4},funds=funds)
        self.assertEqual(e,before)
        with self.assertRaises(ValueError):
            issuer_sync.merge_fact(e,dict(e["facts"][0],aum=9136028704))
        self.assertEqual(e,before)

    def test_archive_membership_and_duplicate_guard(self):
        e=json.loads((Path(__file__).resolve().parents[1]/"data/research.json").read_text("utf8"))
        self.assertEqual(e['issuerFeeds'],issuer_sync.feed_names())
        self.assertEqual(set(e['issuerFeeds']),set(issuer_sync.PCF))
        self.assertEqual(len(e['facts']),len({(f['code'],f['date']) for f in e['facts']}))
        if e['through']==DAY:
            for c in ftft.CODES:
                rows=[r for r in e["facts"] if r["code"]==c]
                self.assertTrue(set(e['dates']) <= {r['date'] for r in rows})
                for r in rows:
                    self.assertEqual(r["source"],ftft.source(c,r["date"]))
                    self.assertIsNone(r['change'])

if __name__ == '__main__':
    unittest.main()
