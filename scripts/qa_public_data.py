import requests, json
s=requests.Session()
s.headers['User-Agent']='Mozilla/5.0 (compatible; Taiwan-ETF-Research/1.0)'
urls=['https://opendata.tdcc.com.tw/getOD.ashx?id=1-5','https://www.tdcc.com.tw/portal/zh/smWeb/qryStock','https://openapi.tdcc.com.tw/v1/opendata/1-5','https://raw.githubusercontent.com/wirelessr/tdcc-opendata-archive/main/snapshots/2026/2026-12-24.csv','https://raw.githubusercontent.com/wirelessr/tdcc-opendata-archive/main/snapshots/2026/2026-12-31.csv','https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date=20260101','https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20260101','https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date=20270101','https://www.twse.com.tw/rwd/zh/split/TWTC9U?response=json','https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL','https://www.twse.com.tw/zh/ETFortune/split']
for i,url in enumerate(urls):
    try:
        r=s.get(url,timeout=(6,18))
        t=r.content.decode('utf-8-sig','replace')
        print('PROBE',i,r.status_code,len(t),json.dumps(t[:420]+' ... '+t[-200:],ensure_ascii=False))
        if i==9:
            p=r.json()
            print('EVENTS',p[0],p[-1])
            print('RECENT',str([x for x in p if any(d in str(x) for d in ('12月28','12月29','12月30','12月31','12/28','12/29','12/30','12/31'))])[:800])
        if i==10: print('SPLIT',r.headers.get('Date'))
    except Exception as e: print('PROBE',i,type(e).__name__)
