import unittest,json,sys
from pathlib import Path
from copy import deepcopy
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import otc, quality, update_data
DAY='2026-12-23'
def doc():
    return {'rankingDate':DAY, 'generatedAt':DAY+'T16:00:00+08:00',
            'funds':{'00961':{'date':DAY,'rankingDate':DAY,'complete':True,'stocks':[['2330','台積電',90,100],['8299','群聯',10,20]]}},
            'stats':{'quotedStocks':2},'quotes':{'date':DAY,'twseDate':DAY,'tpexDate':DAY,'datesMatch':True,
                'markets':{'8299':'TPEx','2330':'TWSE'},'prices':{'8299':500,'2330':100},
                'returns':{'8299':0,'2330':1},'excludedReasons':{}}}
def evidence():
    return {'facts':[dict(code=c,date=DAY) for c in quality.PCF],'through':DAY,'quote':{}}
def incomplete():
    s=doc()
    for k in ['prices','markets','returns']:del s['quotes'][k]['8299']
    s['quotes'].update(tpexDate='',datesMatch=False)
    return s
class Reply:
    encoding=None
    status_code=200
    def __init__(self,val):self.val=val
    def json(self):return self.val
class Client:
    def __init__(self,*items):self.items=list(items)
    def get(self,url,**kwargs):
        a=self.items.pop(0)
        if isinstance(a,Exception):raise a
        return Reply(a)
class Tests(unittest.TestCase):
    def test_dates(self):
        for s in ['1151223','115/12/23','20261223','2026-12-23']:self.assertEqual(otc.iso(s),DAY)
    def test_old_mixed_or_empty(self):
        row=dict(SecuritiesCompanyCode='8299',Date='1151223',Close='500',Change='0')
        for p in [[],[dict(row,Date='1151222')],[row,dict(row,Date='1151221')],[row,dict(row,Close=505)]]:
            with self.assertRaises(ValueError):otc.parse(p,DAY,1)
        self.assertEqual(otc.parse([row],DAY,1)['8299'],(500.0,0,None))
    def test_timeout_then_archive(self):
        body={'date':'20261223','stat':'OK','tables':[dict(fields=['代號','名稱','收盤','漲跌'],data=[['8299','群聯','500','-10']])]}
        for first in [TimeoutError(),dict(body,date='20261222'),{},dict(body,date='')]:
            prices,url,errors=otc.fetch(Client(first,body),DAY,minimum=1,sleep=lambda n:None)
            self.assertEqual(prices['8299'],(500.,round(-10/510*100,4),None))
            self.assertEqual(url,otc.endpoint(DAY))
            self.assertTrue(errors)
    def test_ex_dividend_and_no_trade(self):
        self.assertEqual(otc.row_value('5','除息'),(5,None,'除權息'))
        self.assertIsNone(otc.row_value('---','---'))
        self.assertIsNone(otc.row_value('NaN','0'))
        self.assertIsNone(otc.row_value(500,'---')[1])
    def test_missing_market_rejected(self):
        with self.assertRaises(ValueError):quality.health(incomplete(),evidence())
        with self.assertRaises(ValueError):quality.health(dict(doc(),quotes=dict(doc()['quotes'],twseDate='2026-12-22')),evidence())
        with self.assertRaises(ValueError):quality.health(dict(doc(),quotes=dict(doc()['quotes'],markets={'8299':'TWSE','2330':'TWSE'})),evidence())
    def test_same_day_recovery(self):
        a=incomplete()
        self.assertTrue(quality.guard(a,doc(),DAY))
        self.assertEqual(a['quotes']['returns']['8299'],0)
        self.assertEqual(a['stats']['quotedStocks'],2)
        old=doc()
        old['rankingDate']='2026-12-22'
        a=incomplete()
        quality.guard(a,old,DAY)
        self.assertNotIn('8299',a['quotes']['prices'])
    def test_cannot_erase_previous_fund(self):
        prev=doc()
        prev['funds']['00713']=deepcopy(prev['funds']['00961'])
        with self.assertRaises(ValueError):quality.guard(doc(),prev,DAY)
    def test_no_overwrite(self):
        a=doc()
        self.assertEqual(otc.append_quotes(a,{'8299':[500,9,None]},'test',DAY),0)
        self.assertEqual(a['quotes']['returns']['8299'],0)
        with self.assertRaises(ValueError):otc.append_quotes(a,{'8299':[501,9,None]},'test',DAY)
        with self.assertRaises(ValueError):otc.append_quotes(a,{},'test','2026-12-22')
    def test_partial_not_green(self):
        self.assertEqual(quality.health(doc(),evidence())['status'],'complete')
        s=doc();s['funds']['00961']['date']='2026-12-22'
        self.assertEqual(quality.health(s,evidence())['status'],'partial')
        e=evidence();e['facts']=[]
        self.assertEqual(quality.health(doc(),e)['status'],'partial')
        e=evidence();e['through']='2026-12-22'
        self.assertEqual(quality.health(doc(),e)['status'],'partial')
    def test_same_day_catalog_only(self):
        rows=[dict(code=str(i),rankingDate=DAY,aumYi=20-i) for i in range(10)]
        old=dict(rankingDate=DAY,funds={x['code']:dict(x,stocks=[['OLD']]) for x in rows})
        fresh=rows[1:]
        self.assertEqual(quality.retain_catalog(fresh,old,'2026-12-24'),[])
        with self.assertRaises(ValueError):
            quality.retain_catalog(fresh[1:],old,DAY)
        self.assertEqual(quality.retain_catalog(fresh,old,DAY),['0'])
        self.assertEqual(fresh[0]['aumRank'],1)
        self.assertNotIn('stocks',fresh[0])
    def test_no_yesterday_fallback(self):
        with patch.object(update_data,'fetch_twse_mi_index',return_value=('2026-12-22',{},dict.fromkeys(range(501),1),{},None)),patch.object(update_data,'fetch_twse_openapi_quotes',return_value=('',{},{},{})):
            with self.assertRaises(ValueError):update_data.fetch_quotes(None,DAY,{'2330'})
