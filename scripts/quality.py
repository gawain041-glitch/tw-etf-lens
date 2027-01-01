"""Validate market dates and preserve the better same-day evidence."""
from datetime import date, datetime
import json
from pathlib import Path
import math
import os
import sys

import otc
from issuer_sync import sync_issuers, PCF
from event_sync import sync_events

TPEX_GAP = '上櫃當日收盤未取得'
TPEX_FAILED = '上櫃來源本次抓取失敗'
UNPRICED = '持股缺收盤 '
UNVERIFIED = '漲跌無法核對 '

def positive(v):
    return type(v) in (float,int) and math.isfinite(v) and v>0

def stamp(day):
    return isinstance(day,str) and date.fromisoformat(day).isoformat()==day

def write(path, doc, indent=None):
    path=Path(path)
    tmp=path.with_suffix(".json.tmp")
    try:
        tmp.write_text(json.dumps(doc,ensure_ascii=False,indent=indent,
            separators=None if indent else (",",":"),allow_nan=False),encoding="utf-8")
        os.replace(tmp,path)
    finally:
        tmp.unlink(missing_ok=True)

def held(snap):
    return {r[0] for f in snap['funds'].values() for r in f['stocks']}

def retain_catalog(items, previous, day):
    """Retain only same-session catalog fields. Always fetch holdings again."""
    if not previous or previous.get("rankingDate")!=day:
        return []
    old=previous["funds"]
    current={x["code"] for x in items}
    if len(current)!=len(items) or len(current)<.9*len(old):
        raise ValueError("同日 ETF 名單重複或缺少超過 10%")
    missing=sorted(old.keys()-current)
    if not missing:
        return []
    for code in missing:
        prior=old[code]
        if prior.get("rankingDate")!=day or prior.get("code")!=code or not positive(prior.get("aumYi")):
            raise ValueError("無法核實當日原始資料 "+code)
        items.append({k:prior[k] for k in items[0]})
    items.sort(key=lambda r:(-r['aumYi'],r['code']))
    for i,row in enumerate(items,1):
        row['aumRank']=i
    return missing

def carry(current, history):
    """Without a TPEx session, keep each last known close under its own date.

    These stay out of prices and returns, so no calculation can mix trading dates.
    """
    q=current['quotes']
    day=current['rankingDate']
    q.pop('carried',None)
    if q.get('tpexDate')==day:
        return
    wanted=held(current)-q['prices'].keys()
    found={}
    for path in sorted(Path(history).glob('????-??-??.json'),reverse=True):
        if not wanted:
            break
        if path.stem>=day:
            continue
        old=json.loads(path.read_text('utf8'))['quotes']
        if old.get('tpexDate')!=path.stem:
            continue
        for code in sorted(wanted):
            if old['markets'].get(code)=='TPEx' and positive(old['prices'].get(code)):
                found[code]=[old['prices'][code],path.stem]
        wanted-=found.keys()
    if found:
        q['carried']=dict(sorted(found.items()))

def quote_notes(doc):
    q=doc['quotes']
    carried=q.get('carried') or {}
    notes=[]
    if carried:
        days=sorted({when for _,when in carried.values()})
        notes.append(f"{TPEX_GAP}，{len(carried)} 檔另列 {' 至 '.join(dict.fromkeys([days[0],days[-1]]))} 收盤價供參考")
    unpriced=sorted(held(doc)-q['prices'].keys()-carried.keys())
    if unpriced:
        notes.append(UNPRICED+','.join(unpriced))
    unknown=[c for c,v in q['excludedReasons'].items() if v!='除權息' and c in q['prices']]
    if unknown:
        notes.append(UNVERIFIED+','.join(unknown))
    return notes

