const {test} = require("node:test");
const assert = require("node:assert/strict");
const {summarize} = require("../js/issuer-core.js");

const day = "2026-12-31", prev = "2026-12-30";
const fund = (date, code, extra = {}) => ({
  code, issuer: "甲投信", market: "上市", strategy: "被動式",
  rankingDate: date, navDate: date, nav: 20, units: 100000000,
  aumBasis: "當日單位數×預估淨值 (" + date + ")", ...extra
});
const snap = (rankingDate, ...funds) => ({
  rankingDate, rawFunds: Object.fromEntries(funds.map(f => [f.code, f]))
});

test("取未經公告覆蓋的單位數乘當日淨值，單位增減有出入則依兩日差額估算", () => {
  const s = snap(day, fund(day,"0056",{unitChange: -100, units:120000000, aumYi:42}));
  const p = snap(prev, fund(prev,"0056",{nav:18}));
  const t = summarize(s,p);
  assert.equal(t.total,24);
  assert.equal(t.issuers[0].aumDeltaYi,6);
  assert.equal(t.issuers[0].netFlowYi,4);
  assert.deepEqual(t.mismatches,["0056"]);
  assert.equal(t.unchecked,1);
  assert.equal(t.issuers[0].marketSharePct,100);
});

test("投信公告與原始估算獨立，日期可核的乘積不得冒充公告", async () => {
  const {normalizeSnapshot} = await import("../js/analytics.js");
  const raw = {"0056":fund(day,"0056"), "0050":fund(day,"0050",{unitsDate:day})};
  const s = normalizeSnapshot({rankingDate:day, funds:raw}, {
    dates:[prev,day], from:prev, through:day,
    facts:[{code:"0056",date:day,units:200000000,nav:30,aum:6000000000,source:"https://example.org/issuer"}]
  });
  assert.equal(s.rawFunds["0056"].units,100000000);
  assert.equal(s.funds["0056"].units,200000000);
  assert.equal(summarize(s).total,40);
  const t = summarize(s,null,"official");
  assert.equal(t.total,60);
  assert.equal(t.count,2);
  assert.equal(t.usable,1);
  assert.deepEqual(t.issuers[0].topFunds,["0056"]);
  assert.equal(t.issuers[0].netFlowYi,null);
  assert.equal(t.issuers[0].aumDeltaYi,null);
});

test("單位數或淨值跨日、單位日期缺證、零淨值與錯誤代號均不列入分母", () => {
  const s = snap(day, fund(day,"0056",{unitsDate:prev}),fund(day,"0050",{navDate:prev}),
    fund(day,"00713",{aumBasis:null}),fund(day,"00878",{nav:0}),fund(day,"00919"));
  s.rawFunds["00919"].code = "00929";
  const t = summarize(s);
  assert.equal(t.count,5);
  assert.equal(t.usable,0);
  assert.equal([...t.excluded.values()].flat().length,5);
  assert.equal(t.issuers[0].marketSharePct,null);
  assert.equal(t.issuers[0].totalAumYi,null);
});

test("同投信等量換股仍須停算日增減，其他投信零申贖照列", () => {
  const s = snap(day,fund(day,"0056"),fund(day,"00713",{issuer:"乙投信"}));
  const p = snap(prev,fund(prev,"0050"),fund(prev,"00713",{issuer:"乙投信"}));
  const t = summarize(s,p);
  assert.deepEqual(t.changed,["甲投信"]);
  assert.equal(t.issuers[0].netFlowYi,null);
  assert.equal(t.issuers[0].aumDeltaYi,null);
  assert.equal(t.issuers[1].netFlowYi,0);
  assert.equal(t.issuers[1].aumDeltaYi,0);
  assert.equal(t.issuers[1].marketSharePct,50);
});

test("缺交易日不跨日計算，日曆可證實連假後相鄰交易日，分割則停估流量", () => {
  const d1 = "2026-12-24", d2 = "2026-12-28";
  const s = snap(d2,fund(d2,"0056",{split:true}),fund(d2,"0050"));
  const p = snap(d1,fund(d1,"0056"),fund(d1,"0050"));
  assert.equal(summarize(s,p).comparableDay,false);
  s.issuerContext = {sessions:[d1,d2],splitScope:["0050"]};
  const t = summarize(s,p);
  assert.equal(t.comparableDay,true);
  assert.equal(t.unchecked,0);
  assert.equal(t.issuers[0].netFlowYi,null);
  assert.deepEqual(t.splits,["0056"]);
});

test("小數保留到加總後再顯示，排除有缺值的商品", () => {
  const s = snap(day, fund(day,"0050",{units:10000,nav:46}),
    fund(day,"0056",{units:10000,nav:44}),fund(day,"00713",{units:0}));
  const t = summarize(s);
  assert.ok(Math.abs(t.total - 0.009) < 1e-12);
  assert.equal(t.usable,2);
  assert.equal(t.issuers[0].collectedCount,3);
});

