'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const F=require('../js/flow-core.js'),P=require('../js/payout.js');
const read=p=>JSON.parse(fs.readFileSync(__dirname+'/../data/'+p+'.json','utf8'));
const index=read('history/index'), latest=read('snapshot'), e=read('research'),snapshots={};
assert(index.latest && index.latest===latest.rankingDate && index.latest===index.dates[0].date);
assert.deepEqual(index.dates.map(r=>r.date),[...new Set(index.dates.map(r=>r.date))].sort().reverse());
const trading=e.dates;
assert.deepEqual([...new Set(trading)].sort(),trading);
assert.equal(trading.at(-1),e.through);
for(const info of index.dates){
  const d=info.date;
  assert.match(d,/^\d{4}-\d\d-\d\d$/);
  const s=read('history/'+d),q=s.quotes;
  snapshots[d]=s;
  assert.equal(s.rankingDate,d);
  assert.equal(info.latestHoldingDate,s.latestHoldingDate);
  assert.equal(info.totalFunds,Object.keys(s.funds).length);
  assert.equal(info.completeCount,Object.values(s.funds).filter(f=>f.complete).length);
  assert.equal(s.stats.quotedStocks,Object.keys(q.prices).length);
  assert.equal(q.twseDate,info.twseDate);
  assert.equal(q.tpexDate,info.tpexDate);
  const carried=Object.entries(q.carried||{});
  assert(q.twseDate===d && q.date===d,'上市日期不完整 '+d);
  if(carried.length){
    // TPEx outage: earlier closes are listed apart, each with its own date.
    assert(!q.tpexDate && q.datesMatch===false && !Object.values(q.markets).includes('TPEx'),'沿用收盤價與當日行情混用 '+d);
    for(const [c,[price,when]] of carried)
      assert(Number.isFinite(price)&&price>0&&/^\d{4}-\d\d-\d\d$/.test(when)&&when<d&&!(c in q.prices),d+' 沿用收盤價異常 '+c);
  }else assert(q.tpexDate===d && q.datesMatch===true,'上市櫃日期不完整 '+d);
  for(const [c,v] of Object.entries(q.prices)){
    assert(Number.isFinite(v)&&v>0&&['TWSE','TPEx'].includes(q.markets[c]),d+' '+c);
    assert(Number.isFinite(q.returns[c])!==Boolean(q.excludedReasons[c]),d+' 報酬與排除原因不符 '+c);
  }
}
assert.deepEqual(latest,snapshots[index.latest]);
const archive=F.prepare(snapshots,e);
P.validateEvents(archive.events);
const d=index.latest;
const knownFacts=new Set(e.facts.filter(r=>r.date===d&&!r.calc).map(r=>r.code));
assert.equal(new Set(e.facts.map(r=>r.code+'/'+r.date)).size,e.facts.length,'投信同日公告重複');
const registered=Object.keys(e.issuerFeeds||{}).filter(c=>latest.funds[c]);
assert(registered.length>=4,'缺投信公告來源表');
const missingEvidence=registered.some(c=>!knownFacts.has(c)) ||
  Object.values(e.quote).some(series=>!(series[d]>0));
if(missingEvidence)assert.equal(latest.quality.status,'partial','投信清單或 ETF 收盤價缺資料');
console.log('同日投信公告',registered.filter(c=>knownFacts.has(c)).length,'/',registered.length,'已接來源');
const held=new Set(Object.values(latest.funds).flatMap(f=>f.stocks.map(r=>r[0])));
assert.equal(latest.stats.uniqueStocks,held.size);
assert.equal(latest.stats.totalFunds,Object.keys(latest.funds).length);
const carriedCodes=Object.keys(latest.quotes.carried||{});
assert(carriedCodes.every(c=>held.has(c)));
assert(held.size>0&&latest.stats.quotedStocks+carriedCodes.length>=held.size*.95);
assert.deepEqual(new Set(Object.values(latest.quotes.markets)),new Set(carriedCodes.length?['TWSE']:['TWSE','TPEx']));
for(const c of Object.keys(latest.quotes.prices))assert(held.has(c));
const missing=new Set(Object.values(latest.funds).flatMap(f=>f.stocks.filter(r=>!latest.quotes.prices[r[0]]).map(r=>r[0])));
assert.equal(latest.quality.date,d);
assert.deepEqual(latest.quality.missing,[...missing].sort());
assert(['partial','complete'].includes(latest.quality.status));
assert.equal(latest.quality.status==='partial', latest.quality.warnings.length>0);
if(missing.size||carriedCodes.length||e.through!==d||Object.values(latest.funds).some(f=>f.date!==d||!f.complete))assert.equal(latest.quality.status,'partial');
for(const mode of ['issuer','snapshot']){
  const rows=F.selectRows(archive,mode);
  F.validate(rows,archive.events);
  const p=F.period(rows,archive.days,d,d);
  for(const item of p.filter(r=>r.complete)){
    assert(Math.abs(item.aumDeltaYi-item.flowYi-item.dividendYi-item.pnlYi)<1e-6);
    if(mode==='issuer')assert(item.path.every(t=>t.a.level==='投信核對'&&t.b.level==='投信核對'));
  }
  console.log(d,mode,p.filter(r=>r.complete).length,'/',p.length);
}
console.log('檔案一致',index.dates.length,'日，最新收盤',latest.stats.quotedStocks,'/',latest.stats.uniqueStocks, latest.quality.status);
for (const warning of latest.quality.warnings) console.log('待核',String(warning).replace(/[\r\n]/g,' '));
