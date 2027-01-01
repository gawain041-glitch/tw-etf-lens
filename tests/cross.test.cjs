'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('../js/cross-core.js');
const dates=['2026-12-23','2026-12-24','2026-12-28','2026-12-29','2026-12-30','2026-12-31'];
const [d0,d1,d2,d3,d4,d5]=dates,code='00961',series=a=>Object.fromEntries(dates.map((d,i)=>[d,a[i]]));
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' vs '+b);
function sample(){
 return {asOf:d5,ids:[code],span:5,
  snapshots:Object.fromEntries(dates.map((day,i)=>[day,{rankingDate:day,funds:{
   [code]:{market:'上市',rankingDate:day,units:1e8+i*1e6,unitChange:1e6,navDate:day,nav:10}}}])),
  prices:{prices:{[code]:series([10,9,9.2,10,11,10])},flags:{[code]:{[d1]:'X'}},taiex:series([100,90,95,98,99,90])},
  holders:{dates:['2026-12-18',d1,d5],counts:{[code]:{'2026-12-18':108,[d1]:100,[d5]:99}}},
  research:{dates,through:d5,from:d0,events:[{code,date:d1,amount:1,amountStatus:'確定'}]}};
}
test('再投入使用除息日收盤，現金累計比較回落，填息依收盤價計日',()=>{
 const r=C.compare(sample()).rows[0];
 close(r.total,100/9);close(r.cashReturn,10);close(r.price,0);close(r.drawdown,-100/12);
 close(r.cash,1);close(r.yieldPct,10);assert.equal(r.distributions,1);
 close(r.bear,-50/11);assert.equal(r.n,2);assert.equal(r.peak,d4);assert.equal(r.trough,d5);
 assert.equal(r.duration,3);assert.equal(r.hit,d3);assert.equal(r.target,10);
 close(r.flow,.5);close(r.rate,5);assert.equal(r.change,-1);close(r.growth,-1);
});
test('歷史截點禁止引用後來的填息、快照與集保週報',()=>{
 const s=sample();s.asOf=d2;
 const {rows:[r],w}=C.compare(s);
 assert.equal(w.latest,d1);assert.equal(r.change,-8);assert.equal(r.fill,'尚未填息');
 assert.equal(r.observed,2);assert.equal(r.duration,null);close(r.flow,.2);
});
test('基準日除息不重計，可指定區間且可處理多次配息',()=>{
 const s=sample();s.baseline=d1;
 const r=C.compare(s).rows[0];assert.equal(r.cash,0);assert.match(r.fill,/基準日/);
 assert.equal(r.yieldPct,0);assert.equal(r.total,r.price);assert.equal(r.distributions,0);
 s.baseline=d0;s.prices.flags[code][d5]='X';
 s.research.events.push({code,date:d5,amount:0.5,amountStatus:'確定'});
 const x=C.compare(s).rows[0];close(x.cash,1.5);assert.equal(x.ex,d5);assert.equal(x.target,11);assert.equal(x.observed,1);
 close(x.cashReturn,15);close(x.yieldPct,15);close(x.total,(10.5/9-1)*100);assert.equal(x.distributions,2);
});
test('來源異常只排除受影響的指標，週資料缺期不推算',()=>{
 const s=sample();delete s.prices.prices[code][d2];
 s.holders.dates.splice(1,1);
 const {rows:[r],priced,funded,reported}=C.compare(s);
 assert.equal(priced,0);assert.equal(funded,1);assert.equal(reported,0);
 assert.equal(r.people,99);assert.match(r.holderNote,/非相鄰週/);assert.equal(r.fill,'待核');
 close(r.price,0);for(const k of ['cash','yieldPct','total','cashReturn'])assert.equal(r[k],undefined);
});
test('分割、日期缺口、上櫃、除息金額或旗標矛盾不可當成零',()=>{
 for(const fix of [s=>s.snapshots[d2].funds[code].split=true,s=>s.research.through=d4,
  s=>s.snapshots[d5].funds[code].market='上櫃',s=>s.research.eventScope={[d2]:[]} ]){
  const s=sample();fix(s);const g=C.compare(s);assert.equal(g.priced,0);assert.equal(g.funded,0);assert.equal(g.reported,1)
 }
 for(const fix of [s=>s.research.events[0].amountStatus='預估',s=>s.prices.flags={},
   s=>s.research.events.push(s.research.events[0]),s=>s.prices.flags[code][d3]='X']){
  const s=sample();fix(s);const g=C.compare(s);assert.equal(g.priced,0);
  assert.equal(g.rows[0].cash,undefined);assert.equal(g.rows[0].yieldPct,undefined);
  assert.equal(g.rows[0].distributions,undefined);
 }
});
test('快照缺期留白，與列報數字矛盾時保留差異日期',()=>{
 const s=sample();s.snapshots[d2].funds[code].unitChange=0;
 const g=C.compare(s);assert.equal(g.conflicts,1);assert.ok(g.rows[0].flowNote.includes(d2));
 delete s.snapshots[d4];const h=C.compare(s);assert.equal(h.funded,0);assert.equal(h.priced,1);
});
test('目前發布資料逐筆對照收盤與集保級距總數，驗算兩檔及填息',()=>{
 const research=require('../data/research.json'),holders=require('../data/holders.json'),prices=require('../data/peer-prices.json');
 const current=require('../data/snapshot.json');if(current.rankingDate!=='2026-12-31')return;
 const snapshots=Object.fromEntries(research.dates.map(d=>[d,require('../data/history/'+d+'.json')]));
 const s={research,holders,prices,snapshots,ids:Object.keys(current.funds),asOf:current.rankingDate,span:10};
 const r=C.compare(s);
 assert.deepEqual([r.priced,r.reported,r.funded],[88,89,82]);
 const a=r.rows.find(x=>x.code==='00905'),b=r.rows.find(x=>x.code==='00912');
 assert.equal(a.change,-96);assert.equal(b.change,8);close(a.total,88/1999*100);
 close(b.flow,.2517);close(a.drawdown,(20.05/21.45-1)*100);
 const all=C.compare({...s,span:0});assert.equal(all.priced,88);assert.equal(all.distributed,27);
 assert.equal(all.rows.find(x=>x.code===code).duration,1);
 const p=C.compare({...s,baseline:'2026-12-15'}).rows.find(x=>x.code===code);
 close(p.price,(12.40/11.28-1)*100);
 close(p.total,((1+.06/11.61)*12.40/11.28-1)*100);
 close(p.cash,.06);close(p.yieldPct,.06/11.28*100);close(p.cashReturn,(12.46/11.28-1)*100);
});
test('未核配息資料不可顯示零，除權或分割標記不明時不可比較價格',()=>{
 const s=sample();delete s.research.events;
 const r=C.compare(s).rows[0];
 assert.equal(r.price,0);assert.equal(r.total,undefined);assert.equal(r.cash,undefined);
 assert.match(r.priceNote,/缺除息/);
 s.prices.flags[code][d1]='除權';
 const x=C.compare(s).rows[0];assert.equal(x.price,undefined);assert.equal(x.yieldPct,undefined);
});

