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

for i in [23,5]:
    try:
        doc,r=html("https://www.megafunds.com.tw/MEGA/etf/etf_product.aspx?id="+str(i),True)
        for sel in ["title","#asset_div","h1","h2","h3"]:
            print("MEGA",sel,[t.get_text(" ",strip=True)[:370] for t in doc.select(sel)][:3])
        print('MC',re.findall(r'.{0,23}(?:00690|00996A).{0,42}',' '.join(doc.stripped_strings))[:6])
    except Exception as e:print('FAIL',str(e)[:100])
    time.sleep(1.2)

for c in ['J015','J024']:
    try:
        doc,r=html('https://www.kgifund.com.tw/Fund/Detail?fundID='+c,True)
        t=' '.join(doc.stripped_strings)
        print('KGI',c,doc.title.get_text(strip=True)[:90],re.findall(r'.{0,70}基金淨值資產價值.{0,155}',t)[:2])
        print('KC',re.findall(r'.{0,23}(?:00915|00407A).{0,42}',t)[:6])
    except Exception as e:print('FAIL',str(e)[:100])
    time.sleep(.9)
