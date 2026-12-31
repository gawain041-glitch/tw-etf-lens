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
test('以現金累計比較回落，除息本身不造成回落，填息依收盤價計日',()=>{
 const r=C.compare(sample()).rows[0];
 close(r.total,10);close(r.price,0);close(r.drawdown,-100/12);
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
 s.baseline=d0;s.prices.flags[code][d5]='X';
 s.research.events.push({code,date:d5,amount:0.5,amountStatus:'確定'});
 const x=C.compare(s).rows[0];close(x.cash,1.5);assert.equal(x.ex,d5);assert.equal(x.target,11);assert.equal(x.observed,1);
});
test('來源異常只排除受影響的指標，週資料缺期不推算',()=>{
 const s=sample();delete s.prices.prices[code][d2];
 s.holders.dates.splice(1,1);
 const {rows:[r],priced,funded,reported}=C.compare(s);
 assert.equal(priced,0);assert.equal(funded,1);assert.equal(reported,0);
 assert.equal(r.people,99);assert.match(r.holderNote,/非相鄰週/);assert.equal(r.fill,'待核');
});
test('分割、日期缺口、上櫃、除息金額或旗標矛盾不可當成零',()=>{
 for(const fix of [s=>s.snapshots[d2].funds[code].split=true,s=>s.research.through=d4,
  s=>s.snapshots[d5].funds[code].market='上櫃',s=>s.research.eventScope={[d2]:[]} ]){
  const s=sample();fix(s);const g=C.compare(s);assert.equal(g.priced,0);assert.equal(g.funded,0);assert.equal(g.reported,1)
 }
 for(const fix of [s=>s.research.events[0].amountStatus='預估',s=>s.prices.flags={},
   s=>s.research.events.push(s.research.events[0]),s=>s.prices.flags[code][d3]='X']){
  const s=sample();fix(s);assert.equal(C.compare(s).priced,0)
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
});
