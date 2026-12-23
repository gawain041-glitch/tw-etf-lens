"""Read-only verification of official dated reports using data from the deployed archive."""
import json,sys,time,re,requests
from pathlib import Path
sys.path.insert(0,'scripts')
import event_sync, issuer_sync
s=requests.Session()
s.headers["User-Agent"]="Mozilla/5.0 (compatible; ETF-Holdings-Data-Check/1.0)"
for d in ("20261209","20261216"):
    r=s.get(event_sync.MARKET+d,timeout=30)
    r.raise_for_status()
    m=r.json()
    assert m['stat']=='OK' and m['date']==d
    t=next(t for t in m["tables"] if "證券代號" in (t.get("fields") or []) and "收盤價" in t["fields"])
    print("TWSE-FIELDS",t["fields"])
    if d=="20261209":
        dates=json.loads(Path("data/history/2026-12-09.json").read_text("utf8"))
        keys={k for k,v in dates['quotes']['markets'].items() if v=='TWSE'}
        out={}
        for row in t["data"]:
            if row[0].strip() in keys:
                out[row[0].strip()]=[row[8],re.sub("<[^>]+>","",row[9]).strip(),row[10]]
        print("TWSE",d,len(out),sorted(keys-set(out)))
        for i in range(0,len(out),10):
            print("TWSE-CHECK",json.dumps(dict(list(out.items())[i:i+10]),ensure_ascii=False,separators=(",",":")))
        for tab in m["tables"]:
            for row in tab.get('data',[]):
                if str(row[0]).strip()=='發行量加權股價指數':
                    print('TAIEX',row[:5])
    else:
        print("TWSE 6957", [row[:11] for row in t["data"] if row[0].strip()=='6957'])
    time.sleep(1)
try:
    print('Split format',str(s.get(event_sync.SPLIT,timeout=15).text)[:600])
except Exception as exc:
    print(type(exc).__name__)
data={'dates':['2026-12-22'],'through':'2026-12-22','events':[],'facts':[],'quote':{}}
events=event_sync.sync_events(s,data,'2026-12-23')
print('EVENT-TEST',events, data.get("eventChecks"))
print('PCF status',issuer_sync.sync_issuers(s,data,'2026-12-23',{}))
print("PCF-OBSERVED",json.dumps(data['facts'],ensure_ascii=False))
if not events["updated"]:raise ValueError("Unconfirmed event source")