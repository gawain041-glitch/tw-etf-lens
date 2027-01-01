(function(g){
'use strict';
const num=Number.isFinite,pos=x=>num(x)&&x>0;
const valid=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&num(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const week=d=>Math.floor((Date.parse(d)/86400000+3)/7);
function weekly(h,end){
 const dates=[...new Set((h?.dates||[]).filter(d=>valid(d)&&d<=end))].sort();
 const latest=dates.at(-1),previous=dates.at(-2);
 return {latest,previous,adjacent:!!previous&&week(latest)===week(previous)+1};
}
function participation(code,h,w){
 const now=h?.counts?.[code]?.[w.latest],before=h?.counts?.[code]?.[w.previous];
 const people=Number.isSafeInteger(now)&&now>=0?now:null;
 if(!w.adjacent||people==null||!Number.isSafeInteger(before)||before<=0)
  return {people,holderNote:!w.previous?'未滿兩期':!w.adjacent?'非相鄰週':'缺集保人數或基期為零'};
 return {people,before,change:people-before,growth:(people-before)*100/before};
}
// Keep the date of observation throughout. Do not replace a prior NAV with a later disclosure.
function flows(code,days,snaps,verified){
 if(!verified)return {flowNote:'分割狀態待核'};
 let flow=0,open,prev;
 const conflicts=[];
 for(const d of days){
  const s=snaps[d],f=s?.funds?.[code];
  if(s?.rankingDate!==d||f?.rankingDate!==d||f?.navDate!==d||!pos(f.nav)||f.split===true||
     (f.unitsDate!=null&&f.unitsDate!==d)||f.navKind==='previous'||
     !Number.isSafeInteger(f.units)||f.units<=0||/前日淨值/.test(f.aumBasis||''))
   return {flowNote:d+' 缺同日快照'};
  if(prev){
   const delta=f.units-prev.units;
   flow+=delta*f.nav;
   if(Number.isSafeInteger(f.unitChange)&&f.unitChange!==delta)conflicts.push(d);
  }else open=f.units*f.nav;
  prev=f;
 }
 return {flow:flow/1e8,rate:flow*100/open,flowNote:conflicts.length?'列報增減與快照差額不符 '+conflicts.join('、'):''};
}
function performance(code,days,p,e,verified){
 const endpoints={};
 const fail=priceNote=>({...endpoints,priceNote,fill:'待核'});
 if(!verified)return fail('除息或分割涵蓋不足');
 const closes=days.map(d=>p?.prices?.[code]?.[d]);
 const initial=closes[0],final=closes.at(-1);
 // A non-cash action may make the two unadjusted prices incomparable.
 for(const day of days.slice(1)){
  const flag=p?.flags?.[code]?.[day];
  if(flag&&!['X','除息'].includes(flag))return fail(day+' 除權或分割標記待核');
 }
 if(pos(initial)&&pos(final))Object.assign(endpoints,{initial,final,price:(final/initial-1)*100});
 if(!Array.isArray(e.events))return fail('缺除息紀錄');
 const relevant=e.events.filter(x=>x.code===code&&x.date>days[0]&&x.date<=days.at(-1));
 const events=new Map(relevant.map(x=>[x.date,x]));
 if(events.size!==relevant.length||relevant.some(x=>!days.includes(x.date)||x.amountStatus!=='確定'||!pos(x.amount)))
  return fail('除息日期、金額或重複事件待核');
 const missing=closes.findIndex(v=>!pos(v));
 if(missing!==-1)return fail(days[missing]+' 缺收盤');
 let cash=0,growth=1,peak=initial,drawdown=0,peakIndex=0,trough=0,from=0,last=0;
 let bear=0,market=0,n=0,benchmark=true;
 for(let i=1;i<days.length;i++){
  const day=days[i],ev=events.get(day),flag=p.flags?.[code]?.[day];
  if(!!flag!==!!ev)return fail(day+' 除息標記待核');
  if(ev){cash+=ev.amount;last=i}
  // Reinvest on the ex-date at the closing price. Keep cash drawdown independent.
  const factor=(closes[i]+(ev?.amount||0))/closes[i-1];
  growth*=factor;
  const level=closes[i]+cash;
  if(level>peak){peak=level;peakIndex=i}
  if(level/peak-1<drawdown){drawdown=level/peak-1;trough=i;from=peakIndex}
  const a=p.taiex?.[days[i-1]],b=p.taiex?.[day];
  if(!pos(a)||!pos(b))benchmark=false;
  else if(b<a){n++;market+=b/a-1;bear+=factor-1}
 }
 const out={...endpoints,cash,yieldPct:cash*100/initial,distributions:events.size,
  total:events.size?(growth-1)*100:endpoints.price,cashReturn:((final+cash)/initial-1)*100,drawdown:drawdown*100,
  peak:days[from],trough:days[trough],fill:events.size?'待核':e.events.some(x=>x.code===code&&x.date===days[0])?'基準日除息，未計':'期內未除息'};
 if(benchmark&&n)Object.assign(out,{n,bear:bear*100/n,market:market*100/n});
 if(last){
  const hit=closes.findIndex((v,i)=>i>=last&&v>=closes[last-1]);
  Object.assign(out,{ex:days[last],target:closes[last-1],amount:events.get(days[last]).amount,
   fill:hit<0?'尚未填息':'已填息',duration:hit<0?null:hit-last+1,hit:days[hit],observed:days.length-last});
 }
 return out;
}
function compare({ids,snapshots,prices,holders,research:e,asOf,span,baseline}){
 const latest=Object.keys(snapshots).filter(d=>valid(d)&&d<=asOf).sort().at(-1);
 const end=latest||asOf,w=weekly(holders,end);
 const calendar=e?.dates||[];
 const sessions=calendar.filter(d=>valid(d)&&d<=end&&d>=e.from&&d<=e.through);
 const choices=sessions.slice(-60,-1).filter(d=>snapshots[d]);
 const recent=choices.includes(baseline)?sessions.slice(sessions.indexOf(baseline)):Number(span)>0?sessions.slice(-Number(span)-1):sessions.slice(-60);
 const days=recent.slice(Math.max(0,recent.length-60));
 const complete=days.length>1&&days.at(-1)===end&&days.every((d,i)=>!i||days[i-1]<d);
 const rows=[...new Set(ids)].map(code=>{
  const f=snapshots[end]?.funds?.[code];
  const verified=complete&&f?.market==='上市'&&days.slice(1).every(d=>
   snapshots[d]?.funds?.[code]?.split!==true&&(!e.eventScope?.[d]||e.eventScope[d].includes(code)));
  const info={code,name:f?.name||'',...participation(code,holders,w)};
  if(!complete||!verified)return {...info,priceNote:f?.market==='上櫃'?'上櫃行情未納入':!f?'當日未收錄':days.length<2?'未滿兩日':'事件尚未核至所選日',fill:'待核',flowNote:'分割或日曆待核'};
  return {...info,...performance(code,days,prices,e,verified),...flows(code,days,snapshots,verified)};
 });
 const count=k=>rows.filter(r=>num(r[k])).length;
 return {rows,end,days,complete,w,choices,base:complete?days[0]:null,
  priced:count('total'),funded:count('flow'),reported:count('change'),
  filled:count('duration'),distributed:rows.filter(r=>r.ex).length,conflicts:rows.filter(r=>num(r.flow)&&r.flowNote).length};
}
const api={compare,weekly};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else g.ETFCross=api;
})(globalThis);
