"""Validate stock exchange data layouts and the current issuer feed without publishing anything."""
import sys, time, json
import requests
from bs4 import BeautifulSoup
sys.path.insert(0, 'scripts')
import issuer_sync, event_sync
s=requests.Session()
s.headers["User-Agent"]="Mozilla/5.0 (compatible; ETF-Holdings-Data-Check/1.0)"
for tag,url in [('schedule','https://www.twse.com.tw/zh/announcement/split/twtc9u.html'),
                ('report','https://www.twse.com.tw/rwd/zh/announcement/split/TWTC9U?response=json'),
                ('dividends','https://www.twse.com.tw/zh/ETFortune/split'),
                ('calendar',event_sync.CAL+'&date=20261201'),
                ('announcements',event_sync.DIV)]:
    time.sleep(1)
    try:
        res=s.get(url,timeout=(8,24))
        res.raise_for_status()
        res.encoding='utf8'
        if res.text.lstrip().startswith('<'):
            soup=BeautifulSoup(res.text,"html.parser")
            print(tag,res.status_code,'tables',len(soup.select("table")),[(t.get_text(" ",strip=True)[:180]) for t in soup.select("table")][:2])
            print('reports',[(x.name,x.get("data-api"),x.get("data-url"),x.get("data-report")) for x in soup.select("[data-api],[data-url],[data-report]")][:5])
        else:
            payload=res.json()
            if isinstance(payload,list):
                print(tag,len(payload),[x for x in payload if x.get('Code')=='00907'][:1])
            else:
                print(tag,list(payload),str(payload)[:430])
    except Exception as err:
        print(tag,str(err)[:120])
for date in ['2026-12-16','2026-12-21','2026-12-14']:
    try:
        resp=s.get("https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes",params={"date":date.replace('-','/'),"response":"json"},timeout=(7,23))
        obj=resp.json()
        print('OTC EXCEPTIONS',obj.get('date'),[row[:5] for row in obj['tables'][0]['data'] if row[0] in ('6957','2718')])
    except Exception as err:
        print('OTC exception',str(err)[:100])
    time.sleep(1)
print('Research test',event_sync.sync_events(s,{'dates':['2026-12-22'],'through':'2026-12-22','events':[]},'2026-12-23'))
print('PCF preflight')
data={'quote':{},'facts':[]}
print('PCF status',issuer_sync.sync_issuers(s,data,'2026-12-23',{}))
print("PCF-OBSERVED",json.dumps(data['facts'],ensure_ascii=False))
