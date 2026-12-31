import json,sys,requests,subprocess,traceback
from pathlib import Path
import event_sync,update_data
def dump(tag,doc):
    s=json.dumps(doc,separators=(',',':'),ensure_ascii=True)
    for i in range(0,len(s),2400): print('OUT '+tag+' '+s[i:i+2400])

for d in ['20261223','20261228','20261229','20261230','20261231','combined']:
    try:
        url='https://www.twse.com.tw/rwd/zh/exRight/TWT49U?response=json&startDate='+('20261223' if d=='combined' else d)+'&endDate='+('20261231' if d=='combined' else d)
        r=requests.get(url,timeout=15)
        r.encoding='utf-8'
        print("RIGHT",d,r.text[:590],r.text[-100:])
    except Exception as err:print('RIGHT',d,str(err)[:50])
for script,file in [('peer_prices','peer-prices')]:
    subprocess.run([sys.executable,'-B','scripts/'+script+'.py'])
    p=Path('data/'+file+'.json')
    if p.exists():dump(file,json.loads(p.read_text('utf-8')))
