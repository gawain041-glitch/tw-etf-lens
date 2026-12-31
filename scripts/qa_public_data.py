import json,sys,requests,subprocess,traceback
from pathlib import Path
import event_sync,update_data
def dump(tag,doc):
    s=json.dumps(doc,separators=(',',':'),ensure_ascii=True)
    for i in range(0,len(s),2400): print('OUT '+tag+' '+s[i:i+2400])
s=json.loads(Path('data/snapshot.json').read_text('utf-8'))
e=json.loads(Path('data/research.json').read_text('utf-8'))
scope={k for k,f in s['funds'].items() if f.get('market')=='上市'}
result=event_sync.sync_events(update_data.make_session(),e,s['rankingDate'],scope)
print('EVENT-STATUS',result)
if result['updated']: 
    dump('events',dict(dates=e['dates'],through=e['through'],eventChecks=e.get('eventChecks',[]),eventScope=e.get('eventScope',{}),events=[r for r in e['events'] if r['date']>'2026-12-24']))

from datetime import date
try:
    rows=event_sync._get(update_data.make_session(),event_sync.DIV)
    print('SPAN',sorted(set(r['Date'] for r in rows if r['Code'].startswith("00"))))
except Exception as error:
    print('STATUS',str(error)[:120])
for partial in ['rwd/zh/exRight/TWT49U?response=json&strDate=', 'exchangeReport/TWT49U?response=json&strDate=','exchangeReport/TWT49U?response=json&startDate=']:
    u='https://www.twse.com.tw/'+partial+'20261223&endDate=20261231'
    try:
        r=requests.get(u,timeout=12);r.encoding='utf-8'
        print('OTHER',partial,r.text[:310],r.text[-120:])
    except Exception as ex:print('OTHER',partial,str(ex)[:50])
