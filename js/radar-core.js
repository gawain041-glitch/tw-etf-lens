(function(root){
'use strict';
const groups={
 large:['大型股與大盤','0050 006208 009816 00922 006203 006204 0057','台灣大型股及大盤指數選樣。追蹤標的與權重限制各異。'],
 yield:['高股息','0056 00878 00919 00713 00918 00940 00939 00961','台股被動高息策略選樣，含低波、價值、動能與永續篩選。'],
 factor:['因子選股','00905 00912 00938 009803','以多因子、智慧選股或市值動能選樣。各指數的因子設計不同。'],
 tech:['科技與 AI','0052 0053 00881 00935 00952 00947','科技、通訊、創新及 AI 主題選樣。'],
 chips:['半導體','00891 00892 00904 00913 00927','半導體與晶圓製造指數選樣，含收益策略。'],
 active:['主動台股','00981A 00982A 00980A 00991A 00992A 00985A','台股主動式 ETF 選樣，含科技與大型股策略。'],
 esg:['永續與治理','00692 00850 00888 00923 009809','公司治理、永續與低碳指數選樣。'],
 all:['所有收錄商品','','不同策略並列，只供查找，不作同類優劣判斷。'],
 custom:['自訂樣本','','請記錄選樣理由，留意策略與追蹤指數差異。']
};
const topics=[
 ['large','市值型與大盤','large',/臺灣50|台灣50|台50|臺50|市值型|大盤|大型股|權值股|定期定額|台積電|臺積電/,'同樣布局台股，最大持股與前十大合計差多少？','核對追蹤指數與權重上限。集中度無法直接說明報酬或風險。'],
 ['yield','高股息與配息','yield',/高息|高股息|低波|配息|填息|除息|股利|月配|季配|殖利率/,'同樣訴求收益，哪幾檔持股最接近？','確認除息日、實配金額與收益組成。持股重疊無法推論填息速度。'],
 ['factor','選股因子與換股','factor',/因子|選股|調整|換股|成分股|再平衡|動能|等權重|SMART/i,'不同選股規則如何反映在重倉股？','核對指數編製規則與調整生效日。權重變化可能來自價格波動。'],
 ['tech','科技與 AI 供應鏈','tech',/AI|人工智慧|伺服器|資料中心|科技|機器人|輝達|黃仁勳|散熱|電源/i,'同一則產業消息，哪些 ETF 持有標題提到的公司？','核對公司公告及業務比重。持有相關公司不等於全部營收來自 AI。'],
 ['chips','半導體與晶圓製造','chips',/晶圓|半導體|台積電|臺積電|先進製程|記憶體|封裝|晶片/,'半導體主題是否集中在同一家企業？','核對公司代號及持股日。單一公司比重不代表整體產業曝險。'],
 ['active','主動式 ETF','active',/主動式|主動型|經理人|主動.{0,8}ETF|00\d{3}A(?![A-Z0-9])/i,'主動式 ETF 的核心持股有多相似？','留意申贖、股價與持股揭露時點。權重變化無法單獨證明經理人加減碼。'],
 ['esg','永續與公司治理','esg',/永續|ESG|低碳|綠能|淨零|公司治理/i,'永續篩選之後，持股集中度有何差異？','核對各指數適用的 ESG 評分、排除及加權方式。'],
 ['flows','規模與資金動向','large',/申購|申贖|贖回|規模|吸金|資金|受益人|淨流|買超|賣超/,'新聞點名的商品，其持股是否高度重複？','另至規模與申贖核對單位變化及淨值。規模成長不等於淨申購。'],
 ['all','全部 ETF 線索','large',/./,'從報導中的商品或公司檢視持股差異。','標題可能涉及不同市場，引用前請核對原文。']
].map(([id,label,group,re,question,check])=>({id,label,group,re,question,check}));
const issuers={2330:['台積電','台積','TSMC'],2317:['鴻海'],2454:['聯發科'],2308:['台達電'],2382:['廣達'],3231:['緯創'],6669:['緯穎'],2303:['聯電'],3711:['日月光投控','日月光'],3034:['聯詠'],2357:['華碩'],3260:['威剛'],2408:['南亞科'],2344:['華邦電'],8299:['群聯'],2881:['富邦金'],2882:['國泰金'],2891:['中信金'],2301:['光寶科'],3017:['奇鋐'],3324:['雙鴻'],3037:['欣興'],2327:['國巨'],2376:['技嘉'],3443:['創意'],3661:['世芯'],6488:['環球晶'],2345:['智邦'],2379:['瑞昱']};
const norm=t=>String(t??'').normalize('NFKC').replace(/臺/g,'台').toUpperCase();
const valid=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const offset=(d,n)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
function link(s){
 try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password?u.href:''}catch{return ''}
}
function codes(text){return [...new Set(norm(text).match(/(?<![A-Z0-9])00\d{3}(?:\d|[A-Z])?(?![A-Z0-9])/g)||[])]}
function articles(items,start,end,channel='all',word=''){
 const seen=new Set();
 return items.filter(x=>{
  if(!x||!valid(x.date)||x.date<start||x.date>end||!link(x.url)||seen.has(x.url)||!x.title||
    !['news','social'].includes(x.channel)||(channel!=='all'&&channel!==x.channel)||!norm(x.title).includes(norm(word).trim()))return false;
  seen.add(x.url);return true;
 }).map(x=>({...x,codes:codes(x.title)})).sort((a,b)=>b.date.localeCompare(a.date));
}
function classify(items){
 return topics.map(t=>{
  const members=(t.id===t.group?groups[t.group][1].split(' '):[]);
  const found=items.filter(a=>t.re.test(norm(a.title))||a.codes.some(c=>members.includes(c)));
  return {...t,items:found,breadth:new Set(found.map(x=>x.source)).size};
 });
}
function companies(items){
 const found=new Map();
 for(const {title} of items){
  const text=norm(title);
  for(const [c,names] of Object.entries(issuers))if(names.some(n=>text.includes(n)))found.set(c,(found.get(c)||0)+1);
 }
 return [...found.keys()].sort((a,b)=>found.get(b)-found.get(a));
}
const round=x=>Math.round((x+1e-9)*1e4)/1e4;
const sum=xs=>round(xs.reduce((v,r)=>v+r[2],0));
const median=xs=>{
 const a=xs.filter(Number.isFinite).sort((a,b)=>a-b),n=a.length;
 return n?round((a[(n-1)>>1]+a[n>>1])/2):null;
};
function inspect(f){
 if(!Array.isArray(f?.stocks)||!f.stocks.length)return {problem:'無持股明細'};
 const seen=new Set(),stocks=[];
 for(const r of f.stocks){
  if(!Array.isArray(r)||!r[0]||seen.has(r[0])||!Number.isFinite(r[2])||r[2]<0||r[2]>100)return {problem:'代號或權重待核'};
  seen.add(r[0]);
  if(r[2]>0||Number.isFinite(r[3])&&r[3]>0)stocks.push(r);
 }
 stocks.sort((a,b)=>b[2]-a[2]||a[0].localeCompare(b[0]));
 const total=sum(stocks);
 if(stocks.length<10||!f.complete||total<65||total>101||Number.isFinite(f.stockWeightSum)&&Math.abs(total-f.stockWeightSum)>.05)return {problem:'持股筆數或合計待核'};
 return {stocks,total,weights:new Map(stocks.map(r=>[r[0],r[2]])),one:stocks[0][2],five:sum(stocks.slice(0,5)),ten:sum(stocks.slice(0,10))};
}
function universe(snapshots,end){
 const available=Object.keys(snapshots).filter(d=>valid(d)&&d<=end&&snapshots[d].rankingDate===d).sort().reverse();
 const archive=new Map(),funds={},stockNames=new Map();
 for(const key of available){
  const snap=snapshots[key];
  for(const [code,f] of Object.entries(snap.funds)){
   if(f.code!==code||!valid(f.date)||f.date>key)continue;
   if(!funds[code])funds[code]=f;
   if(!archive.has(f.date))archive.set(f.date,new Map());
   const day=archive.get(f.date);
   if(day.has(code))continue;
   day.set(code,{f,key});
   for(const [id,name] of f.stocks||[])if(!stockNames.has(id))stockNames.set(id,name);
  }
 }
 return {archive,funds,stockNames,days:[...archive.keys()].sort().reverse(),latest:available[0]};
}
function compare(univ,selection,items=[],targets=[],fixed=''){
 const selected=[...new Set(selection)],target=[...new Set(targets)];
 const views=univ.days.map(date=>{
  const day=univ.archive.get(date);
  const entries=selected.map(code=>{
   const item=day.get(code),f=item?.f||univ.funds[code];
   const values=item?(item.metrics??=inspect(f)):{problem:f?'當日無持股':'未收錄'};
   return {code,f,date,key:item?.key,...values};
  });
  return {date,entries,n:entries.filter(r=>!r.problem).length};
 });
 const best=views.reduce((a,b)=>!a||b.n>a.n?b:a,null);
 const chosen=views.find(v=>v.date===fixed)||best;
 if(!chosen)return {date:null,rows:[],valid:[],views:[],median:null};
 const ok=chosen.entries.filter(r=>!r.problem);
 const prev=ok.length&&views.find(v=>v.date<chosen.date&&ok.every(r=>v.entries.some(p=>p.code===r.code&&!p.problem)));
 const rows=chosen.entries.map(r=>{
  const direct=items.filter(x=>x.codes.includes(r.code)).length;
  if(r.problem)return {...r,direct};
  const before=prev?.entries.find(x=>x.code===r.code);
  const hits=r.stocks.filter(x=>target.includes(x[0]));
  return {...r,direct,hits,exposure:hits.length?sum(hits):null,
   previousKey:before?.key,delta:before?round(r.ten-before.ten):null};
 });
 const good=rows.filter(r=>!r.problem);
 for(const x of good)x.rank=1+good.filter(y=>y.ten>x.ten).length;
 return {date:chosen.date,prev:prev?.date||null,rows,valid:good,views:views.map(v=>[v.date,v.n]),median:median(good.map(x=>x.ten))};
}
function pair(a,b){
 if(!a?.weights||!b?.weights||a.date!==b.date||a.code===b.code)return null;
 const common=a.stocks.filter(r=>b.weights.has(r[0])).map(([id,name,w])=>[id,name,Math.min(w,b.weights.get(id)),w,b.weights.get(id)]).sort((a,b)=>b[2]-a[2]);
 return {overlap:sum(common),count:common.length,common};
}
const api={groups,topics,issuers,companies,norm,codes,articles,classify,median,valid,link,offset,universe,compare,pair,inspect,round};
if(typeof module==='object'&&module.exports)module.exports=api;else root.ETFRadar=api;
})(typeof window==='object'?window:globalThis);
