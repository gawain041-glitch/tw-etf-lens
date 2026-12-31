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
for script,file in [('holder_sync','holders'),('peer_prices','peer-prices')]:
    subprocess.run([sys.executable,'-B','scripts/'+script+'.py'])
    p=Path('data/'+file+'.json')
    if p.exists():dump(file,json.loads(p.read_text('utf-8')))
