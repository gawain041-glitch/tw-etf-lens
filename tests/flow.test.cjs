const test=require('node:test'),assert=require('node:assert/strict'),F=require('../js/flow-core.js');
const e=require('../data/research.json');
// Keep deterministic regression cases when the live 60-session archive rolls.
// scripts/verify-current.cjs also reconciles every live snapshot on each update.
const snap=require('./flow-sample.json');
const d=F.prepare(snap,e), real=F.selectRows(d,'issuer'), observation=F.selectRows(d,'snapshot');
const day=(code,mode=real,from='2026-12-22')=>F.period(mode,d.days,from,'2026-12-22').find(x=>x.code===code);
const near=(v,x)=>assert(Math.abs(v-x)<1e-7,v+' != '+x);
test('投信占比採全期相同樣本，兩期均合計百分之百，缺值不視為零',()=>{
 const complete=F.period(real,d.days,'2026-12-22','2026-12-22');
 assert.equal(F.companyShare(complete).base.count,5);
 const missing=real.map(r=>r.code==='00961'&&r.date==='2026-12-22'?{...r,units:null,nav:null,aum:null}:r);
 const p=F.period(missing,d.days,'2026-12-22','2026-12-22'),{base,companies}=F.companyShare(p);
 assert.equal(base.count,4);assert.equal(base.size,5);
 const good=companies.filter(x=>x.count);assert.equal(good.length,2);
 for(const k of ['startPct','endPct','pp'])near(good.reduce((s,x)=>s+x[k],0),k==='pp'?0:100);
 for(const x of companies.filter(x=>!x.count))assert.equal(x.endPct,null);
 const group=F.companyShare(p.filter(x=>x.code==='0056'||x.code==='00919'));
 assert.equal(group.base.count,2);assert.equal(group.companies.length,2);
 near(group.companies.find(c=>c.issuer===p.find(x=>x.code==='00919').issuer).endPct,100*p.find(x=>x.code==='00919').endYi/group.base.endYi);
});
test('資料日與投信值',()=>{
  F.validate(real,d.events);F.validate(observation,d.events);
  const x=day('0050');near(x.flowYi,19000000*90.53/1e8);near(x.aumDeltaYi,(2453179369896-2517025473730)/1e8);
  assert.equal(day('00919').path[0].unitsDelta,6500000);assert.equal(day('00919',observation).path[0].unitsDelta,0);
  assert.equal(day('00961').flowYi,0);assert.equal(day('00961',observation).flowYi,0);
  assert.equal(day('00961',real.filter(r=>r.code!=='00961'||r.date!=='2026-12-21')).flowYi,null);
});
test('累計申贖跨除息日，依前期發行單位與當日淨值獨立驗算',()=>{
 const x=day('00713',real,'2026-12-21');near(x.dividendYi,-1703012000*1.25/1e8);
 near(x.flowYi,(2000000*58.21+500000*57.92)/1e8);
 near(x.flowRate,x.flowYi/x.openYi*100);near(x.aumDeltaYi,x.flowYi+x.dividendYi+x.pnlYi);
 near(day('00961',observation,'2026-12-16').dividendYi,-757011000*.06/1e8)
});
test('全區間逐列對帳，彙總排除不完整樣本',()=>{
 for(const data of [real,observation])for(const date of d.days.slice(1)){
   const p=F.period(data,d.days,date,d.days.at(-1)),r=F.rollup(p);
   if(r.count)near(r.flowYi+r.pnlYi+r.dividendYi,r.aumDeltaYi);
   for(const x of p.filter(x=>x.complete))near(x.aumDeltaYi,x.flowYi+x.pnlYi+x.dividendYi)
 }
 assert.equal(F.rollup([]).flowYi,null);
});
test('不臆測缺日、分割、空值或矛盾單位',()=>{
 const [a,b]=real.filter(x=>x.code==='0056').slice(-2);
 for(const patch of [{split:true},{split:null},{units:null},{change:3},{prevDate:'2026-12-09'},{nav:null}]){
   assert.equal(F.daily(a,{...b,...patch}).flow,null)
 }
 assert.equal(F.daily(a,{...b,dividend:null}).pnl,null);
 assert.equal(day('0056',real.filter(r=>!(r.code==='0056'&&r.date==='2026-12-21')),'2026-12-16').flowYi,null)
});
test('匯入重複、跨幣、錯配、連結格式及無效日均拒絕',()=>{
 const a=real.find(r=>r.code==='0056'&&r.date==='2026-12-22');
 assert.throws(()=>F.validate([a,a],[]));
 for(const patch of [{date:'2026-02-31'},{currency:'USD'},{source:'javascript:x'},{nav:10},{dividend:13},{units:0}])assert.throws(()=>F.validate([{...a,...patch}],[]))
});
test('快照匯出不算投信核對，申贖率不加總',()=>{
 const a=F.period(observation,d.days,'2026-12-22','2026-12-22');
 assert(F.peers(a,'樣本','2026-12-22','2026-12-22','snapshot').rows.every(r=>!r.complete));
 const g=F.rollup(a);near(g.flowRate,100*g.flowYi/g.openYi)
});
