(function(){
'use strict';
const R=window.ETFRadar,$=id=>document.getElementById('rd-'+id),root=document.getElementById('view-radar');
const esc=x=>String(x??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
const opt=(v,t,s)=>`<option value="${esc(v)}"${v===s?' selected':''}>${esc(t)}</option>`;
const link=(url,t)=>R.link(url)?`<a href="${esc(R.link(url))}" target="_blank" rel="noopener noreferrer">${esc(t)} ↗</a>`:esc(t);
const fmt=(v,d=2)=>Number.isFinite(v)?v.toLocaleString('zh-TW',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const pct=v=>Number.isFinite(v)?fmt(v)+'%':'—',pp=x=>Number.isFinite(x)?(x>0?'+':'')+fmt(x):'—';
const p=new URLSearchParams(location.search);
const base=new URL('.',location.href).href;
const stamp=d=>new Date(d+8*3600000).toISOString().slice(0,10);
const today=stamp(Date.now()), pick=(key,values,fall)=>values.includes(p.get(key))?p.get(key):fall;
const state={topic:pick('topic',R.topics.map(t=>t.id),''),group:pick('group',Object.keys(R.groups),''),
  period:pick('period',['7','30','90','custom'],'7'),channel:pick('channel',['all','news','social'],'all'),word:'',
  sort:'volume',metric:'ten',ascending:false,fixed:R.valid(p.get('date'))?p.get('date'):'',
  focus:p.get('focus')||'',vs:p.get('vs')||'',stock:/^\d{4}[A-Z]?$/.test(p.get('stock'))?p.get('stock'):'',
  custom:[],start:R.offset(today,-6),end:today,customReason:''};
let news,u,snapshots,topic,stats,result,a,b,overlap,companies,requested=false,ready=false,noticeTimeout;
const show=message=>{clearTimeout(noticeTimeout);$('status').textContent=message;noticeTimeout=setTimeout(()=>$('status').textContent='',3600)};
const fund=r=>[r.code,r.f?.name].filter(Boolean).join(' ');
const snapshot=r=>new URL('data/history/'+r.key+'.json',base).href;
const statusMsg=()=>{
 if(!news.feeds?.length)return '未取得新聞索引，仍可比較持股。';
 const failed=news.feeds.filter(f=>!f.ok).map(f=>f.name);
 const last=R.valid(news.asOf)&&news.asOf<today?'標題來源上次更新於 '+news.asOf+'。':'';
 return last+(failed.length?'本次未取得 '+failed.join('、')+'，已保留舊樣本。':'');
};
const days=()=>state.period==='custom'?[state.start,state.end]:[R.offset(today,1-Number(state.period)),today];
// Distinguish an observed channel with zero matches from a day with no sample.
function sampleWindow(start,end){
 const observed=new Set(R.articles(news.items,start,end,state.channel,'').map(x=>x.date));
 const missing=[];
 for(let d=start;d<=end;d=R.offset(d,1))if(!observed.has(d))missing.push(d);
 const n=observed.size,total=n+missing.length;
 const note='所選頻道有樣本 '+n+'／'+total+' 天（篩選關鍵字前）。'+(missing.length?'— 表示該段無樣本，＊ 表示只涵蓋部分日期。':'');
 return {observed,missing,n,total,note};
}
const units=v=>Number.isFinite(v)?fmt(v,Math.abs(R.round(v*100)-Math.round(v*100))>.001?3:2):'—';

function setup(){
 const ids=(p.get('ids')||'').split(',').filter(c=>Object.hasOwn(u.funds,c));
 if(ids.length>=2){state.custom=[...new Set(ids)];state.group='custom'}
 if(!state.custom.length&&state.group==='custom')state.group='';
 if(state.stock&&!u.stockNames.has(state.stock))state.stock='';
 if(state.fixed&&!u.days.includes(state.fixed))state.fixed='';
 $('tools').innerHTML=`<a href="#rd-cross">競品交叉比較 ↓</a><button data-act="copy">複製採寫摘要</button><button data-act="csv">匯出比較 CSV</button><button class="rd-primary" data-act="brief">下載採寫底稿 ↓</button>`;
 $('content').innerHTML=`<div class="rd-filters rd-line">
  <div class="rd-tabs" id="rd-period" aria-label="標題取樣期間"></div>
  <span id="rd-custom-date"><input aria-label="原文起日" type="date" id="rd-from" value="${state.start}" max="${today}"> 至 <input aria-label="原文迄日" type="date" id="rd-end" value="${today}" max="${today}"></span>
  <select aria-label="原文類型" id="rd-channel">${[['all','新聞與社群'],['news','只看新聞'],['social','只看社群']].map(([k,v])=>opt(k,v,state.channel)).join('')}</select>
  <input type="search" placeholder="搜尋標題、公司或 ETF 代號" aria-label="搜尋原文標題" id="rd-word">
  <span id="rd-window"></span></div>
  <div class="rd-layout"><aside class="rd-box"><div class="rd-line rd-spread"><h2>議題榜</h2><select id="rd-order" aria-label="議題排序"><option value="volume">按篇數</option><option value="sources">按來源數</option></select></div>
  <div id="rd-topics"></div><div class="rd-minor" id="rd-quality"></div></aside>
  <div class="rd-body">
   <div id="rd-theme" class="rd-box"></div>
   <section id="rd-compare" class="rd-box"></section>
   <section id="rd-cross" class="rd-box" aria-label="競品交叉比較"></section>
   <section id="rd-pair" class="rd-box"></section>
   <section id="rd-editor" class="rd-box"></section>
   <details id="rd-method" class="rd-box"><summary>選樣、計算方式及資料限制</summary><div id="rd-notes"></div></details>
  </div></div>`;
 render();
}
function render(){
 let [start,end]=days();
 $('period').innerHTML=['7','30','90','custom'].map(k=>`<button data-period="${k}" aria-pressed="${state.period===k}">${k==='custom'?'自訂':'近 '+k+' 天'}</button>`).join('');
 $('custom-date').hidden=state.period!=='custom';
 const coverage=sampleWindow(start,end);
 const items=R.articles(news.items,start,end,state.channel,state.word);
 const list=R.classify(items);
 const sorted=list.slice(0,-1).sort((a,b)=>state.sort==='volume'?b.items.length-a.items.length||b.breadth-a.breadth:b.breadth-a.breadth||b.items.length-a.items.length);
 topic=list.find(t=>t.id===state.topic)||sorted[0];state.topic=topic.id;
 if(!state.group)state.group=topic.group;
 $('window').textContent=start+' 至 '+end+' · 共 '+items.length+' 篇';
 $('topics').innerHTML=[...sorted,list.at(-1)].map(t=>`<button data-topic="${t.id}" aria-pressed="${t.id===topic.id}"><span>${t.label}</span><b>${t.items.length}</b><small>${t.breadth} 個來源</small><i style="width:${t.items.length*100/Math.max(1,...list.map(x=>x.items.length))}%"></i></button>`).join('');
 const dates=news.items.map(x=>x.date).filter(R.valid).sort();
 $('quality').innerHTML=`<strong>索引日期　${esc(news.asOf||'—')}</strong><p>${esc(statusMsg())} 
 ${coverage.note} 標題可歸入多個議題。篇數只代表收錄樣本。</p>
 ${dates.length?`<p>現有標題自 ${dates[0]} 至 ${dates.at(-1)}。未收錄的日子不代表沒有報導。</p>`:''}
 <details><summary>來源狀態</summary>${news.feeds.map(f=>`<p>${esc(f.name)} · ${f.ok?f.count+' 筆':'未取得'}</p>`).join('')}<p>各來源列本次取得筆數，榜單按期間篩選並跨來源去重。</p></details>`;
 const social=topic.items.filter(x=>x.channel==='social').length;
 const bins=[],span=Math.round((Date.parse(end)-Date.parse(start))/86400000)+1, step=Math.ceil(span/15);
 for(let day=start;day<=end;day=R.offset(day,step)){
  const next=R.offset(day,step);
  const last=next>end?end:R.offset(next,-1);
  const gaps=coverage.missing.filter(d=>d>=day&&d<=last).length;
  const spanDays=1+Math.round((Date.parse(last)-Date.parse(day))/86400000);
  const n=topic.items.filter(x=>x.date>=day&&x.date<next).length;
  bins.push([day,n,spanDays-gaps,spanDays,last]);
 }
 const peak=Math.max(1,...bins.map(x=>x[1]));
 const sources=topic.items.map(x=>`<li>${link(x.url,x.title)}<small>${esc(x.source)} · ${x.date} · ${x.channel==='social'?'社群':'新聞'}</small></li>`);
 $('theme').innerHTML=`<div class="rd-theme"><div><div class="fr-brow">${topic.items.length} 篇標題　／　${topic.breadth} 個來源</div><h2>${topic.label}</h2><p>${topic.question}</p></div>
 <div class="rd-spark"><div>新聞 ${topic.items.length-social}　社群 ${social}　·　每 ${step} 天</div><div class="rd-bars">${bins.map(([d,n,seen,size,last])=>`<span title="${d} 至 ${last} · ${seen?n+' 篇':'無樣本'} · 有樣本 ${seen}/${size} 天" style="height:${Math.max(2,n/peak*75)}%${seen?'':';background:transparent'}"><b>${seen?n+(seen<size?'＊':''):'—'}</b></span>`).join('')}</div><div class="rd-line rd-spread">${start.slice(5)}<span>${end.slice(5)}</span></div></div></div>
 ${sources.length?`<ul>${sources[0]}</ul>${sources.length>1?`<details><summary>再看 ${sources.length-1} 篇原文與出處</summary><ul>${sources.slice(1).join('')}</ul></details>`:''}`:'<p class="rd-warn">沒有符合的原文樣本。可調整期間或來源，持股比較仍可使用。</p>'}`;
 const mentions=mentioned();
 if(mentions.length){
  const panel=document.createElement('div');panel.className='rd-mentioned';
  panel.innerHTML=`<div class="rd-line rd-spread"><strong>標題直接點名 · 收錄商品 ${mentions.length} 檔</strong>${mentions.length>1?'<button data-act="mentioned">以點名商品比較</button>':''}</div>
  <p>${mentions.map(c=>`<span>${esc(c)} <b>${topic.items.filter(x=>x.codes.includes(c)).length} 篇</b></span>`).join('')}</p>`;
  $('theme').append(panel);
 }
 renderTable();
}
function mentioned(){
 const tally=new Map();
 for(const row of topic.items)for(const c of row.codes)if(Object.hasOwn(u.funds,c))tally.set(c,(tally.get(c)||0)+1);
 return [...tally.keys()].sort((a,b)=>tally.get(b)-tally.get(a)||a.localeCompare(b));
}
function getIds(){
 if(state.group==='custom')return state.custom;
 if(state.group==='all')return Object.keys(u.funds);
 return R.groups[state.group][1].split(' ');
}
function stockInput(){
 const ids=R.companies(topic.items);
 companies=state.stock?[state.stock]:ids;
 return `<label>關聯公司<select id="rd-stock">${opt('',ids.length?'依標題辨識（'+ids.length+' 家）':'未辨識，可手動指定',state.stock)}
 ${[...u.stockNames].sort(([a],[b])=>a.localeCompare(b)).map(([c,n])=>opt(c,c+' '+n,state.stock)).join('')}</select></label>`;
}
function renderTable(){
 const stock=stockInput(),ids=getIds();
 result=R.compare(u,ids,topic.items,companies,state.fixed);
 const good=result.valid;
 if(!result.date)throw Error('找不到可用持股日');
 const selected=result.rows.find(r=>r.code===state.focus);
 a=selected||good[0];b=good.find(r=>r.code===state.vs&&r!==a)||good.find(r=>r!==a);
 state.focus=a?.code||'';state.vs=b?.code||'';
 overlap=R.pair(a,b);
 const excluded=result.rows.filter(r=>r.problem);
 const ranked=[...good].sort((x,y)=>{
  const k=state.metric;
  if(!Number.isFinite(y[k])||!Number.isFinite(x[k]))return Number.isFinite(y[k])-Number.isFinite(x[k]);
  return (state.ascending?1:-1)*(x[k]-y[k])||x.code.localeCompare(y.code);
 });
 stats={max:Math.max(...good.map(r=>r.ten)),min:Math.min(...good.map(r=>r.ten))};
 const order=[['direct','點名篇數'],['exposure','關聯權重'],['one','最大持股'],['five','前五大'],['ten','前十大'],['delta','變化¹']];
 const groupOpts=Object.entries(R.groups).filter(([k])=>k!=='custom'||state.custom.length).map(([k,v])=>opt(k,v[0],state.group)).join('');
 $('compare').innerHTML=`<div class="rd-line rd-spread"><h2>同日持股比較</h2><button data-act="edit">調整比較名單</button></div>
 <div class="rd-controls"><label>比較組<select id="rd-group">${groupOpts}</select></label>
 <label>持股日<select id="rd-day">${opt('','自動 · '+result.date,state.fixed)}${result.views.map(([d,n])=>opt(d,d+' · '+n+'/'+ids.length,state.fixed)).join('')}</select></label>${stock}</div>
 <div id="rd-edit" hidden></div><p class="rd-minor">${esc(state.customReason||R.groups[state.group][2])} 最新快照 ${u.latest}。依已揭露現股試算，待投信覆核。</p>
 ${companies.length?`<p class="rd-minor">${state.stock?'手動指定':'標題辨識'}　${esc(companies.map(c=>(u.stockNames.get(c)||c)).join('、'))}。相同公司只計一次。</p>`:''}
 <div class="rd-summary"><div><span>可比較樣本</span><strong>${good.length} / ${ids.length} 檔</strong></div><div><span>前十大中位數</span><strong>${pct(result.median)}</strong></div><div><span>最高與最低差距</span><strong>${good.length>1?fmt(stats.max-stats.min)+' 個百分點':'—'}</strong></div></div>
 <div class="rd-scroll" tabindex="0" aria-label="競品比較，可左右捲動"><table><thead><tr><th>ETF · 點選查看</th>${order.map(([k,v])=>`<th aria-sort="${state.metric===k?(state.ascending?'ascending':'descending'):'none'}"><button data-sort="${k}">${v} ${state.metric===k?(state.ascending?'↑':'↓'):'↕'}</button></th>`).join('')}</tr></thead>
 <tbody>${ranked.map(r=>`<tr class="${a===r?'rd-on':''}"><td><button data-focus="${r.code}" aria-pressed="${r===a}">${esc(r.code)}<small>${esc(r.f.name)}</small></button></td><td>${r.direct}</td><td>${pct(r.exposure)}</td><td>${pct(r.one)}<small>${esc(r.stocks[0][1])}</small></td><td>${pct(r.five)}</td><td><strong>${pct(r.ten)}</strong><div class="rd-track"><i style="width:${Math.min(100,r.ten)}%"></i></div></td><td>${pp(r.delta)}</td></tr>`).join('')}</tbody></table></div>
 <p class="rd-minor">¹ 前十大合計較 ${result.prev||'前期（無共同資料）'} 的變化，單位為百分點。點名只計標題的完整 ETF 代號。關聯權重只累計已找到的公司，未找到顯示「—」。</p>
 ${excluded.length?`<p class="rd-warn">未納入比較　${excluded.map(r=>esc(r.code+' '+r.problem)).join('、')}。${selected?.problem?'所選商品缺資料，暫停該檔採寫。':''}</p>`:''}`;
 renderPair(); renderBrief();
 window.ETFCrossUI.render({ids,snapshots,focus:state.focus,vs:state.vs,asOf:state.fixed||u.latest});
 if(overlap){
  const direct=topic.items.filter(x=>x.codes.includes(a.code)||x.codes.includes(b.code));
  const detail=document.createElement('details');
  detail.innerHTML=`<summary>直接點名 ${a.code} 或 ${b.code} 的原文（${direct.length} 篇）</summary>${direct.length?'<ul>'+direct.map(x=>`<li>${link(x.url,x.title)}<small>${esc(x.source)} · ${x.date}</small></li>`).join('')+'</ul>':'<p>期間內未收錄直接點名這兩檔的標題，請勿推論媒體關注度。</p>'}`;
  $('pair').append(detail);
 }
}
function renderPair(){
 const choices=(s,skip)=>result.valid.filter(r=>r!==skip).map(r=>opt(r.code,fund(r),s)).join('');
 $('pair').innerHTML=`<div class="rd-line rd-spread"><h2>兩檔對照</h2><span class="rd-minor">${result.date}　／　現股占基金淨資產</span></div>
 <div class="rd-line rd-pickers"><label>觀察商品<select id="rd-focus">${a?.problem?opt(a.code,a.code+' 待核',a.code):''}${choices(state.focus)}</select></label>
 <label>對照商品<select id="rd-vs">${choices(state.vs,a)}</select></label></div>
 ${overlap?`<div class="rd-intersect"><div><strong>${pct(overlap.overlap)}</strong>現股重疊率</div><div><strong>${overlap.count} 檔</strong>共同持股</div>
 <div><strong>${pp(a.ten-b.ten)}</strong>前十大差距（百分點）</div></div>
 <div class="rd-two">${[a,b].map(r=>`<div><strong>${esc(fund(r))}</strong><small>${esc((r.f.indexName||r.f.strategy||'未列指數').replace(/&#174;/g,'®'))}</small>
 <p>現股合計 ${pct(r.total)}　·　${r.stocks.length} 檔</p>
 ${r.stocks.slice(0,10).map(([id,n,w],i)=>`<div class="rd-position"><small>${i+1}</small><span>${esc(n)} <small>${esc(id)}</small></span><b>${pct(w)}</b></div>`).join('')}
 <p>${link(snapshot(r),'快照 '+r.key)}　${link(r.f.url,'來源頁')}</p>
 <p class="rd-minor">關聯持股　${r.hits.map(x=>esc(x[1])+' '+pct(x[2])).join('、')||'未辨識'}</p></div>`).join('')}</div>
 <details><summary>共同持股明細與重疊率計算</summary><p>以證券代號配對，逐檔取兩者較小的已揭露權重再加總。權重顯示為零但仍有股數者，保留在共同持股檔數。</p>
 <div class="rd-scroll"><table><thead><tr><th>股票</th><th>${a.code}</th><th>${b.code}</th><th>取較小值</th></tr></thead><tbody>${overlap.common.map(([id,n,m,x,y])=>`<tr><td>${esc(id+' '+n)}</td><td>${pct(x)}</td><td>${pct(y)}</td><td>${pct(m)}</td></tr>`).join('')}</tbody></table></div></details>`:'<p class="rd-warn">請選擇兩檔在同一持股日可比較的商品。</p>'}`;
}
function assess(){
 if(!overlap)return ['暫緩採寫','缺少兩檔同日持股資料。'];
 const good=result.valid,hi=good.filter(r=>r.ten===stats.max),lo=good.filter(r=>r.ten===stats.min);
 const gap=R.round(a.ten-result.median);
 const biggest=overlap.common[0];
 const lead=stats.max===stats.min?'樣本前十大合計相同。':`${R.groups[state.group][0]}可比的 ${good.length} 檔中，前十大合計介於 ${pct(stats.min)}（${lo.map(r=>r.code).join('、')}）與 ${pct(stats.max)}（${hi.map(r=>r.code).join('、')}）之間。`;
 const standalone=good.length>=3&&stats.min!==stats.max&&((hi.length===1&&hi[0]===a)||(lo.length===1&&lo[0]===a));
 const reason=good.length<3?'僅有兩檔可比，適合雙檔對照，不延伸至整類。':!standalone?'觀察商品的前十大合計未單獨居首或居末，建議從兩檔持股差異切入。':'觀察商品的前十大合計在本組單獨居'+(a.ten===stats.min?'末':'首')+'，可查核選股規則如何影響持股集中度。';
 const general=state.group==='all'||state.group==='custom'||state.group!==topic.group;
 const label=!topic.items.length?'補原文再評估':general||result.valid.length!==result.rows.length?'先核對選樣':standalone?'優先查證':'可做比較';
 const proof=`截至 ${result.date}，${fund(a)} 前十大現股占淨資產 ${pct(a.ten)}，${gap===0?'等於樣本中位數':(gap>0?'高':'低')+'於樣本中位數 '+units(Math.abs(gap))+' 個百分點'}。與 ${fund(b)} 共有 ${overlap.count} 檔現股，重疊率 ${pct(overlap.overlap)}。${biggest?'其中 '+biggest[1]+' 貢獻 '+fmt(biggest[2])+' 個百分點。':''}`;
 return [label,lead,proof,reason+(general?' 請說明跨組或自訂選樣理由。':'')+(!topic.items.length?' 本期沒有符合的新聞或社群標題。':''),topic.check];
}
function renderBrief(){
 const [label,...paragraphs]=assess();
 $('editor').innerHTML=`<div class="rd-line rd-spread"><h2>採寫評估</h2><b class="rd-flag">${label}</b></div>
 ${paragraphs.map(t=>`<p>${esc(t)}</p>`).join('')}<p class="rd-minor">這是採訪線索。刊登前請核對投信同日明細及原文，勿把樣本高低寫成全市場排名。</p>
 <div class="rd-line"><button data-act="copy">複製採寫摘要</button><button data-act="brief" class="rd-primary">下載採寫底稿 ↓</button></div>`;
 root.querySelectorAll('[data-act="copy"],[data-act="brief"]').forEach(btn=>btn.disabled=!overlap);
 $('notes').innerHTML=`<p>標題期間僅用於線索統計，與持股日分開設定。關鍵詞或樣本代號命中即歸類，內文及未提代號的商品別稱不計入點名。標題相同或網址相同的重複刊載會合併，仍可能有不同標題的轉載。來源數按樣本的媒體或平台名稱統計。</p>
 <p>關聯權重依標題中可辨識的公司名稱去重，或依手動指定的持股代號加總。這是已辨識部位，非完整產業占比。沒有社群樣本不代表無討論。${esc(statusMsg())}</p>
 <p>自動選用可比檔數最多的最近持股日。日期相同時使用較新快照，前期取全體有效樣本有資料的上一個共同持股日。原始資料來自 MoneyDJ 持股頁與站內封存，可能落後投信。交叉比較另採證交所上市 ETF 收盤與配息，期間在該表標示。</p>
 <p>比較組是研究選樣。前十大合計使用原始現股權重，不將現股放大至 100%。權重異常、代號重複、站內完整性檢查未過或持股不足十檔者排除。中位數取排序後中央值，偶數取中間兩數平均。差距按未四捨五入數值計算。</p>
 <p>${esc(R.groups[state.group][2])} 採寫評估先看原文和可比性，再檢查觀察商品是否在至少三檔中單獨居首或居末。單一指標突出不能推論投資優劣。</p>
 <ul>${result.valid.map(r=>`<li>${esc(fund(r))}　${link(snapshot(r),r.key+' 封存')}　${link(r.f.url,'明細頁')}</li>`).join('')}</ul>`;
}
function summary(){
 const [start,end]=days(),[label,...body]=assess();
 const directly=topic.items.filter(x=>x.codes.includes(a.code)||x.codes.includes(b.code));
 const cited=[...new Set([...directly,...topic.items])].slice(0,3);
 return [topic.label+'｜'+R.groups[state.group][0]+'　'+label,
  '取樣期間　'+start+' 至 '+end+'，'+({all:'新聞與社群',news:'新聞',social:'社群'}[state.channel])+(state.word?'，標題含「'+state.word+'」':'')+'，'+topic.items.length+' 篇，'+topic.breadth+' 個來源。'+statusMsg()+sampleWindow(start,end).note,
  '直接點名　'+a.code+' 共 '+a.direct+' 篇，'+b.code+' 共 '+b.direct+' 篇。只計完整代號，同篇可能同時提到兩檔。',
  '採訪問題　'+topic.question,
  '比較依據　'+(state.customReason||R.groups[state.group][2]),
  '樣本　'+getIds().join('、')+'。可比 '+result.valid.length+'／'+getIds().length+' 檔。',
  '前十大合計　'+a.code+' 為 '+pct(a.ten)+'，'+b.code+' 為 '+pct(b.ten)+'，本組中位數 '+units(result.median)+'%。'+(result.prev?'相較 '+result.prev+'，兩檔分別變化 '+pp(a.delta)+'、'+pp(b.delta)+' 個百分點。':''),
  '排除　'+(result.rows.filter(r=>r.problem).map(r=>r.code+' '+r.problem).join('、')||'無'),
  '關聯持股　'+(companies.length?(state.stock?'手動選取':'標題辨識')+' '+companies.join('、')+'。已辨識部分 '+a.code+' '+pct(a.exposure)+'、'+b.code+' '+pct(b.exposure)+'。未確認留空。':'未指定或無辨識結果。'),
  ...body,'資料限制　依已揭露現股試算，僅適用本組與所列日期。請核對原文和投信同日公告後再引用。',
  ...window.ETFCrossUI.summary(),
  '持股來源　'+[...new Set(result.valid.map(snapshot))].join(' '),
  ...cited.map(x=>x.date+' '+x.source+'　'+(directly.includes(x)?'【直接點名】':'【議題背景】')+x.title+' '+x.url)].join('\n\n');
}
const csvCell=x=>{let t=String(x??'');if(typeof x==='string'&&/^\s*[=+@-]/.test(t))t="'"+t;return '"'+t.replace(/"/g,'""')+'"'};
function exportFile(kind){
 const [start,end]=days(),meta='議題 '+topic.label+'　取樣 '+start+' 至 '+end+'　持股 '+result.date;
 let content,ext;
 if(kind==='csv'){
  const rows=[['議題','取樣起日','取樣迄日','頻道','標題篩選','樣本組','選樣依據','持股日','ETF 代號','名稱','追蹤指數或策略','標題直接提及篇數','關聯公司代號','命中持股','關聯權重 %','第一大','最大持股 %','前五大 %','前十大 %','前十大中位數 %','前十大由高至低名次','同日可比數','前期持股日','前十大變化百分點','與對照商品共同檔數','重疊率 %','對照代號','狀態','來源頁','快照','前期快照']];
  for(const r of result.rows){
   const pair=R.pair(r,b);
   rows.push([topic.label,start,end,state.channel,state.word,R.groups[state.group][0],state.customReason||R.groups[state.group][2],result.date,r.code,r.f?.name,r.f?.indexName||r.f?.strategy,r.direct,companies.join('、'),r.hits?.map(x=>x[1]).join('、'),r.exposure,r.stocks?.[0]?.[1],r.one,r.five,r.ten,result.median,r.rank,result.valid.length,result.prev,r.delta,pair?.count,pair?.overlap,b?.code,r.problem||'已揭露現股試算，待核',R.link(r.f?.url),r.key?snapshot(r):'',r.previousKey?snapshot({key:r.previousKey}):'']);
  }
  const coverage=sampleWindow(start,end);
  const audit=[R.valid(news.asOf)?news.asOf:'',coverage.n,coverage.total,coverage.missing.join(' / '),statusMsg()];
  rows.forEach((row,i)=>row.push(...window.ETFCrossUI.csv(i?row[8]:null),...(i?audit:['標題索引日','頻道有樣本日數（關鍵字前）','區間日數','頻道無樣本日期','標題來源狀態'])));
  content=rows.map(row=>row.map(csvCell).join(',')).join('\r\n');ext='csv';
 }else{
  const safe=x=>String(x??'').replace(/[\r\n]+/g,' ').replace(/([\\<>|\x60\[\]*])/g,'\\$1');
  content=['# '+safe(meta),'',summary().split('\n').map(safe).join('\n'),'','## 比較明細','',
    '| ETF | 首位持股 | 前五大 | 前十大 | 變化（百分點） |','|---|---|---:|---:|---:|',
    ...result.rows.map(r=>r.problem?'| '+r.code+' | '+r.problem+' | — | — | — |':'| '+safe(fund(r))+' | '+safe(r.stocks[0][1])+' '+pct(r.one)+' | '+pct(r.five)+' | '+pct(r.ten)+' | '+pp(r.delta)+' |'),
    '','前期持股日 '+(result.prev||'缺資料')+'。本組前十大中位數 '+units(result.median)+'%。重疊率按代號加總雙方較小權重。','',
    ...window.ETFCrossUI.markdown(),
    '## 逐檔核對','',...result.valid.map(r=>'- '+safe(fund(r))+'　'+safe(r.f.indexName||r.f.strategy)+'　[持股快照]('+snapshot(r)+')　'+(R.link(r.f.url)?'[最新明細]('+R.link(r.f.url)+')':'')),
    '','## 原文索引','','篩選　'+safe(state.channel)+'　'+safe(state.word),'',...topic.items.map(x=>'- '+x.date+'　'+safe(x.source)+'　['+safe(x.title)+']('+R.link(x.url).replace(/\)/g,'%29')+')')].join('\n');ext='md';
 }
 const url=URL.createObjectURL(new Blob(['\ufeff',content],{type:ext==='csv'?'text/csv;charset=utf-8':'text/markdown;charset=utf-8'}));
 const anchor=document.createElement('a');anchor.href=url;anchor.download='ETF_'+R.groups[state.group][0]+'_'+result.date+'.'+ext;anchor.click();
 setTimeout(()=>URL.revokeObjectURL(url),15000);
}
const saveKey='etf.radar.compare.v1';
function edit(){
 const ed=$('edit');
 if(!ed.hidden){ed.hidden=true;return}
 ed.hidden=false;
 const ids=getIds(),list=Object.keys(u.funds).sort();
 ed.innerHTML=`<label>代號以空白或逗號分隔<input id="rd-ids" type="text" value="${esc(ids.join(' '))}"></label>
 <label>選樣理由<input id="rd-reason" type="text" maxlength="130" placeholder="例如同為台股高息，附帶不同篩選條件" value="${esc(state.customReason)}"></label>
 <details><summary>從商品清單勾選</summary><div class="rd-checks">${list.map(c=>`<label><input type="checkbox" value="${esc(c)}" ${ids.includes(c)?'checked':''}> ${esc(c+' '+u.funds[c].name)}</label>`).join('')}</div></details>
 <div class="rd-line"><button data-act="apply" class="rd-primary">套用名單</button><button data-act="save">記在此瀏覽器</button><button data-act="recall">讀取上次名單</button><button data-act="clear">清除記憶</button></div><small id="rd-hint" role="status">僅儲存於這個瀏覽器，不會傳至網站。</small>`;
 $('ids').oninput=()=>{const codes=parseIds();ed.querySelectorAll('input[type=checkbox]').forEach(x=>x.checked=codes.includes(x.value))};
 ed.querySelectorAll('input[type=checkbox]').forEach(x=>x.onchange=()=>{$('ids').value=[...ed.querySelectorAll('input:checked')].map(x=>x.value).join(' ')});
}
function parseIds(){return [...new Set(R.norm($('ids').value).split(/[\s,、，;；]+/).filter(Boolean))]}
function resetPair(){state.focus=state.vs=state.fixed='';state.metric='ten';state.ascending=false}
function setGroup(k){state.group=k;state.customReason=k==='custom'?state.savedReason||'':'';resetPair()}
root.addEventListener('click',async e=>{
 const btn=e.target.closest('button');if(!btn)return;
 const d=btn.dataset;
 if(d.period){
  if(d.period==='custom'&&state.period!=='custom'){[state.start,state.end]=days();$('from').value=state.start;$('end').value=state.end}
  state.period=d.period;render();
 }else if(d.topic){
  state.topic=d.topic;setGroup(R.topics.find(t=>t.id===d.topic).group);state.stock='';render();
 }else if(d.sort){state.ascending=d.sort===state.metric?!state.ascending:false;state.metric=d.sort;
  const pos=$('compare').querySelector('.rd-scroll').scrollLeft;renderTable();$('compare').querySelector('.rd-scroll').scrollLeft=pos;
 }else if(d.focus){
  if(state.vs===d.focus)state.vs=state.focus;state.focus=d.focus;renderTable();$('pair').scrollIntoView({block:'start'});
 }else if(d.act==='mentioned'){
  state.custom=mentioned();state.savedReason=days().join(' 至 ')+'「'+topic.label+'」標題點名的 ETF，可能跨策略，名單不隨篩選更新。';
  setGroup('custom');renderTable();$('compare').scrollIntoView({block:'start'});
 }else if(d.act==='edit')edit();
 else if(['save','apply','recall','clear'].includes(d.act)){
  try{
   if(d.act==='clear'){localStorage.removeItem(saveKey);$('hint').textContent='已移除此瀏覽器的存檔。';return}
   if(d.act==='recall'){
    const old=JSON.parse(localStorage.getItem(saveKey)||'null');
    if(!Array.isArray(old?.ids)){$('hint').textContent='此瀏覽器尚未存過名單。';return}
    $('ids').value=old.ids.join(' ');$('ids').oninput();$('reason').value=old.reason||'';
    $('hint').textContent='已讀取，請核對後套用。';return;
   }
   const ids=parseIds(),bad=ids.filter(x=>!Object.hasOwn(u.funds,x));
   if(bad.length||ids.length<2){$('hint').textContent=bad.length?'未收錄的代號　'+bad.join('、'):'請選至少兩檔不同的 ETF。';return}
   const reason=$('reason').value.trim();
   if(d.act==='save'){localStorage.setItem(saveKey,JSON.stringify({ids,reason}));$('hint').textContent='已儲存名單，按「套用名單」開始比較。';return}
   state.custom=ids;state.savedReason=reason;setGroup('custom');renderTable();
  }catch{$('hint').textContent='無法使用瀏覽器儲存空間，仍可直接套用。'}
 }else if(d.act==='copy'&&overlap){
  try{await navigator.clipboard.writeText(summary());show('已複製摘要、比較範圍與原文連結')}
  catch{const el=document.createElement('textarea');el.value=summary();el.rows=7;el.style.width='100%';$('editor').append(el);el.select();show('請按 Ctrl+C 或使用選取選單複製。')}
 }else if(d.act==='csv'||d.act==='brief')exportFile(d.act);
});
root.addEventListener('change',e=>{
 const x=e.target;
 if(x.id==='rd-channel'){state.channel=x.value;render()}
 if(x.id==='rd-order'){state.sort=x.value;render()}
 if(['rd-from','rd-end'].includes(x.id)){
  const s=$('from').value,t=$('end').value;
  if(!R.valid(s)||!R.valid(t)||t<s||t>today||R.offset(s,89)<t){
   $('from').value=state.start;$('end').value=state.end;show('請選擇截至今日、起迄有序且不超過 90 天的期間。');return
  }
  state.start=s;state.end=t;render()
 }
 if(x.id==='rd-group'){setGroup(x.value);renderTable()}
 if(x.id==='rd-stock'){state.stock=x.value;renderTable()}
 if(x.id==='rd-day'){state.fixed=x.value;renderTable()}
 if(x.id==='rd-focus'){if(x.value===state.vs)state.vs=state.focus;state.focus=x.value;renderTable()}
 if(x.id==='rd-vs'){state.vs=x.value;renderTable()}
});
root.addEventListener('input',e=>{if(e.target.id==='rd-word'){state.word=e.target.value;render()}});
async function read(path){const r=await fetch('./data/'+path+'.json',{cache:'no-store'});if(!r.ok)throw Error('讀取失敗');return r.json()}
async function init(){
 if(ready||!requested)return;
 ready=true;
 try{
  const data=window.etfRadarSnapshots||window.ETF_ARCHIVE?.snapshots;
  if(data)snapshots=data;else{const s=await read('snapshot');snapshots={[s.rankingDate]:s}}
  u=R.universe(snapshots,today);
  if(!u.days.length)throw Error('持股日期不完整');
  const fallback={items:[],feeds:[]};
  news=await read('radar').catch(()=>fallback);
  if(!Array.isArray(news.items)||!Array.isArray(news.feeds))news=fallback;
  setup();
 }catch(err){ready=false;$('content').textContent='無法載入競品資料，請重新整理或稍後再試。';console.error(err)}
}
let failed=false;
document.addEventListener('etf-snapshots',init);
document.addEventListener('etf-snapshots-error',()=>{failed=true;init()});
window.ETFOpenRadar=()=>{requested=true;if(window.etfRadarSnapshots||failed||window.ETF_ARCHIVE?.snapshots)init()};
})();
