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

for k,d in [('162','20261231'),('131','20261231'),('131','20261230'),('162','20261224')]:
    try:
        u='https://www.ftft.com.tw/official/api/etf/shares/'+k+'?date='+d
        r=session.get(u,timeout=18)
        print('FT',k,d,r.status_code,len(r.content),r.url[:110])
        obj=r.json()
        print('VALUES',str({k:v if not isinstance(v,list) else 'n='+str(len(v)) for k,v in obj.items()})[:1400])
        print('SAMPLE',str(obj)[:560])
    except Exception as ex:print('FAIL',str(ex)[:80])
    time.sleep(.7)
import issuer_sync
for code,id in {"00919":195,"00923":365,"00927":366,"00946":388,"00982A":399,"00992A":500,"00415A":504}.items():
    try:
        url=f'https://www.capitalfund.com.tw/etf/product/detail/{id}/buyback'
        doc,r=html(url,True)
        print('CAP',code,doc.title.get_text(strip=True)[:90],[(x.name,x.get_text(strip=True)[:70]) for x in doc.select("h1,h2,h3") if code in x.get_text(strip=True)][:3])
        for x in doc.select("script,style,noscript"):x.decompose()
        t=''.join(doc.stripped_strings)
        i=t.find("申購買回清單公告")
        print("BODY",code,t[max(0,i-75):i+465])
    except Exception as ex:print('FAIL',str(ex)[:130])
    time.sleep(.9)
for code in '0050 0051 0053 0055 0056 006203 00713 00850 00940'.split():
    try:
        issuer_sync.PCF[code]='https://www.yuantaetfs.com/tradeInfo/pcf/'+code
        row=issuer_sync._fetch(session,code,'2026-12-31')
        print("YUANTA",code,row['units'],row['aum'],row['nav'])
    except Exception as ex:print('FAIL',code,str(ex)[:150])
    time.sleep(.9)