def health(doc,evidence):
    q=doc['quotes']
    day=doc['rankingDate']
    codes=held(doc)
    reasons=[]
    if not stamp(day) or not codes:
        raise ValueError('基準日或持股缺漏')
    carried=q.get('carried') or {}
    late=bool(carried) and not q.get('tpexDate')
    for tag in ['twseDate','date'] if late else ['twseDate','tpexDate','date']:
        if q.get(tag)!=day:
            raise ValueError(tag+' 缺漏或日期不符 '+str(q.get(tag)))
    if carried and not late or bool(q.get('datesMatch'))==late or set(q['prices'])!=set(q['markets']) or not q['prices'].keys()<=codes:
        raise ValueError('市場或行情欄位不符')
    if set(q['markets'].values())!=({'TWSE'} if late else {'TWSE','TPEx'}):
        raise ValueError('實際報價未涵蓋兩個市場')
    for code,(price,when) in carried.items():
        if code not in codes or code in q['prices'] or not positive(price) or not stamp(when) or when>=day:
            raise ValueError('沿用收盤價異常 '+code)
    if not q['returns'].keys()<=q['prices'].keys() or q['returns'].keys()&q['excludedReasons'].keys():
        raise ValueError('報酬與除權息標記矛盾')
    for code,v in q['prices'].items():
        if not positive(v) or not (code in q['returns'] and math.isfinite(q['returns'][code]) or q['excludedReasons'].get(code)):
            raise ValueError('收盤或漲跌異常 '+code)
    if len(q['prices'])+len(carried)<len(codes)*.95:
        raise ValueError('無收盤價持股超過 5%，停止更新')
    missing=sorted(codes-q['prices'].keys())
    reasons.extend(quote_notes(doc))
    stale=[c for c,f in doc['funds'].items() if f.get('date')!=day]
    if stale:
        reasons.append(f'{len(stale)} 檔持股日尚未對齊')
    incomplete=[c for c,f in doc['funds'].items() if not f.get('complete')]
    if incomplete:
        reasons.append('持股完整性待核 '+','.join(incomplete))
    if doc['stats'].get('fallbackFunds'):
        reasons.append('沿用先前規模或持股 '+','.join(doc['stats']['fallbackFunds']))
    if evidence.get("through")!=day:
        reasons.append('除息及分割僅核對至 '+str(evidence.get('through')))
    missing_pcf=sorted((set(PCF)&set(doc['funds']))-{r['code'] for r in evidence['facts'] if r['date']==day and not r.get('calc')})
    if missing_pcf:
        reasons.append('投信資料待核 '+','.join(missing_pcf))
    missing_prices=sorted(k for k in evidence['quote'] if not evidence['quote'][k].get(day))
    if missing_prices:
        reasons.append('ETF 市價待核 '+','.join(missing_prices))
    return dict(date=day,status='partial' if reasons else 'complete',warnings=reasons,missing=missing,staleHoldings=stale)