test("總覽可由歷史網址回到最新快照，切換公告與估算不改動個檔榜單",async () => {
  const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
  const read = file => fs.readFileSync(path.join(__dirname,"..",file),"utf8");
  const nodes = new Map([...read("index.html").matchAll(/\bid="([\w-]+)"/g)].map(([,id]) => [id,{
    id, value:"", innerHTML:"", textContent:"", style:{}, dataset:{},
    addEventListener(event, fn){ this[event] = fn; }, setAttribute(k,v){ this[k] = v; },
    classList:{add(){},remove(){},toggle(){}}, querySelectorAll(){return [];}
  }]));
  const document = {body:{addEventListener(){},classList:{toggle(){}}},
    getElementById:id => nodes.get(id), querySelectorAll:() => []};
  const index = JSON.parse(read("data/history/index.json"));
  const location = new URL("https://example.org/?view=universe&d=" + index.dates[1].date);
  const window = {location, ETFIssuer:require("../js/issuer-core.js"), etfResearchReady:JSON.parse(read("data/research.json")),
    history:{replaceState(a,b,url){location.href = url;}}};
  const requests = [];
  const fetch = async url => {
    requests.push(url);
    return {ok:true,json:async () => JSON.parse(read(url.split("?")[0]))};
  };
  const env = {document, window, location, fetch, URL, URLSearchParams,
    localStorage:{getItem(){return null;},setItem(){}}, setTimeout(){},clearTimeout(){},console};
  Object.assign(env,await import("../js/analytics.js"));
  const app = read("js/app.js").replace(/^import\s*\{[\s\S]+?from "\.\/analytics\.js";/,"");
  await vm.runInNewContext(app,env,{timeout:3000});
  const $ = document.getElementById;
  assert.ok($("issuerShareMeta").textContent.includes(index.dates[1].date), $("coverageText").textContent);
  assert.ok($("universeBody").innerHTML.includes("data-add-and-jump"), $("coverageText").textContent);
  await $("reloadSnapshotBtn").click();
  assert.equal(location.search,"?view=universe");
  assert.ok(requests.some(x => x.startsWith("./data/snapshot.json?t=")));
  assert.equal($("snapshotDateSelect").value,"latest");
  assert.ok($("issuerShareMeta").textContent.includes(index.latest), $("toast").textContent);
  const table = $("universeBody").innerHTML;
  $("issuerOfficialMode").click();
  assert.match($("issuerShareMeta").textContent,/投信公告/);
  assert.equal(location.search,"?view=universe&mode=official");
  assert.match($("issuerEvidenceBody").innerHTML,/data-issuer-code="00961"/);
  if(index.latest==="2026-12-31"){
    assert.match($("issuerEvidenceBody").innerHTML,/shares\/162\?date=20261231/);
    assert.match($("issuerEvidenceBody").innerHTML,/-1,500,000/);
    assert.match($("issuerEvidenceBody").innerHTML,/-4,500,000/);
  }
  assert.equal($("universeBody").innerHTML,table);
  $("issuerSnapshotMode").click();
  assert.match($("issuerShareMeta").textContent,/快照估算/);
  assert.equal($("issuerSnapshotMode")["aria-pressed"],"true");
});

test("七個日曆天跨休市，以基準日收盤起算，逐日累計不把規模變化當作流量",()=>{
  const {period}=require("../js/issuer-core.js");
  const dates=["2026-12-24","2026-12-28","2026-12-29","2026-12-30","2026-12-31"];
  const code="00961",issuer="富蘭克林華美投信";
  const records=dates.map((date,i)=>({code,date,units:[1e8,1.1e8,1e8,1e8,1e8][i],nav:10+i,
    aum:[1e8,1.1e8,1e8,1e8,1e8][i]*(10+i),source:"https://example.org/"+date}));
  const latest={rankingDate:dates.at(-1),funds:{[code]:{issuer,market:"上市"}},
    issuerContext:{sessions:dates,records,from:dates[0],through:dates.at(-1)}};
  const groups=[{issuer,topFunds:[code],totalAumYi:14}];
  const run=()=>period(latest,{},"official",7,groups);
  const r=run();
  assert.deepEqual(r.days,dates);assert.equal(r.count,1);assert.equal(r.issuers[0].aumDeltaYi,4);
  assert(Math.abs(r.issuers[0].netFlowYi+.1)<1e-8);
  records[2].change=5;
  assert.equal(run().issuers[0].netFlowYi,null);
  records.splice(2,1);
  assert.equal(run().count,0);
  assert.equal(run().issuers[0].aumDeltaYi,null);
  assert(!period(latest,{},"official",90,groups).complete);
});

test("富蘭克林華美兩檔的公告單位差與原始快照分開，區間值按逐日原始數字重算",async()=>{
  const {normalizeSnapshot}=await import("../js/analytics.js");
  const {disclosures,period}=require("../js/issuer-core.js");
  const latest=require("../data/snapshot.json");
  if(latest.rankingDate!=="2026-12-31")return;
  const e=require("../data/research.json");
  const s=normalizeSnapshot(latest,e),p=normalizeSnapshot(require("../data/history/2026-12-30.json"),e);
  const r=disclosures(s,p).rows.find(x=>x.code==="00961");
  assert.equal(r.change,-1500000);assert.equal(r.rawDelta,-4500000);
  assert.equal(r.flow,-.18645);
  const groups=summarize(s,p,"official").issuers;
  for(const [span,base] of [[7,"2026-12-24"],[30,"2026-12-01"],[90,"2026-10-02"]]){
    const result=period(s,{},"official",span,groups);
    assert.equal(result.days[0],base);
    const group=result.issuers.find(x=>x.issuer==="富蘭克林華美投信");
    assert.equal(group.paired,2);
    let cash=0;
    for(const code of ["00905","00961"]){
      const rows=e.facts.filter(x=>x.code===code&&x.date>=base).sort((a,b)=>a.date.localeCompare(b.date));
      assert.deepEqual(rows.map(r=>r.date),result.days);
      for(let i=1;i<rows.length;i++)cash+=(rows[i].units-rows[i-1].units)*rows[i].nav;
    }
    assert(Math.abs(cash/1e8-group.netFlowYi)<1e-7);
  }
});
