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

import ftft,pcf_tw
ev=json.loads(Path('data/research.json').read_text())
day=ev['through']
out=[]
for code in ['00936','00904','00947','00962','00416A','00987A']:
    try:
        u='https://www.tsit.com.tw/ETF/Home/Pcf/'+code+'?FundType=ALL'
        doc,r=html(u,True)
        t=' '.join(doc.stripped_strings)
        i=t.find("申購買回清單公告")
        print("TS",code,t[max(0,i-72):i+302])
    except Exception as ex:print("FAIL",code,str(ex)[:115])
    time.sleep(.8)
for date in reversed(ev["dates"]):
    for code in ftft.CODES:
        try:out.append(ftft.fetch(session,code,date))
        except Exception as ex:print("FAIL",date,code,str(ex)[:90])
        time.sleep(.7)
dump('ft',out)
out=[]
for code in pcf_tw.PCF:
    try:out.append(pcf_tw._fetch(session,code,day))
    except Exception as ex:print("FAIL",code,str(ex)[:120])
    time.sleep(.7)
dump('pcf',out)
