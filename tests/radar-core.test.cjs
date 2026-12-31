'use strict';
const test=require('node:test'), assert=require('node:assert/strict'),R=require('../js/radar-core.js');
const stock=(i,w,q=100)=>[String(1000+i),'公司'+i,w,q];
const f=(code,date,leading=9)=>({code,date,complete:true,stocks:[stock(0,leading),...Array.from({length:10},(_,i)=>stock(i+1,8)),stock(11,0,1000)]});
const d='2026-12-30',y='2026-12-29',x='2026-12-28';
const snap=(rankingDate,at)=>({rankingDate,funds:Object.fromEntries(['0050','00905','00961'].map((c,i)=>[c,f(c,at,i+9)]))});
const history={[d]:snap(d,y),[y]:snap(y,y),[x]:snap(x,x)};
test('四至六碼、主動式、正反向與英數相鄰字串分開辨識',()=>{
 assert.deepEqual(R.codes('0050、００５６與0050L 對照 00905 00981A、009816 0050 1005000 006208'),['0050','0056','0050L','00905','00981A','009816','006208']);
 assert(!R.codes('0050L、0050R、00500').includes('0050'));
});
const u=R.universe(history,d);
test('比照實際持股日，跳過重複快照並保留各檔原始日期',()=>{
 const a=R.compare(u,['00961','00961','0050','00905']);
 assert.equal(a.date,y);assert.equal(a.prev,x);assert.equal(a.rows[0].key,d);
 assert.equal(a.rows[0].ten,83);assert.equal(a.rows[0].delta,0);assert.equal(a.median,82);
 assert.equal(a.rows[0].rank,1);assert.equal(a.valid.length,3);
 assert.equal(R.median([74.01,68.69,65.78,71.64]),70.165);
 assert.equal(R.median([]),null);
});
test('缺值不參與排名，只有同日才能比較，樣本不自行消失',()=>{
 const h=structuredClone(history);
 h[d].funds['0050'].date=d;
 h[d].funds['00961'].date=d;
 const a=R.compare(R.universe(h,d),['0050','00905','00961','00000'],[],[],d);
 assert.equal(a.valid.length,2);assert.equal(a.rows.length,4);assert.equal(a.median,82);
 assert.equal(a.rows[1].rank,undefined);assert.equal(a.rows[1].problem,'當日無持股');
 assert.equal(R.pair(a.rows[1],a.rows[2]),null);
 assert.equal(R.pair(a.rows[0],{...a.rows[2],date:y}),null);
 assert.equal(R.pair(a.rows[0],a.rows[0]),null);
});
test('排除權重異常、代號重複、筆數不足及原始持股待核',()=>{
 for(const bad of [null,-1,NaN,102,undefined]){const row=f('0050',y);row.stocks[0][2]=bad;assert(R.inspect(row).problem)}
 const row=f('0050',y);row.stocks.push(row.stocks[0]);assert(R.inspect(row).problem);
 assert(R.inspect({...f('0050',y),complete:false}).problem);
 assert(R.inspect({...f('0050',y),stocks:[stock(1,100)]}).problem);
});
test('現股重疊按較小權重計，持有正股數且顯示 0% 仍列共同持股',()=>{
 const a=R.compare(u,['0050','00961']);const r=R.pair(...a.rows);
 assert.equal(r.count,12);assert.equal(r.overlap,89);
 assert.equal(r.common.at(-1)[2],0);
});
test('標題明確代號與持股關聯分開，日期、來源、網址和公司去重',()=>{
 const story={date:d,channel:'news',source:'報社',title:'００９０５、00905 與 009050 台積電台積電 0050L 0050A',url:'https://example.org/a'};
 const items=R.articles([story,story,{...story,date:y,url:'https://example.org/b'},{...story,url:'javascript:alert(1)'}],d,d);
 assert.equal(items.length,1);assert.deepEqual(R.companies(items),['2330']);assert.equal(R.articles(items,y,d,'social').length,0);
 const a=R.compare(u,['0050','00905'],items,['1000','1000']);
 assert.equal(a.rows[0].direct,0);assert.equal(a.rows[1].direct,1);assert.equal(a.rows[1].exposure,10);
 assert.equal(R.compare(u,['0050'],items,['2330']).rows[0].exposure,null);
 assert.equal(R.classify(items).find(x=>x.id==='factor').items.length,1);
});
test('實際快照可重算每組前十大與重疊率，並核對存檔資料來源',()=>{
 const live=require('../data/snapshot.json');
 const ar=R.universe({[live.rankingDate]:live},live.rankingDate);
 const news=require('../data/radar.json');assert(R.valid(news.asOf));
 for(const row of news.items){assert(R.link(row.url));assert(R.valid(row.date)&&row.date<=news.asOf)}
 for(const k of ['yield','factor','large','tech','chips','active','esg']){
  const cohort=R.compare(ar,R.groups[k][1].split(' '));
  for(const r of cohort.valid){
   const ten=[...r.f.stocks].sort((x,y)=>y[2]-x[2]).slice(0,10).reduce((n,x)=>n+x[2],0);
   assert(Math.abs(r.ten-ten)<1e-6);
  }
  if(cohort.valid.length>=2){
   const [a,b]=cohort.valid;
   const expected=b.f.stocks.reduce((n,[id,,w])=>n+Math.min(w,a.f.stocks.find(x=>x[0]===id)?.[2]??0),0);
   assert(Math.abs(R.pair(a,b).overlap-expected)<1e-6);
  }
 }
});