test('績效四欄在網頁、摘要、底稿與 CSV 一致，四欄可排序，未知值排最後',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 const s=sample(),second='0050',missing='00912';
 s.ids.push(second,missing);
 for(const d of dates)s.snapshots[d].funds[second]={...s.snapshots[d].funds[code]};
 s.prices.prices[second]=series([10,10,10,10,10,11]);
 s.holders.sources={};
 const box={querySelector:()=>null,querySelectorAll:()=>[]},events={};
 const document={getElementById:()=>box,addEventListener:(name,fn)=>{events[name]=fn}};
 const window={ETFCross:C,etfResearchReady:s.research};
 const env={location:new URL('https://example.com/'),URL,URLSearchParams,window,document,
   fetch:async url=>({ok:true,json:async()=>url.includes('holders')?s.holders:s.prices})};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../js/cross.js'),'utf8'),env);
 const api=window.ETFCrossUI;
 api.render({ids:s.ids,snapshots:s.snapshots,asOf:d5,focus:code,vs:second});
 await new Promise(resolve=>setImmediate(resolve));
 for(const source of [box.innerHTML,api.summary().join('\n'),api.markdown().join('\n')]){
  for(const text of ['價格報酬','Price Return','含息總報酬','Total Return','配息金額','區間配息率',
   '未再投入','+11.11%','1.00 元','10.00%','期內未除息'])assert.ok(source.includes(text),text);
 }
 assert.match(box.innerHTML,/配息待核/);
 const headers=api.csv(),values=api.csv(code);
 assert.equal(headers.length,values.length);assert.equal(headers.length,api.csv('不存在').length);
 for(const [token,value] of [['Price Return',0],['Total Return',11.1111111],['期間配息金額',1],['區間配息率',10],['未再投入',10]]){
  const i=headers.findIndex(v=>v.includes(token));
  assert.equal(values[i],value,token);assert.equal(api.csv(missing)[i],undefined);
 }
 assert.equal(api.csv(second)[headers.indexOf('期間配息狀態')],'期內未除息');
 for(const k of ['price','total','cash','yieldPct']){
  const click=()=>events.click({target:{closest:()=>({dataset:{perfsort:k},getAttribute:()=>k})}});
  const order=()=>Array.from(box.innerHTML.matchAll(/data-perf="([^"]+)"/g),m=>m[1]);
  const pair=k==='price'?[second,code]:[code,second];
  click();assert.deepEqual(order(),[...pair,missing]);
  click();assert.deepEqual(order(),[...pair.reverse(),missing]);
 }
});
