import requests,sys,re,json,time,traceback
from pathlib import Path
from bs4 import BeautifulSoup
from urllib.parse import urljoin
def dump(tag,doc):
    s=json.dumps(doc,separators=(',',':'),ensure_ascii=True)
    for i in range(0,len(s),2400): print('OUT '+tag+' '+s[i:i+2400])
session=requests.Session()
session.headers.update({'User-Agent':'Mozilla/5.0 (compatible; TW-ETF-Lens/1.0)','Accept-Language':'zh-TW,zh;q=0.9'})
def html(url,brief=False):
    r=session.get(url,timeout=20)
    r.encoding='utf-8'
    doc=BeautifulSoup(r.text,"html.parser")
    t=' '.join(doc.stripped_strings)
    print('URL',r.url[:170],r.status_code,len(r.content),len(t),t[:140])
    if not brief:
        print('LINK',[(a.get_text(strip=True)[:60],str(a.get('href',''))[:135]) for a in doc.find_all('a') if '買回' in a.get_text(strip=True) or 'PCF' in str(a.get('href','')).upper()][:9])
        print('JS',[s['src'][:130] for s in doc.select("script[src]") if not s['src'].startswith('http')][-24:])
        for m in list(re.finditer(r'申購買回清單|每受益權單位|已發行受益權|淨資產價值|基金資產總淨值|受益權單位總數',t))[:6]:print('TEXT',t[max(0,m.start()-85):m.start()+180])
        for m in list(re.finditer(r'申購買回清單|\bpcf\b|(?:get|load)(?:etf|holdings)',r.text,re.I))[:8]:print("TAG",' '.join(r.text[max(0,m.start()-95):m.start()+120].split()))
    return doc,r

import ftft,issuer_calendar,pcf_tw
e=json.loads(Path('data/research.json').read_text())
c=issuer_calendar.calendar(session,e["through"],90)
dump('calendar',c)
assert c['dates'][-len(e['dates']):]==e['dates']
out=[]
for d in reversed(c['dates']):
    if d in e['dates']:continue
    for code in ftft.CODES:
        try:
            out.append(ftft.fetch(session,code,d))
        except Exception as exc:
            print('GAP',code,d,str(exc)[:85])
            if getattr(getattr(exc,'response',None),'status_code',0) in (401,403,429) or isinstance(exc,requests.ConnectionError):
                dump('early',out)
                sys.exit(1)
        time.sleep(1.05)
dump('ft90',out)
print('VERIFY',len(out))

week=[]
for day,posted in [('2026-12-24','2026-12-28'),('2026-12-28','2026-12-29'),('2026-12-29','2026-12-30')]:
    for code in pcf_tw.YUANTA:
        if code in ('0050','0056','00713'):continue
        try:week.append(pcf_tw.fetch_previous(session,code,day,posted))
        except Exception as ex:print('MGAP',code,day,str(ex)[:80])
        time.sleep(.9)
dump('week',week)
