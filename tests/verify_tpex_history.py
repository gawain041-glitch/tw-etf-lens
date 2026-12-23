"""Smoke test against published TWSE and issuer data. Never writes output."""
import json,sys,requests,time
from pathlib import Path
sys.path.insert(0,"scripts")
import event_sync,issuer_sync
s=requests.Session()
s.headers["User-Agent"]="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
snapshot=json.loads(Path('data/history/2026-12-23.json').read_text('utf8'))
watched=[code for code,f in snapshot['funds'].items() if f['market']=='上市']
data={'dates':['2026-12-22'],'through':'2026-12-22','events':[],'facts':[],'quote':{}}
from requests.adapters import HTTPAdapter
from urllib3.util import Retry
s.mount("https://",HTTPAdapter(max_retries=Retry(total=3,backoff_factor=1)))
events=event_sync.sync_events(s,data,'2026-12-23',watched)
print("EVENT-TEST",events,data.get('eventChecks'))
r=s.get("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json&date=20261223",timeout=35).json()
assert r['date']=='20261223'
t=next(t for t in r['tables'] if '收盤價' in t.get('fields',[]) and '證券代號' in t['fields'])
px={row[t['fields'].index('證券代號')]:row[t['fields'].index('收盤價')].replace(',','') for row in t['data']}
print('PCF status',issuer_sync.sync_issuers(s,data,'2026-12-23',px))
print("PCF-OBSERVED",json.dumps(data['facts'],ensure_ascii=False))
if len(data['facts'])<4:
    from bs4 import BeautifulSoup
    url=issuer_sync.PCF['00713']
    r=s.get(url,timeout=20)
    soup=BeautifulSoup(r.content.decode("utf-8-sig"),"html.parser")
    for t in soup.select("script,style,noscript"):t.decompose()
    print("PCF-fields",r.url.split('?')[0],soup.get_text(" ",strip=True)[:915])
assert events['updated'] and any(x['code']=='00907' and x['amount']==0.268 for x in data['events'])

assert len(data['facts'])==4 and len(data['quote'])==4
