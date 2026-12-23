(function(g){
'use strict';
const valid=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const positive=x=>Number.isFinite(x)&&x>0;
const safeUrl=s=>{try{let u=new URL(s);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password}catch{return false}};
const base='https://gawain041-glitch.github.io/tw-etf-lens/', scale=1e8;
const key=(c,d)=>c+'/'+d;
function prepare(snapshots,e){
  const events=e.events.map(x=>({...x})), declared=new Map(events.map(x=>[key(x.code,x.date),x]));
  const issuer=new Map(e.facts.map(x=>[key(x.code,x.date),x]));
  if(issuer.size!==e.facts.length) throw Error('基金來源重複');
  const days=Object.keys(snapshots).sort(), sessions=e.dates, rows=[];
  for(const date of days){
    const s=snapshots[date],i=sessions.indexOf(date),prevDate=i>0?sessions[i-1]:null;
    if(s.rankingDate!==date||!valid(date))throw Error('快照基準日不一致 '+date);
    const next=snapshots[sessions[i+1]];
    for(const f of Object.values(s.funds)){
      const {code,name,issuer:company}=f, id=key(code,date),p=issuer.get(id), def=declared.get(id);
      const source=base+'data/history/'+date+'.json';
      const known=i>=0&&date<=e.through&&date>=e.from&&f.market==='上市'&&(!e.eventScope?.[date]||e.eventScope[date].includes(code));
      const price=e.quote[code]?.[date]??null, suppliedSource=e.quoteSources?.[code]?.[date];
      const closeSource=price?(safeUrl(suppliedSource)?suppliedSource:code==='00961'&&date==='2026-12-21'?'https://www.moneydj.com/etf/x/basic/basic0003.xdjhtm?etfid=00961.TW':'https://www.wantgoo.com/stock/etf/'+code+'/discount-premium'):null;
      const common={code,name,issuer:company,strategy:f.strategy,date,prevDate,currency:'TWD',close:price,closeSource,
        dividend:def?(def.amountStatus==='確定'?def.amount:null):known?0:null,split:known?false:null,
        rawSource:source,rawUnits:positive(f.units)?f.units:null,rawNav:date===f.navDate&&positive(f.nav)?f.nav:null,
        rawChange:Number.isSafeInteger(f.unitChange)?f.unitChange:null};
      if(def){def.close=price;def.prevClose=e.quote[code]?.[prevDate]??null}
      const verified=f.unitsDate===date&&f.navDate===date&&f.aumDate===date&&positive(f.aumNtd);
      const nextFund=i>=0?next?.funds[code]:null;
      const prior=nextFund?.navDate===sessions[i+1]&&positive(nextFund?.navPrev)?nextFund.navPrev:null;
      const observation={units:common.rawUnits,nav:prior??common.rawNav,change:common.rawChange,
        navStatus:prior?'次日回查':'估算',aum:null,source,note:prior?'快照單位數，按次一日快照的前日淨值換算':'當日快照單位數及預估淨值'};
      let signed=null;
      if(p||verified){
        signed=p?{units:p.units,nav:p.nav,aum:p.aum,change:p.change??null,source:p.source,note:p.note,navStatus:p.calc?'換算':'公告'}:
          {units:f.units,nav:f.nav,aum:f.aumNtd,change:f.unitChange,source:f.issuerUrl,note:'統一投信申購買回清單，12/19 週檢留存',navStatus:'公告'};
      }
      rows.push({...common,observation,signed});
    }
  }
  const newest = snapshots[days.at(-1)], q = newest.quotes || {};
  const dates = Object.values(newest.funds).map(f=>f.date).filter(valid).sort();
  const status = {date:days.at(-1), firstHolding:dates[0], lastHolding:dates.at(-1),
    staleHoldings:dates.filter(d=>d<days.at(-1)).length, missingHoldings:Object.keys(newest.funds).length-dates.length,
    twse:q.twseDate || null, tpex:q.tpexDate || null, through:e.through,
    warnings:newest.quality?.warnings||[]};
  return {rows,events,days,status};
}
function coverageText(s) {
  const dateLabel = date => !date ? '缺資料' : date + (date<s.date?'（已過期）':'');
  const span = s.firstHolding && s.firstHolding!==s.lastHolding ? s.firstHolding+' 至 ' : '';
  return ['快照 '+s.date, '持股日 '+span+dateLabel(s.lastHolding)
    +(s.staleHoldings?' · '+s.staleHoldings+' 檔早於快照日':'')+(s.missingHoldings?' · '+s.missingHoldings+' 檔未揭露日期':''),
    '上市行情 '+dateLabel(s.twse), '上櫃行情 '+dateLabel(s.tpex),
    '上市除息及分割核對至 '+dateLabel(s.through)].join('　／　')+
    (s.warnings?.length?'。部分資料待核。'+s.warnings.filter(m=>!m.includes('持股日尚未對齊')).join('。'):'');
}
function selectRows(data,mode){
  return data.rows.map(r=>{
    let v=mode==='snapshot'?r.observation:r.signed;
    if(!v)v={source:r.rawSource,note:'缺投信單位數或同日淨值',aum:null,units:null,nav:null,navStatus:'待核',change:null};
    const {observation,signed,...rest}=r;
    return {...rest,...v,source:v.source,level:mode==='snapshot'?'快照估算':signed?'投信核對':'待核'};
  });
}
function validate(rows,events){
  if(!Array.isArray(rows)||!rows.length||rows.length>50000)throw Error('日資料須為 1 至 50,000 列');
  const seen=new Set(),ev=new Map(events.map(r=>[key(r.code,r.date),r])),prefix=new Map();
  for(const [i,r] of rows.entries()){
    const stop=s=>{throw Error('日資料第 '+(i+1)+' 筆，'+s)};
    if(!r||typeof r.code!=='string'||!/^\d{4,6}[A-Z]?$/.test(r.code)||!valid(r.date))stop('代號或日期無效');
    if(r.prevDate!=null&&(!valid(r.prevDate)||r.prevDate>=r.date))stop('前一交易日無效');
    if(r.currency!=='TWD'||!safeUrl(r.source)||['name','issuer'].some(k=>typeof r[k]!=='string'||!r[k].trim()||r[k].length>100)) stop('限新臺幣，請附名稱、投信及來源網址');
    const k=key(r.code,r.date);
    if(seen.has(k))stop('同日重複');seen.add(k);
    if(prefix.has(r.code)&&prefix.get(r.code)!==r.issuer)stop('投信歸屬不同，請分段查核');prefix.set(r.code,r.issuer);
    for(const name of ['close','units','nav','aum'])if(r[name]!=null&&!positive(r[name]))stop(name+' 無效');
    if(r.units!=null&&!Number.isSafeInteger(r.units))stop('單位數應為整數');
    if(r.change!=null&&!Number.isSafeInteger(r.change))stop('單位增減無效');
    if(r.aum&&r.units&&r.nav&&Math.abs(r.aum/r.units-r.nav)>.00501)stop('淨資產與單位淨值不符');
    if(![true,false,null].includes(r.split)||!(r.dividend===null||(Number.isFinite(r.dividend)&&r.dividend>=0)))stop('分割、除息狀態缺漏');
    const e=ev.get(k);
    if((r.dividend>0&&(!e||e.amountStatus!=='確定'||e.amount!==r.dividend))||(e&&r.dividend!==null&&(r.dividend!==e.amount||e.amountStatus!=='確定')))stop('日資料與配息公告不符');
  }
  return rows;
}
function value(r){return positive(r?.aum)?r.aum:positive(r?.units)&&positive(r.nav)?r.units*r.nav:null}
function daily(a,b){
  const open=value(a),end=value(b);
  const delta=open&&end?end-open:null;
  const disc=positive(b?.close)&&positive(b.nav)?(b.close/b.nav-1)*100:null;
  const raw={date:b?.date,open,end,delta,disc,flow:null,dist:null,pnl:null,rate:null,unitsDelta:null,complete:false,note:''};
  const fail=note=>({...raw,note});
  if(!a||!b||a.code!==b.code||a.date!==b.prevDate||a.date>=b.date)return {...fail('缺相鄰交易日或日曆待核'),delta:null};
  if(b.split!==false)return fail(b.split?'分割換發，暫停拆解':'分割資料待查');
  if(!positive(a.units)||!positive(b.units)||!positive(b.nav)||!open||!end)return fail('缺期初或期末規模、單位或淨值');
  const diff=b.units-a.units;
  if(b.change!=null&&diff!==b.change)return fail('單位差與來源增減不符');
  raw.unitsDelta=diff;raw.flow=diff*b.nav;raw.rate=raw.flow/open*100;
  if(!Number.isFinite(b.dividend))return fail('除息資料待查');
  raw.dist=-a.units*b.dividend;
  raw.pnl=delta-raw.flow-raw.dist;
  return {...raw,complete:true,note:[!a.aum||!b.aum?'規模換算':'淨資產',b.level==='快照估算'?'觀測日估計':''].filter(Boolean).join(' · ')};
}

const amount=x=>x==null?null:x/scale;
function period(rows,dates,start,end){
  if(!valid(start)||!valid(end)||start>end||!dates.includes(start)||!dates.includes(end)) throw Error('期間起訖無效');
  const groups=new Map(), prev=dates[dates.indexOf(start)-1], active=dates.filter(d=>d>=start&&d<=end);
  for(let r of rows)if(r.date>=start&&r.date<=end||r.date===prev){
    if(!groups.has(r.code))groups.set(r.code,new Map());
    groups.get(r.code).set(r.date,r);
  }
  const results=[];
  for(const [code,days] of groups){
    let from=days.get(prev),to=days.get(end),who=to||Array.from(days.values()).at(-1);
    let path=active.map((d,i)=>{let b=days.get(d),a=days.get(active[i-1]||prev);return {...daily(a,b),a,b,date:d}});
    const aggregate=k=>path.every(x=>Number.isFinite(x[k]))?path.reduce((s,x)=>s+x[k],0):null;
    const complete=path.every(x=>x.complete),open=value(from),finish=value(to),flow=aggregate('flow');
    const note=complete?[...new Set(path.map(x=>x.note))].join('、'):path.find(x=>!x.complete).date.slice(5)+' '+path.find(x=>!x.complete).note;
    results.push({code,name:who.name,issuer:who.issuer,strategy:who.strategy,openYi:amount(open),endYi:amount(finish),
      aumDeltaYi:amount(open&&finish?finish-open:null),flowYi:amount(flow),flowRate:flow!==null&&open?flow/open*100:null,
      dividendYi:amount(aggregate('dist')),pnlYi:amount(aggregate('pnl')),disc:path.at(-1).disc,complete,note,path});
  }
  return results;
}
function peers(rows,group,start,end,mode){
  const selected=rows.map(({code,name,issuer,flowYi,aumDeltaYi,dividendYi,pnlYi,flowRate,complete,note,path})=>({
    code,name,issuer,flowYi,aumDeltaYi,dividendYi,pnlYi,flowRate,complete:complete&&mode==='issuer',note:mode==='issuer'?note:note+'，估算或匯入未獨立核對',
    sources:[...new Set(path.flatMap(x=>[x.a?.source,x.b?.source]).filter(Boolean))]}));
  return {schema:'tw-etf-peers/v1',group,start,end,source:base,mode,rows:selected};
}
function rollup(rows){
  const accepted=rows.filter(r=>r.complete);
  const total=k=>accepted.length?accepted.reduce((n,r)=>n+r[k],0):null;
  const flow=total('flowYi'),open=total('openYi');
  return {size:rows.length,count:accepted.length,flowYi:flow,flowRate:open?flow/open*100:null,openYi:open,endYi:total('endYi'),aumDeltaYi:total('aumDeltaYi'),dividendYi:total('dividendYi'),pnlYi:total('pnlYi')};
}
function companyShare(rows){
  const base=rollup(rows), byName=new Map();
  for(const r of rows){
    if(!byName.has(r.issuer))byName.set(r.issuer,[]);
    byName.get(r.issuer).push(r);
  }
  const companies=Array.from(byName,([issuer,group])=>{
    const totals=rollup(group),ok=totals.count>0&&base.openYi>0&&base.endYi>0;
    const startPct=ok?totals.openYi/base.openYi*100:null,endPct=ok?totals.endYi/base.endYi*100:null;
    return {issuer,...totals,startPct,endPct,pp:ok?endPct-startPct:null};
  }).sort((a,b)=>(b.count>0)-(a.count>0)||b.endPct-a.endPct||a.issuer.localeCompare(b.issuer,'zh-TW'));
  return {base,companies};
}
const api={prepare,selectRows,validate,daily,period,rollup,peers,safeUrl,companyShare,coverageText};
if(typeof module!=='undefined')module.exports=api;else g.FlowCore=api;
})(globalThis);
