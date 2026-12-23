"""Read-only audit of historical TPEx closes needed for the December archives."""
from pathlib import Path
import json, re, time, math
import requests

days = ("17","22","23","15","16","21")
errors = []
for short in days:
    day = "2026-12-"+short
    raw = json.loads(Path("data/history/"+day+".json").read_text("utf-8"))
    missing = {s[0] for f in raw["funds"].values() for s in f["stocks"]} - set(raw["quotes"]["prices"])
    if not missing:
        continue
    try:
        time.sleep(1)
        resp = requests.get("https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes",
                            params={"response":"json","date":day.replace("-","/")},timeout=(7,35))
        resp.raise_for_status()
        resp.encoding="utf-8"
        packet = resp.json()
        table = packet["tables"][0]
        fields = table["fields"]
        print(day,"report",str(packet.get("date"))[:15],str(table.get("title"))[:70],fields[:6],len(table["data"]))
        if str(packet.get("date","")).replace("/","").replace("-","") not in (day.replace("-",""),"11512"+short):
            raise ValueError("non-matching date")
        if fields[0] not in ("代號","證券代號") or fields[2] not in ("收盤價","收盤") or fields[3] not in ("漲跌","漲跌價差") or len(table["data"]) < 450:
            raise ValueError("invalid table")
        accepted={}
        for item in table["data"]:
            k=str(item[0]).strip()
            if k not in missing:
                continue
            try:
                price=float(str(item[2]).replace(",",""))
                if not math.isfinite(price) or price<=0:
                    continue
            except ValueError:
                continue
            change=str(item[3]).strip().replace(",","")
            if not re.fullmatch(r"[-+0-9.Xx除息權]{1,16}",change):
                change="?"
            if k in accepted:
                raise ValueError("duplicate ticker")
            accepted[k]=[price,change]
        if not accepted and len(missing)>10:
            raise ValueError("empty selection")
        print("TPEx archive",day,len(accepted),"unmatched",sorted(missing-set(accepted)))
        for i in range(0,len(accepted),12):
            print("OTC-CHECK",day,json.dumps(dict(list(accepted.items())[i:i+12]),ensure_ascii=False,separators=(",",":")))
    except Exception as err:
        errors.append(day)
        print(day,type(err).__name__,str(err)[:150])
if errors:
    raise SystemExit("Unverified TPEx dates "+",".join(errors))
