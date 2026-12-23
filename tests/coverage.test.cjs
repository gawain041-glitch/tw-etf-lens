'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const F=require('../js/flow-core.js');
const date='2026-12-23', old='2026-12-22';
const positions=[{id:'00961',amount:100}];
test('競品規模與資金流用同日投信公告，保留快照，不補猜缺值',async()=>{
 const {normalizeSnapshot}=await import('../js/analytics.js');
 const row={date,code:'00919',units:21689635000,nav:25.92,change:500000,aum:562245700832,source:'https://www.capitalfund.com.tw/etf/product/detail/195/buyback'};
 const s={rankingDate:date,funds:{'00919':{code:'00919',units:21689135000,aumYi:5621.82,unitChange:6500000}}};
 const normalize=(...facts)=>normalizeSnapshot(s,{facts}).funds['00919'];
 assert.equal(normalize(row).units,21689635000);
 assert.equal(normalize(row).aumYi,562245700832/1e8);
 assert.equal(normalize(row).netFlowYi,.1296);
 assert.equal(s.funds['00919'].unitChange,6500000);
 assert.equal(normalize({...row,change:undefined}).netFlowYi,null);
 for(const x of [normalize(row,row),normalize({...row,date:old}),normalize({...row,calc:true}),normalize({...row,nav:24})]){
   assert.equal(x.aumYi,null);
   assert.equal(x.netFlowYi,null);
 }
});
const fresh=()=>({date,twseDate:date,tpexDate:date,markets:{'2330':'TWSE','3260':'TPEx'},prices:{'2330':100,'3260':50},returns:{'2330':1,'3260':-2}});
const funds=()=>({'00961':{code:'00961',name:'測試',date,complete:true,market:'上市',stocks:[['2330','甲',80,100],['3260','乙',20,100]]}});
test('價格貢獻只在資料齊全時加總，0% 漲跌保留，缺值或除權息絕不補零',async()=>{
 const {analyzePortfolio}=await import('../js/analytics.js');
 const calc=(q,f=funds())=>analyzePortfolio(positions,f,q);
 assert.equal(calc(fresh()).totalReturnImpact,.4);
 assert.equal(calc({...fresh(),returns:{'2330':0,'3260':0}}).totalReturnImpact,0);
 for(const patch of [{returns:{'2330':1,'3260':null}},{prices:{'2330':100}},{tpexDate:old},{tpexDate:''},{excludedReasons:{'3260':'除權息'}}]){
   const a=calc({...fresh(),...patch});
   assert.equal(a.totalReturnImpact,null);
   assert.equal(a.excludedHoldings.length,1);
   assert.equal(a.excludedWeightSum,20);
   assert.equal(a.stockHoldings.find(r=>r.ticker==='2330').impact,.8);
 }
 const f=funds();f['00961'].complete=false;
 assert.equal(calc(fresh(),f).totalReturnImpact,null);
 f['00961'].date=old;
 const late=calc(fresh(),f);
 assert.equal(late.totalReturnImpact,null);
 assert.equal(late.stockHoldings[0].returnPct,1);
 assert.equal(late.stockHoldings[0].impact,null);
});
test('以合成行情模擬 00961 部分上櫃缺值，市場別可用歷史資料標示，價格不可沿用',async()=>{
 const {analyzePortfolio}=await import('../js/analytics.js');
 const s=funds(); s['00961'].date=old;
 s['00961'].stocks=[['2330','甲',82.17,1],['3260','乙',8.36,1],['8299','丙',5.42,1],['3293','丁',2.76,1]];
 const q={date,twseDate:date,tpexDate:'',markets:{'2330':'TWSE'},returns:{'2330':1},prices:{'2330':100}};
 const opts={marketReference:{date:old,markets:{'3260':'TPEx','8299':'TPEx','3293':'TPEx'}}};
 const a=analyzePortfolio(positions,s,q,opts);
 assert.equal(a.totalReturnImpact,null);
 assert.equal(a.quoteGapCount,3);
 assert.equal(a.quoteGapWeight.toFixed(2),'16.54');
 assert.equal(a.excludedWeightSum.toFixed(2),'98.71');
 assert.deepEqual(a.excludedHoldings.filter(x=>x.quoteGap).map(x=>x.ticker),['3260','8299','3293']);
 assert(a.excludedHoldings.filter(x=>x.quoteGap).every(x=>x.marketLabel==='上櫃'));
 assert.equal(a.stockHoldings.filter(x=>Number.isFinite(x.returnPct)).length,1);
 assert.equal(a.excludedHoldings.length,4);
});
test('上櫃停擺時另列最近收盤價並標明日期，不計入漲跌、貢獻與估值',async()=>{
 const {analyzePortfolio,normalizeSnapshot,reverseLookupStock}=await import('../js/analytics.js');
 const q={date,twseDate:date,tpexDate:'',markets:{'2330':'TWSE'},returns:{'2330':1},prices:{'2330':100},carried:{'3260':[48.5,old]}};
 const a=analyzePortfolio(positions,funds(),q,{marketReference:{date:old,markets:{'3260':'TPEx'}}});
 const row=a.stockHoldings.find(r=>r.ticker==='3260');
 assert.deepEqual([row.price,row.returnPct,row.impact,row.quoteDate,row.marketLabel,row.marketReferenceDate],[null,null,null,'','上櫃','']);
 assert.deepEqual([row.carriedPrice,row.carriedDate],[48.5,old]);
 assert.equal(row.excludeReason,'缺當日行情，沿用 '+old+' 收盤價 48.5');
 assert.equal(a.totalReturnImpact,null);
 assert.equal(a.quoteGapWeight,20);
 const s=normalizeSnapshot({rankingDate:date,funds:funds(),quotes:q,stats:{}},{facts:[]});
 assert.deepEqual(s.funds['00961'].prices,{'2330':100});
 assert.equal(reverseLookupStock('3260',s.funds)[0].holders[0].holdingValueYi,null);
});
test('研究核對日、行情日及持股日分開，逐日來源優先，缺資料仍為待核',()=>{
 const f=funds();f['00961'].date=old;
 const s={[date]:{rankingDate:date,funds:f,quotes:{twseDate:date,tpexDate:''}}};
 const e={facts:[],events:[],dates:[old],from:old,through:old,quote:{'00961':{[date]:50}},quoteSources:{'00961':{[date]:'https://example.org/prices'}}};
 const d=F.prepare(s,e);
 const label=F.coverageText(d.status);
 for(const text of ['快照 '+date,'持股日 '+old+'（已過期）','上市行情 '+date,'上櫃行情 缺資料','核對至 '+old+'（已過期）'])assert(label.includes(text),label);
 assert.equal(d.rows[0].closeSource,'https://example.org/prices');
 assert.equal(d.rows[0].split,null);
 assert.equal(d.rows[0].dividend,null);
});

