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

for url in ['https://www.ftft.com.tw/etf/product/details/?id=131&tab=holdings','https://www.ftft.com.tw/etf/product/details/?id=162&tab=holdings','https://websys.fsit.com.tw/FubonETF/Trade/Pcf.aspx?lan=TW&stkId=006208','https://websys.fsit.com.tw/FubonETF/Trade/Pcf.aspx?ddate=20261231&stkId=006208','https://websys.fsit.com.tw/FubonETF/Trade/Pcf.aspx?ddate=20261231&stkId=00405A']:
    try:
        doc,r=html(url)
        print('DATES',[(a.get('id'),a.get('name'),a.get('value','')[:20],a.get_text(' ',strip=True)[:115]) for a in doc.select("select,input[type=date],input[type=text]")][:12])
        for m in list(re.finditer(r'基金在外流通單位數|查詢日期|基金每單位淨值',r.text))[:4]:print("CTX",' '.join(r.text[max(0,m.start()-300):m.start()+460].split()))
    except Exception as e:print("FAIL",type(e).__name__,str(e)[:80])
    time.sleep(.6)
