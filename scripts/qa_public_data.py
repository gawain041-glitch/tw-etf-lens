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


events,audit=event_sync._result_dividends(update_data.make_session(), [d for d in e['dates'] if d>'2026-12-09'], '2026-12-09',{},scope)
known={(x['code'],x['date']):x['amount'] for x in e['events'] if x['code'] in scope and x['date']>'2026-12-09'}
got={(r['code'],r['date']):r['amount'] for r in events if r['code'] in scope}
print("HISTORICAL",len(got),len(known),[key for key in known if got.get(key)!=known[key]])
dump('missing',[r for r in events if r['code'] in scope and (r['code'],r['date']) not in known])
