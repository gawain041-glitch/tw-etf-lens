(function(){
'use strict';
const $=id=>document.getElementById(id),num=Number.isFinite;
const esc=x=>String(x??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
const fmt=(x,d=2)=>num(x)?x.toLocaleString('zh-TW',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const signed=(x,d=2,s='')=>num(x)?(x>0?'+':'')+fmt(x,d)+s:'—';
const pct=x=>signed(x,2,'%'),money=x=>signed(x,Math.abs(x)<.01&&x!==0?4:2,' 億');
const perf=[['price','價格報酬','Price Return'],['total','含息總報酬','Total Return'],['cash','配息金額','每單位・元'],['yieldPct','區間配息率','未年化']];
const stats=[['cashReturn','含息報酬（未再投入）'],['duration','填息速度'],['drawdown','最大回落'],['bear','大盤下跌日'],['flow','淨申贖估算'],['change','受益人變化']];
const units={cashReturn:pct,drawdown:pct,bear:pct,flow:money,change:x=>signed(x,0,' 人')};
const dollars=x=>x.toLocaleString('zh-TW',{minimumFractionDigits:2,maximumFractionDigits:6});
const perfLabel=([,label,unit])=>label+'（'+unit+'）';
const perfValue=(r,k)=>!num(r[k])?'待核':k==='cash'?dollars(r.cash)+' 元':k==='yieldPct'?fmt(r.yieldPct)+'%':pct(r[k]);
const distStatus=r=>!num(r.distributions)?'配息待核':r.distributions?r.distributions+' 次除息':'期內未除息';
const absolute=file=>new URL('data/'+file+'.json',location.href).href;
const link=(u,label)=>/^https:\/\//.test(u)?`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`:esc(label);
const method='價格報酬以期末收盤價除以期初收盤價後減一。含息總報酬假設配息以除息日收盤價全數再投入，不扣稅費。每單位配息金額按期初次日至期末的除息日加總，除以期初收盤價即為區間配息率，不年化。';
const limit='未再投入的含息報酬與最大回落均按收盤價加累計現金配息計算。填息以除息當日為第 1 個交易日。淨申贖為快照估算，非實際入帳。集保人數以單檔計。';
const format=(r,k)=>k==='duration'?(num(r.duration)?'第 '+r.duration+' 日':r.fill):units[k](r[k]);
let pending,source,ctx,report,sort='',asc=false,span=10,baseline='',first=true;
let perfSort='',perfAsc=false;
async function json(file){
 const r=await fetch(absolute(file),{cache:'no-store'});
 if(!r.ok)throw Error(file);
 return r.json();
}
function render(context){
 if(ctx&&ctx.asOf!==context.asOf)baseline='';
 ctx=context;
 if(source){draw();return}
 const box=$('rd-cross');
 box.innerHTML='<h2>競品交叉比較</h2><p>正在核對收盤、除息及集保資料…</p>';
 if(!pending)pending=Promise.all([json('peer-prices').catch(()=>null),json('holders').catch(()=>null),
  Promise.resolve(window.etfResearchReady||json('research')).catch(()=>null)]).then(([prices,holders,research])=>{
   source={prices,holders,research};draw();
  }).catch(()=>{box.textContent='交叉比較載入失敗，請重新整理。'});
}
function period(){
 const {w,base,end,days,complete}=report;
 return (complete?base+' 收盤至 '+end+' 收盤，'+(days.length-1)+' 個交易日':'截至 '+end+'，交易日或事件資料待核')+
  '。集保 '+(w.previous||'待補')+' 至 '+(w.latest||'待補')+'。';
}
function summary(){
 if(!report)return ['交叉比較資料未載入，請重新核對。'];
 const {rows,priced,distributed,filled,funded,reported}=report;
 const pair=[ctx.focus,ctx.vs].map(code=>rows.find(r=>r.code===code)).filter(Boolean);
 return ['競品交叉比較　'+period(),
  '比較組共 '+rows.length+' 檔。報酬可比 '+priced+' 檔，期間有除息 '+distributed+' 檔，其中已填息 '+filled+' 檔。淨申贖可估 '+funded+' 檔，集保可比 '+reported+' 檔。',
  ...pair.map(r=>r.code+' '+r.name+'　'+perf.map(p=>perfLabel(p)+' '+perfValue(r,p[0])).join('，')+'（'+distStatus(r)+'）。'+
   stats.map(([k,t])=>t+' '+format(r,k)).join('，')+'。'+[r.priceNote,r.flowNote,r.holderNote].filter(Boolean).join('。')),
  method,
  limit+' 大盤下跌日欄為加權指數下跌當天的 ETF 平均含息漲跌幅。',
  '核對來源　'+['peer-prices','research','holders'].map(absolute).join('　')];
}
const fields=['績效基準日','績效截止日','期初收盤','期末收盤','價格報酬 Price Return %','含息總報酬 Total Return（除息日收盤再投入）%','期間配息金額（每單位元）','區間配息率（未年化）%','期間配息狀態','含息報酬（未再投入）%','最大回落 %','高點日','低點日','加權指數下跌日數','下跌日 ETF 均幅 %','下跌日指數均幅 %','最近除息日','最近一次每單位配息','填息門檻','填息狀態','首次填息日','填息交易日序','已觀察交易日','快照估計淨申贖 億元','占期初估計規模 %','集保前期','集保本期','前期受益人數','本期受益人數','受益人增減','受益人數變動 %','交叉比較待核','收盤來源索引','除息來源索引','集保來源索引'];
function csv(code){
 if(!code)return fields;
 const r=report?.rows.find(x=>x.code===code);
 if(!r){const a=Array(fields.length).fill('');a[fields.indexOf('交叉比較待核')]='未取得交叉比較資料';return a}
 return [report.base,report.end,r.initial,r.final,r.price,r.total,r.cash,r.yieldPct,distStatus(r),r.cashReturn,r.drawdown,r.peak,r.trough,r.n,r.bear,r.market,
  r.ex,r.amount,r.target,r.fill,r.hit,r.duration,r.observed,r.flow,r.rate,report.w.previous,report.w.latest,r.before,r.people,r.change,r.growth,
  [r.priceNote,r.flowNote,r.holderNote].filter(Boolean).join('。'),absolute('peer-prices'),absolute('research'),absolute('holders')].map(x=>num(x)?Number(x.toFixed(7)):x);
}
function markdown(){
 if(!report)return [];
 return ['','## 競品績效比較','',period(),'','| ETF | '+perf.map(perfLabel).join(' | ')+' | 配息狀態 |','|---|---:|---:|---:|---:|---|',
  ...report.rows.map(r=>'| '+r.code+' | '+perf.map(([k])=>perfValue(r,k)).join(' | ')+' | '+distStatus(r)+' |'),'',
  method,'','## 競品交叉比較','','| ETF | 含息報酬（未再投入） | 最近一次填息 | 最大回落 | 大盤下跌日均幅 | 淨申贖估算 | 受益人增減 |','|---|---:|---:|---:|---:|---:|---:|',
  ...report.rows.map(r=>'| '+r.code+' | '+stats.map(([k])=>format(r,k)).join(' | ')+' |'),'',
  ...report.rows.filter(r=>r.priceNote||r.flowNote||r.holderNote||r.ex).map(r=>'- '+r.code+'　'+[r.priceNote,r.flowNote,r.holderNote,r.ex&&('除息日 '+r.ex+'，填息門檻 '+r.target+' 元，'+(r.hit?'填息日 '+r.hit:'觀察 '+r.observed+' 個交易日尚未填息'))].filter(Boolean).join('。')),''];
}
function cell(r,k){
 const detail={cashReturn:'不含息 '+pct(r.price),duration:r.ex?r.ex.slice(5)+' 除息 · '+(r.hit?r.hit.slice(5)+' 填息':'已觀察 '+r.observed+' 日'):'',
  drawdown:r.drawdown===0?'期間無回落':r.peak?.slice(5)+' → '+r.trough?.slice(5),
  bear:r.n+' 日 · 指數 '+pct(r.market),flow:'占期初 '+pct(r.rate)+(r.flowNote?' ＊':''),
  change:'至 '+fmt(r.people,0)+' 人'};
 const value=format(r,k);
 return `<td><strong>${esc(value)}</strong><small>${esc(num(r[k])||k==='duration'?detail[k]:k==='change'&&num(r.people)?detail.change:'')}</small></td>`;
}
function sortedRows(rows,key,ascending){
 if(!key)return rows;
 return rows.slice().sort((a,b)=>num(a[key])&&num(b[key])?
  (ascending?1:-1)*(a[key]-b[key])||a.code.localeCompare(b.code):Number(num(b[key]))-Number(num(a[key])));
}
function performanceTable(a,b){
 const rows=sortedRows(report.rows,perfSort,perfAsc);
 const header=perf.map(([k,t,sub])=>`<th scope="col" aria-sort="${perfSort===k?(perfAsc?'ascending':'descending'):'none'}"><button type="button" data-perfsort="${k}">${t} ${perfSort===k?(perfAsc?'↑':'↓'):'↕'}<small>${sub}</small></button></th>`).join('');
 const body=rows.map(r=>{
  const notes={price:num(r.initial)?dollars(r.initial)+' → '+dollars(r.final):'',
   total:num(r.total)?r.distributions?'除息日再投入':'同價格報酬':'',
   cash:distStatus(r),yieldPct:num(r.yieldPct)?'期初 '+dollars(r.initial)+' 元':''};
  return `<tr data-perf="${esc(r.code)}" class="${r===a?'rd-on':r===b?'xc-vs':''}">
   <td>${esc(r.code)} ${r===a?'觀察':r===b?'對照':''}<small>${esc(r.name)}</small>${r.priceNote?`<small class="xc-note">${esc(r.priceNote)}</small>`:''}</td>
   ${perf.map(([k])=>`<td data-metric="${k}"><strong>${perfValue(r,k)}</strong><small>${notes[k]}</small></td>`).join('')}</tr>`;
 }).join('');
 return `<section id="rd-performance" aria-labelledby="rd-perf-heading">
 <h3 id="rd-perf-heading">績效比較</h3>
 <div class="rd-scroll" tabindex="0" aria-label="績效比較，可左右捲動"><table id="rd-perf-table" aria-labelledby="rd-perf-heading">
 <thead><tr><th scope="col">ETF <small>期初 → 期末收盤</small></th>${header}</tr></thead><tbody>${body}</tbody></table></div>
 <p class="rd-minor">${method}</p>
 </section>`;
}
function draw(){
 const box=$('rd-cross');
 report=window.ETFCross.compare({...source,...ctx,span,baseline});
 const requested=first&&new URLSearchParams(location.search).get('base');
 if(requested&&report.choices.includes(requested)){
  baseline=requested;
  report=window.ETFCross.compare({...source,...ctx,span,baseline});
 }
 const {rows,w,days,priced,filled,distributed,reported,funded,conflicts,end}=report;
 const order=sortedRows(rows,sort,asc);
 const a=rows.find(r=>r.code===ctx.focus),b=rows.find(r=>r.code===ctx.vs);
 const diff=(key,label)=>num(a?.[key])&&num(b?.[key])?`<div><small>${label}</small><strong>${signed(a[key]-b[key],2,' 個百分點')}</strong></div>`:'';
 const pair=diff('total','含息總報酬差')+diff('drawdown','最大回落差')+diff('rate','淨申贖率差')+diff('growth','受益人增幅差');
 const issues=rows.filter(r=>r.priceNote||r.flowNote||r.holderNote);
 const dates=days.filter(d=>source.prices?.sources?.[d]);
 const open=box.querySelector('details')?.open;
 box.innerHTML=`<div class="rd-line rd-spread"><h2>競品交叉比較</h2>
 <div class="rd-line" role="group" aria-label="績效與申贖區間">${[[5,'近 5 日'],[10,'近 10 日'],[0,'最長區間']].map(([n,label])=>`<button type="button" data-xspan="${n}" aria-pressed="${!baseline&&span===n}">${label}</button>`).join('')}
 <select id="rd-x-base" aria-label="自選績效基準收盤日"><option value="">自選基準日</option>${report.choices.map(d=>`<option value="${d}" ${baseline===d?'selected':''}>${d}</option>`).join('')}</select></div></div>
 <p id="rd-x-period">${esc(period())}</p>
 <p class="rd-minor">同一比較組 ${rows.length} 檔，報酬與回落可比 ${priced} 檔，${distributed} 檔除息、${filled} 檔已填息，淨申贖可估 ${funded} 檔，集保可比 ${reported} 檔。${!baseline&&days.length<=span?'留存日數不足，顯示可查期間。':''}${!funded?'若缺少早期快照，可改選較近的基準日。':''}</p>
 ${pair?`<div class="xc-diff"><b>${esc(a.code)} 減 ${esc(b.code)}</b>${pair}</div>`:''}
 ${performanceTable(a,b)}
 <h3>填息、回落與資金動向</h3>
 <div class="rd-scroll" tabindex="0" aria-label="競品交叉比較，可左右捲動"><table id="rd-x-table"><thead><tr><th>ETF</th>${stats.map(([k,t])=>`<th aria-sort="${sort===k?(asc?'ascending':'descending'):'none'}"><button data-xsort="${k}">${t} ${sort===k?(asc?'↑':'↓'):'↕'}</button></th>`).join('')}</tr></thead>
 <tbody>${order.map(r=>`<tr data-cross="${esc(r.code)}" class="${r===a?'rd-on':r===b?'xc-vs':''}"><td>${esc(r.code)} ${r===a?'觀察':r===b?'對照':''}<small>${esc(r.name)}</small></td>${stats.map(([k])=>cell(r,k)).join('')}</tr>`).join('')}</tbody></table></div>
 <p class="rd-minor">${limit} 金額單位為新臺幣。${conflicts?'＊ '+conflicts+' 檔的快照單位差與列報增減不一致，引用前須回查。':''}</p>
 ${!source.prices||!source.holders||!source.research?'<p class="rd-warn">部分資料檔未讀取，請重新整理後再匯出。</p>':''}
 ${w.latest&&Date.parse(end)-Date.parse(w.latest)>8*86400000?'<p class="rd-warn">集保資料落後超過八天，請核對最新公告。</p>':''}
 <details ${open?'open':''}><summary>查核日期、來源與計算方式${issues.length?' · '+issues.length+' 檔有待核項目':''}</summary>
 ${issues.map(r=>`<p>${esc(r.code)}　${esc([r.priceNote,r.flowNote,r.holderNote].filter(Boolean).join('。'))}</p>`).join('')}
 <p>選單以交易日計。自動模式到最新快照，指定持股日後只取截至該日的資料。含息總報酬將每日的「當日收盤價加當日確定配息，再除以前一交易日收盤價」逐日相乘後減一。區間配息率不另加至含息總報酬。資料待核時留白或標示待核，確認期間未除息才列零。</p>
 <p>最大回落為收盤加累計配息後，相對先前高點的最大跌幅。大盤下跌日列出加權指數下跌時各檔的平均單日含息漲跌幅與指數平均漲跌幅。</p>
 <p>填息採期間內最後一次除息，以首次收盤回到除息前一交易日收盤為準。未填息者列出已觀察日數，不排入填息速度名次。各檔除息時間可能不同。</p>
 <p>每日以相鄰快照的流通單位差乘當日預估淨值，逐日加總，再除以期初估計規模計算淨申贖率。來源列報增減有差異時加註星號。缺少任一天不估全期。投信核對值請另見資金流向頁。</p>
 <p>受益人以相鄰兩週集保戶股權分散表的單檔人數變化衡量，不跨檔加總。歷史週報部分取自第三方保存的集保原檔。${link(source.holders?.reference,'集保資料說明')}　${[w.previous,w.latest].filter(Boolean).map(d=>link(source.holders.sources[d],d)).join('　')}</p>
 <p>證交所每日收盤　${dates.map(d=>link(source.prices.sources[d],d.slice(5))).join('　')||'待補'}</p>
 <p>${link(absolute('research'),'除息與分割紀錄')}　${link(absolute('holders'),'受益人週報')}　${link(absolute('peer-prices'),'行情明細')}　${link(absolute('history/index'),'歷史快照索引')}</p>
 </details>`;
 if(first&&location.hash==='#rd-cross')box.scrollIntoView({block:'start'});
 if(first&&location.hash==='#rd-performance')document.getElementById('rd-performance').scrollIntoView({block:'start'});
 first=false;
}
document.addEventListener('change',e=>{if(e.target.id==='rd-x-base'){baseline=e.target.value;draw()}});
document.addEventListener('click',e=>{
 const btn=e.target.closest('#rd-cross button');
 if(!btn||!report)return;
 if(btn.dataset.xspan!=null){span=Number(btn.dataset.xspan);baseline=''}
 else if(btn.dataset.perfsort){const k=btn.dataset.perfsort;perfAsc=k===perfSort?!perfAsc:false;perfSort=k}
 else if(btn.dataset.xsort){const k=btn.dataset.xsort;asc=k===sort?!asc:k==='duration';sort=k}
 else return;
 const positions=Array.from($('rd-cross').querySelectorAll('.rd-scroll'),el=>el.scrollLeft);
 draw();
 $('rd-cross').querySelectorAll('.rd-scroll').forEach((el,i)=>{el.scrollLeft=positions[i]});
 if(btn.dataset.perfsort||btn.dataset.xsort){
  const attr=btn.dataset.perfsort?'data-perfsort':'data-xsort';
  $( 'rd-cross' ).querySelector('['+attr+'="'+btn.getAttribute(attr)+'"]')?.focus({preventScroll:true});
 }
});
window.ETFCrossUI={render,summary,csv,markdown};
})();
