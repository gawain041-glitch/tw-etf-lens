"""Read-only historical coverage check. No writes to the archive."""
import sys, json, time, requests
from pathlib import Path
sys.path.insert(0, "scripts")
import otc
from event_sync import sync_events, SPLIT
from issuer_sync import sync_issuers
session=requests.Session()
session.headers["User-Agent"]="Mozilla/5.0 (compatible; ETF-Holdings-Data-Check/1.0)"
errors=[]
for short in ("17","22","16"):
    day="2026-12-"+short
    snap=json.loads(Path("data/history/"+day+".json").read_text("utf8"))
    try:
        values,source,notes=otc.fetch(session,day,history=True)
        codes={s[0] for f in snap['funds'].values() for s in f['stocks']}-set(snap["quotes"]["prices"])
        added=otc.append_quotes(snap,values,source,day)
        if not added or added<len(codes)*.9:
            raise ValueError("incomplete report")
        keys=sorted(codes & values.keys())
        print("TPEx archive",day,added,sorted(codes-values.keys()),len(notes))
        for i in range(0,len(keys),12):
            print("TPEx-DATA",day,json.dumps({k:values[k] for k in keys[i:i+12]},ensure_ascii=False,separators=(",",":")))
    except Exception as e:
        print(day,str(e)[:500])
        errors.append(day)
    time.sleep(1.5)
evidence=json.loads(Path("data/research.json").read_text("utf8")) if Path("data/research.json").exists() else {"through":"2026-12-22","dates":["2026-12-22"],"events":[],"quote":{}}
for tag,fn in [('events',lambda:sync_events(session,evidence,"2026-12-23")),('issuer',lambda:sync_issuers(session,evidence,"2026-12-23",{}))]:
    try:
        res=fn()
        print('Research test',tag,res)
        if tag=='issuer':
            print('Verified PCFs',json.dumps([r for r in evidence['facts'] if r['date']=='2026-12-23'],ensure_ascii=False))
    except Exception as ex:
        print(tag,type(ex).__name__,str(ex)[:150])
try:
    obj=session.get(SPLIT,timeout=15).json()
    print('Split',list(obj),str(obj)[:650])
except Exception as ex:
    print('Split endpoint',str(ex)[:120])
for short in ("23","22"):
    day="202612"+short
    try:
        m=session.get('https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json&date='+day,timeout=20).json()
        assert m["date"]==day
        t=next(t for t in m["tables"] if "證券代號" in (t.get("fields") or []) and "收盤價" in t["fields"])
        print('ETF-CLOSE',day,json.dumps({r[0].strip():r[t["fields"].index("收盤價")] for r in t["data"] if r[0].strip() in ["0050","0056","00713","006208","00878","00905","00918","00919","00929","00935","00961","00981A","3036A"]}))
    except Exception as ex:
        print(day,type(ex).__name__,str(ex)[:150])
if errors:
    raise SystemExit("Unverified TPEx dates "+",".join(errors))
