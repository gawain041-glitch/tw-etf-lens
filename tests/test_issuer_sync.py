import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from issuer_sync import sync_issuers, PCF, TWSE, parse_pcf

DAY="2026-12-23"
Y="""<h2>0050基金簡稱：元大台灣卓越50基金</h2>
實物申購買回清單公告 基金淨資產價值 NTD 2,440,648,308,805
本基金2025/06/11進行分割作業 公告日期：2026/12/21
已發行受益權單位總數 27,060,500,000 與前日已發行單位差異數 1,500,000
<h5>2026/12/18</h5><h4>每受益權單位淨資產價值(元)</h4> NTD 90.19
每實物申購單位之受益權單位數 500,000 """
C="""<title>00919群益台灣精選高息 - 申購買回清單</title>
最新預估淨值 92.99 2026/12/23
申購買回清單公告 基金淨資產價值(元) TWD 562,245,700,832
每受益權單位淨資產價值(元)-台幣交易 TWD 25.92
已發行受益權單位總數-台幣交易 21,689,635,000
與前日已發行單位差異數-台幣交易 500,000 每現金申購單位之受益權單位數 500,000
2026-12-23每基數申購總價金差額(元) TWD -1,392,878
2026-12-23每基數實際申購總價金(元) TWD 12,979,122"""
class Fake:
    def get(self,url,**kwargs):
        if url==PCF["00919"]:
            return SimpleNamespace(url=url,content=C.encode(),raise_for_status=lambda:None)
        if url==PCF["00713"]:
            raise TimeoutError()
        return SimpleNamespace(url="https://www.yuantaetfs.com/maintenance",text=Y,raise_for_status=lambda:None)

class TestIssuers(unittest.TestCase):
    def test_yuanta_cash_section(self):
        t="""00713 基金簡稱：元大台灣高股息低波動ETF基金
        現金申購買回清單公告 基金淨資產價值 NTD 98,112,441,618 公告日期：2026/12/24
        已發行受益權單位總數 1,706,512,000 與前日已發行單位差異數 1,000,000
        2026/12/23 每受益權單位淨資產價值(元) NTD 57.49 每現金申購單位之受益權單位數 500,000
        基金權重 已發行受益權單位總數 2"""
        row=parse_pcf("00713",t,DAY)
        self.assertEqual((row["units"],row["change"],row["nav"]),(1706512000,1000000,57.49))
        with self.assertRaises(ValueError):
            parse_pcf("00713",t.replace("現金申購買回清單公告","現金申購買回清單公告 已發行受益權單位總數 1"),DAY)

    def test_yuanta_date(self):
        row=parse_pcf("0050",Y,"2026-12-18")
        self.assertEqual((row["units"],row["change"],row["nav"]),(27060500000,1500000,90.19))
        with self.assertRaisesRegex(ValueError,"清單資料日"):
            parse_pcf("0050",Y,"2026-12-21")
        with self.assertRaises(ValueError):
            parse_pcf("0056",Y,"2026-12-18")
        cash=Y.replace("0050","00713").replace("實物","現金").replace("1,500,000","-500,000")
        self.assertEqual(parse_pcf("00713",cash,"2026-12-18")["change"],-500000)

    def test_capital_date_amount(self):
        row=parse_pcf("00919",C,DAY)
        self.assertEqual(row["nav"],25.92)
        self.assertEqual(row["aum"],562245700832)
        for sample in [C.replace("25.92","25.93"),C.replace(DAY,"2026-12-22",1),C.replace("500,000 每","— 每")]:
            with self.assertRaises(ValueError):
                parse_pcf("00919",sample,DAY)

    def test_partial_failure_provenance_and_replay(self):
        e={"facts":[{"code":"00919","units":21689135000,"date":"2026-12-22"}],"dates":["2026-12-22",DAY],"quote":{"00961":{}}}
        for _ in range(2):
            result=sync_issuers(Fake(),e,DAY,{"00961":22.19,"0050":0,"2330":2500,"0056":float("nan")})
            self.assertEqual(result["updated"],["00919"])
            self.assertEqual(result["priced"],["00961"])
            self.assertEqual(len(e["facts"]),2)
            self.assertEqual(e["quoteSources"]["00961"][DAY],TWSE)
            self.assertNotIn("2330",e["quote"])
            self.assertTrue(any("維護中" in w for w in result["warnings"]))
            self.assertTrue(any("TimeoutError" in w for w in result["warnings"]))

    def test_conflicts_do_not_replace(self):
        e={"facts":[{"code":"00919","nav":25.05,"date":DAY}],"quote":{"0050":{DAY:10}}}
        result=sync_issuers(Fake(),e,DAY,{"0050":12})
        self.assertFalse(result["updated"] or result["priced"])
        self.assertEqual(e["facts"][0]["nav"],25.05)
        self.assertEqual(e["quote"]["0050"][DAY],10)
        result=sync_issuers(Fake(),e,DAY,{"0056":10},"https://example.com/prices")
        self.assertFalse(result["priced"])
        self.assertNotIn("0056",e["quote"])

if __name__=="__main__":
    unittest.main()