def guard(current, previous, today):
    day=current['rankingDate']
    if day!=today:
        raise ValueError('沒有取得本交易日資料，休市或來源未更新，保留舊資料')
    if not current['funds'] or any(f.get('rankingDate')!=day or not f.get('date') or f['date']>day or not f['stocks'] for f in current['funds'].values()):
        raise ValueError('持股空白、未標示日期或規模日不一致')
    if not previous:
        return []
    prev=previous['rankingDate']
    if day<prev:
        raise ValueError('快照日期倒退')
    removed=previous['funds'].keys()-current['funds'].keys()
    if len(current['funds'])<len(previous['funds'])*.9:
        raise ValueError('ETF 數量減少超過 10%，暫停覆蓋')
    for code in previous['funds'].keys()&current['funds'].keys():
        f,old=current['funds'][code],previous['funds'][code]
        if f.get('date','')<old.get('date',''):
            raise ValueError('持股日期倒退 '+code)
    if day!=prev:
        return ['相較前日未收錄 '+','.join(sorted(removed))] if removed else []
    if removed:
        raise ValueError('同日資料不應刪除已收錄 ETF '+','.join(sorted(removed)))
    q=current['quotes']
    earlier=previous['quotes']
    for code in held(current):
        market=earlier['markets'].get(code)
        if not market or earlier.get('tpexDate' if market=='TPEx' else 'twseDate')!=day or not positive(earlier['prices'].get(code)):
            continue
        if code in q['prices']:
            if q['markets'][code]!=market:
                raise ValueError('同日市場歸屬矛盾 '+code)
            continue
        if market=='TWSE' and q.get('twseDate')!=day:
            raise ValueError('上市行情缺漏')
        if market=='TPEx' and q.get('tpexDate') not in (day,'',None):
            raise ValueError('同日上櫃行情混入異日')
        q['prices'][code]=earlier['prices'][code]
        q['markets'][code]=market
        if code in earlier['returns']:
            q['returns'][code]=earlier['returns'][code]
        elif code in earlier['excludedReasons']:
            q['excludedReasons'][code]=earlier['excludedReasons'][code]
        if market=='TPEx':
            q['tpexDate']=day
        q.setdefault('sameDayRetained',[]).append(code)
    q['datesMatch']=q.get('twseDate')==q.get('tpexDate')==day
    current['stats']['quotedStocks']=len(q['prices'])
    if q.get('sameDayRetained'):
        q['sameDayRetained'].sort()
        q['sameDaySource']=previous.get('generatedAt')
        return ['部分行情沿用同日先前已核對報價']
    return []

def refresh(session, current, previous, today, research_path, prices, source):
    warnings=guard(current,previous,today)
    data=json.loads(research_path.read_text('utf-8'))
    carry(current,research_path.parent/'history')
    # Abort before modifying any files if a market is missing.
    health(current,data)
    scope={code for code,f in current["funds"].items() if f["market"]=="上市"}
    events=sync_events(session,data,today,scope)
    record=sync_issuers(session,data,today,prices,price_source=source,funds=current['funds'])
    print('Issuer backfill:',record['repaired'])
    report=health(current,data)
    report['warnings'].extend(warnings+events['warnings']+record['warnings']+current['quotes'].get('warnings',[]))
    if report['warnings']:
        report['status']='partial'
    current['quality']=report
    write(research_path,data,2)
    print('Research:',today,record['updated'],len(record['priced']),'prices, events through',data['through'])
    for warning in report['warnings']:
        print('Warning:',warning)
    return report

def repair(session, directory, *, limit=3):
    """Retry the newest missing markets, never substitute a different date."""
    history=directory/'history'
    index_path=history/'index.json'
    index=json.loads(index_path.read_text('utf8'))
    count=0
    changed=[]
    for row in index['dates']:
        day=row['date']
        if not stamp(day) or row.get('tpexDate')==day or row.get('twseDate')!=day:
            continue
        if count>=limit:
            break
        count+=1
        path=history/(day+'.json')
        try:
            snap=json.loads(path.read_text('utf8'))
            values,source,_=otc.fetch(session,day,history=True)
            n=otc.append_quotes(snap,values,source,day)
            if not n or len(snap['quotes']['prices'])<len(held(snap))*.95:
                raise ValueError('補價不足或無可補資料')
            report=snap.get('quality')
            if report:
                report['missing']=sorted(held(snap)-snap['quotes']['prices'].keys())
                outdated=(TPEX_GAP,TPEX_FAILED,UNPRICED,UNVERIFIED)
                report['warnings']=quote_notes(snap)+[w for w in report['warnings'] if not w.startswith(outdated)]
                report['status']='partial' if report['warnings'] else 'complete'
            write(path,snap)
            if day==index["latest"]:
                write(directory/'snapshot.json',snap)
            row['tpexDate']=day
            changed.append(day)
            print('TPEx historical repair',day,n)
        except Exception as e:
            print('TPEx repair pending',day,str(e)[:200],file=sys.stderr)
    if changed:
        write(index_path,index,2)
    return changed
