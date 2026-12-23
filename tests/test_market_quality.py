import unittest,json,sys,tempfile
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
    def test_timeouts_retry_minutes_apart(self):
        body={'date':'20261223','stat':'OK','tables':[dict(fields=['代號','名稱','收盤','漲跌'],data=[['8299','群聯','500','-10']])]}
        waits=[]
        client=Client(*[TimeoutError()]*6,body)
        prices,_,log=otc.fetch_patiently(client,DAY,minimum=1,sleep=waits.append)
        self.assertEqual(prices['8299'][0],500)
        self.assertEqual([w for w in waits if w>=60],[otc.RETRY_WAIT]*2)
        self.assertEqual(len(log),2)
        waits.clear()
        client=Client(*[TimeoutError()]*20)
        with self.assertRaises(ValueError):otc.fetch_patiently(client,DAY,minimum=1,sleep=waits.append)
        self.assertEqual([w for w in waits if w>=60],[otc.RETRY_WAIT]*otc.RETRIES)
        self.assertEqual(len(client.items),20-3*(otc.RETRIES+1))
    def archive(self,folder,day,tpex,**prices):
        s=doc()
        s['rankingDate']=day
        s['quotes'].update(date=day,twseDate=day,tpexDate=tpex and day,datesMatch=bool(tpex))
        s['quotes']['prices']={'2330':90,**{k[1:]:v for k,v in prices.items()}}
        s['quotes']['markets']={c:'TWSE' if c=='2330' else 'TPEx' for c in s['quotes']['prices']}
        s['quotes']['returns']=dict.fromkeys(s['quotes']['prices'],0)
        (folder/(day+'.json')).write_text(json.dumps(s),encoding='utf-8')
    def test_outage_lists_last_close_with_its_own_date(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            self.archive(folder,'2026-12-18',True,_8299=470,_6187=700)
            self.archive(folder,'2026-12-21',True,_8299=480)
            self.archive(folder,'2026-12-22',False)
            self.archive(folder,DAY,True,_8299=999)
            s=incomplete()
            s['funds']['00961']['stocks'].append(['6187','萬潤',5,5])
            quality.carry(s,folder)
            self.assertEqual(s['quotes']['carried'],{'6187':[700,'2026-12-18'],'8299':[480,'2026-12-21']})
            self.assertEqual(s['quotes']['prices'],{'2330':100})
            self.assertEqual(s['quotes']['tpexDate'],'')
            report=quality.health(s,evidence())
            self.assertEqual(report['status'],'partial')
            self.assertEqual(report['missing'],['6187','8299'])
            self.assertEqual(report['warnings'],[quality.TPEX_GAP+'，2 檔另列 2026-12-18 至 2026-12-21 收盤價供參考'])
            full=doc()
            full['quotes']['carried']={'8299':[480,'2026-12-21']}
            quality.carry(full,folder)
            self.assertNotIn('carried',full['quotes'])
    def test_outage_still_rejects_bad_evidence(self):
        good=incomplete()
        good['quotes']['carried']={'8299':[480,'2026-12-22']}
        self.assertEqual(quality.health(good,evidence())['status'],'partial')
        for change in [dict(carried={'8299':[480,DAY]}),dict(carried={'8299':[0,'2026-12-22']}),dict(carried={'9999':[480,'2026-12-22']}),
                       dict(twseDate='2026-12-22'),dict(tpexDate='2026-12-22'),dict(datesMatch=True),dict(carried={})]:
            with self.assertRaises(ValueError,msg=str(change)):
                quality.health(dict(good,quotes=dict(good['quotes'],**change)),evidence())
    def test_later_repair_replaces_last_close(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            (folder/'history').mkdir()
            s=incomplete()
            s['quotes']['carried']={'8299':[480,'2026-12-22']}
            s['quality']=quality.health(s,evidence())
            s['quality']['warnings'].append(quality.TPEX_FAILED+'，每隔 3 分鐘重試 3 次仍失敗')
            row=dict(date=DAY,twseDate=DAY,tpexDate='')
            for name,value in {'history/'+DAY:s,'history/index':dict(latest=DAY,dates=[row]),'snapshot':s}.items():
                (folder/(name+'.json')).write_text(json.dumps(value),encoding='utf-8')
            with patch.object(otc,'fetch',return_value=({'8299':(500.,-1.9608,None)},'test',[])):
                self.assertEqual(quality.repair(None,folder),[DAY])
            for name in ['history/'+DAY,'snapshot']:
                fixed=json.loads((folder/(name+'.json')).read_text('utf8'))
                self.assertNotIn('carried',fixed['quotes'])
                self.assertEqual(fixed['quotes']['prices']['8299'],500)
                self.assertEqual(fixed['quality'],dict(date=DAY,status='complete',warnings=[],missing=[],staleHoldings=[]))
    def test_repair_restates_remaining_gaps(self):
        many=[[str(c),'股',1,1] for c in range(1101,1141)]
        for quotes,note,missing in [({'6187':(700.,1.,None)},quality.UNPRICED+'8299',['8299']),
                                    ({'6187':(700.,1.,None),'8299':(500.,None,'漲跌待查')},quality.UNVERIFIED+'8299',[])]:
            with tempfile.TemporaryDirectory() as tmp:
                folder=Path(tmp)
                (folder/'history').mkdir()
                s=incomplete()
                s['funds']['00961']['stocks']+=[['6187','萬潤',5,5]]+many
                for code,*_ in many:
                    s['quotes']['prices'][code]=10
                    s['quotes']['markets'][code]='TWSE'
                    s['quotes']['returns'][code]=0
                s['quotes']['carried']={'8299':[480,'2026-12-22']}
                s['quality']=quality.health(s,evidence())
                self.assertIn(quality.UNPRICED+'6187',s['quality']['warnings'])
                for name,value in {'history/'+DAY:s,'history/index':dict(latest=DAY,dates=[dict(date=DAY,twseDate=DAY,tpexDate='')]),'snapshot':s}.items():
                    (folder/(name+'.json')).write_text(json.dumps(value),encoding='utf-8')
                with patch.object(otc,'fetch',return_value=(quotes,'test',[])):
                    self.assertEqual(quality.repair(None,folder),[DAY])
                fixed=json.loads((folder/'snapshot.json').read_text('utf8'))
                self.assertEqual(fixed['quality']['warnings'],[note])
                self.assertEqual(fixed['quality']['missing'],missing)
                self.assertEqual(fixed['quality'],quality.health(fixed,evidence()))
