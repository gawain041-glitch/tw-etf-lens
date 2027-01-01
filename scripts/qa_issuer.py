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

for url in ['https://www.cathaysite.com.tw/ETF/purchase?code=CN&lang=zh_TW','https://www.fhtrust.com.tw/ETF/etf_detail/ETF23', 'https://cwapi.cathaysite.com.tw/api/ETF/GetETFAssets?FundCode=CN&SearchDate=2026-12-31','https://www.tsit.com.tw/ETF/Home/Pcf/00936?FundType=ALL&DataDate=2026-12-31','https://etfapi.yuantaetfs.com/ectranslation/api/bridge?APIType=ETFAPI&CompanyName=YUANTAFUNDS&PageName=/tradeInfo/pcf/0050&DeviceId=null&FuncId=PCF/Daily&ticker=0050&date=20261231']:
    try:
        doc,r=html(url,True)
        print('ITEM',r.url[:88],doc.title.get_text(strip=True)[:70] if doc.title else r.text[:690])
        t=' '.join(doc.stripped_strings)
        i=t.find('基金淨資產價值')
        if i>=0:print('CONTEXT',t[max(0,i-185):i+380])
    except Exception as ex:print('FAIL',url[:70],str(ex)[:110])
    time.sleep(.6)

for k in ['131','162']:
    for q in ['','?date=20270104','?date=2027-01-04','?date=20261230','?date=2026-12-31']:
        try:
            url='https://www.ftft.com.tw/official/api/etf/shares/'+k+q
            r=session.get(url,timeout=12)
            r.encoding='utf-8'
            print('FTEST',url[-20:],r.status_code,r.text[:420])
            time.sleep(1)
        except Exception as ex:print("FAIL",k,str(ex)[:80])