test('模擬前端載入、個股明細及 CSV。持股日和行情日分開，缺價不顯示合計',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
 const nodes=new Map([...read('index.html').matchAll(/\bid="([\w-]+)"/g)].map(([,id])=>[id,{
   id,innerHTML:'',textContent:'',value:'',style:{},dataset:{},classList:{add(){},remove(){},toggle(){}},
   addEventListener(){},setAttribute(){},querySelectorAll(){return []}
 }]));
 let download;
 const document={body:{addEventListener(){},classList:{toggle(){}}},getElementById:id=>nodes.get(id),
   querySelectorAll:()=>[],createElement:()=>({click(){}})};
 const loc={search:'?p=00961:100'};
 const f=funds();f['00961'].date=old;
 const data={[date]:{funds:f,rankingDate:date,latestHoldingDate:old,stats:{totalFunds:1},
   quotes:{date,twseDate:date,tpexDate:'',markets:{'2330':'TWSE'},returns:{'2330':1},prices:{'2330':100}}},
   [old]:{funds:f,rankingDate:old,latestHoldingDate:old,stats:{totalFunds:1},quotes:{...fresh(),twseDate:old,tpexDate:old,date:old}}};
 const index={latest:date,dates:[{date},{date:old,twseDate:old,tpexDate:old}]};
 const env={window:{location:loc,ETF_ARCHIVE:{index,snapshots:data}},document,location:loc,URLSearchParams,Blob,
   URL:{createObjectURL(blob){download=blob},revokeObjectURL(){}},setTimeout(){},clearTimeout(){},console,
   localStorage:{getItem(){return null},setItem(){}}};
 Object.assign(env,await import('../js/analytics.js'));
 const script=read('js/app.js').replace(/^import\s*\{[\s\S]+?from "\.\/analytics\.js";/,'');
 await vm.runInNewContext(script,env,{timeout:3000});
 const meta=nodes.get('holdingsMeta').innerHTML;
 for(const part of ['00961 持股日 '+old,'上市行情 '+date,'上櫃行情 缺資料','暫不加總','上櫃 1 檔（20.00%）','3260']) {
   assert(meta.includes(part),nodes.get('coverageText').textContent+' / '+meta);
 }
 vm.runInNewContext('exportAnalysisCsv()',env);
 const csv=await download.text();
 assert.match(csv,/持股基準日,市場別參考日/);
 assert.match(csv,/3260[^\n]*缺當日行情[^\n]*2026-12-22,2026-12-22/);
 data[date].quotes.carried={'3260':[48.5,old]};
 await vm.runInNewContext(script,{...env},{timeout:3000});
 assert(nodes.get('universeMeta').textContent.includes('上櫃行情 當日未取得，沿用 '+old+' 收盤價'),nodes.get('universeMeta').textContent);
 assert(nodes.get('holdingsMeta').innerHTML.includes('沿用的收盤價只供查閱，不計入漲跌與價格貢獻'));
 assert(nodes.get('holdingsBody').innerHTML.includes('沿用 '+old+' 收盤價 48.5'),nodes.get('holdingsBody').innerHTML);
});
