(function(){
'use strict';
const F=window.FlowCore,$=id=>document.getElementById('fr-'+id),
esc=x=>String(x??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s])),
n=(x,d=2,sign=false)=>Number.isFinite(x)?(sign&&x>0?'+':'')+x.toLocaleString('zh-TW',{minimumFractionDigits:d,maximumFractionDigits:d}):'—',
v=x=>Number.isFinite(x)?'<span class="'+(x>0?'fr-up':x<0?'fr-down':'')+'">'+n(x,2,true)+'</span>':'—',
pct=x=>Number.isFinite(x)?n(x,2,true)+'%':'—', yi=x=>x==null?null:x/1e8,
opt=(x,label=x)=>'<option value="'+esc(x)+'">'+esc(label)+'</option>',
link=(url,label)=>F.safeUrl(url)?'<a target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">'+esc(label)+'</a>':'',
box=(heads,body)=>'<div class="fr-scroll" tabindex="0"><table><thead><tr>'+heads.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>',
tds=arr=>'<tr>'+arr.map(x=>'<td>'+x+'</td>').join('')+'</tr>';
const classes={'全部樣本':null,'台股高股息選樣':['0056','00713','00878','00918','00919','00929','00961'],'台灣 50 指數':['0050','006208'],'六檔追蹤組':['0050','0056','00713','00918','00935','00981A'],'主動式':'主動式','被動式':'被動式'};
const metrics=[['flowYi','淨申贖估算'],['pnlYi','投資損益估計'],['dividendYi','除息影響'],['aumDeltaYi','規模增減']];
let archive,imported,all=[],filtered=[],summary=[],dates=[],focus='00919',mode='issuer',which='fund',sort='flowYi',dir=-1,lastChecked;
function save(filename,text,kind){
 const u=URL.createObjectURL(new Blob([text],{type:kind})),a=document.createElement('a');a.href=u;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),3000)
}
function csv(name,matrix){
 const encode=x=>'"'+(typeof x==='string'&&/^[=+@\-\t\r]/.test(x)?"'":'')+String(x??'').replaceAll('"','""')+'"';
 save(name+'.csv','\ufeff'+matrix.map(r=>r.map(encode).join(',')).join('\r\n'),'text/csv;charset=utf-8')
}
function title(){return $('group').value+($('issuer').value?' · '+$('issuer').value:'')+($('q').value.trim()?' · '+$('q').value.trim():'')}
function setRows(reset=false){
 mode=$('mode').value;
 all=mode==='file'?imported.rows:F.selectRows(archive,mode);
 dates=[...new Set(all.map(x=>x.date))].sort();
 const sels=dates.slice(1).map(d=>opt(d)).join(''), a=$('start').value,b=$('end').value;
 $('start').innerHTML=$('end').innerHTML=sels;
 lastChecked=(mode==='file'?null:dates.slice(1).findLast(d=>d<=archive.through))||dates.at(-1);
 $('start').value=!reset&&dates.indexOf(a)>0?a:lastChecked;$('end').value=!reset&&dates.indexOf(b)>0?b:lastChecked;
 const old=$('issuer').value;
 $('issuer').innerHTML=opt('','全部投信')+[...new Set(all.map(x=>x.issuer))].sort().map(x=>opt(x)).join('');
 if(all.some(x=>x.issuer===old))$('issuer').value=old;
 const series=mode==='file'?imported:{rows:F.selectRows(archive,'issuer').map(x=>({...x,source:x.closeSource||x.source})),events:archive.events};
 window.Payout.render(document.getElementById('fr-payouts'),series);
 $('payscope').textContent=mode==='file'?'本次匯入，尚未獨立覆核':'證交所配息清單選錄 · 金額與預估組成分開列示 · '+archive.events.length+' 筆。'+F.coverageText(archive.status);
 render()
}
function sorted(a,b){
 if(a.complete!==b.complete)return a.complete?-1:1;
 if(sort==='code')return dir*a.code.localeCompare(b.code);
 return (a[sort]===null)-(b[sort]===null)||dir*(a[sort]-b[sort])||a.code.localeCompare(b.code)
}
function render(){
 const t=$('start').value,end=$('end').value,group=$('group').value,cls=classes[group], issuer=$('issuer').value,words=$('q').value.toLowerCase().split(/[,，\s]+/).filter(Boolean);
 const rows=F.period(all,dates,t,end);
 const peers=rows.filter(r=>!cls||(typeof cls==='string'?r.strategy===cls:cls.includes(r.code)));
 filtered=peers.filter(r=>(!issuer||issuer===r.issuer)&&(!words.length||words.some(w=>(r.code+' '+r.name+' '+r.issuer).toLowerCase().includes(w))));
 const totals=F.rollup(filtered),eligible=filtered.filter(x=>x.complete),stamp=mode==='issuer'?'投信資料核對':mode==='file'?'匯入資料 · 待核對':'快照觀測 · 僅供估算';
 $('scope').textContent=stamp+'　／　'+t+' 至 '+end+'　／　期初 '+dates[dates.indexOf(t)-1]+' 收盤';
 const {base,companies}=F.companyShare(peers);
 $('share-scope').textContent=group+' · '+base.count+' / '+base.size+' 檔 · '+stamp;
 $('share-note').textContent='只採同一群組全期可拆解的 ETF，排除 '+(base.size-base.count)+' 檔。分母為期初 '+n(base.openYi)+' 億元、期末 '+n(base.endYi)+' 億元。投信與關鍵字篩選不改變這張表。僅代表樣本，不能當成全市場市占率。';
 const ratio=x=>x==null?'—':n(x,3)+'%';
 $('share-table').innerHTML=companies.filter(c=>c.count).length<2?'<p class="fr-empty">至少需要兩家投信有完整資料，才列示占比。</p>':box(['投信','可拆解／群組檔數','期末規模（億元）','期初占比','期末占比','變動（百分點）'],companies.map(c=>tds([esc(c.issuer),c.count+' / '+c.size,n(c.endYi),ratio(c.startPct),ratio(c.endPct),n(c.pp,3,true)])).join(''));
 $('fraction').textContent='可拆解 '+totals.count+' / '+totals.size+' 檔';
 $('note').textContent=(mode==='issuer'?'以有投信資料的相鄰兩期計算，部分規模依淨值估算。':mode==='file'?'本次試算使用匯入資料，重新整理即清除。':'以快照記錄日推估，單位登錄與基金淨值日可能不同。結果不列入已核對選題。')+'加總只含全期可拆解的 '+eligible.length+' 檔，不代表全市場。'+(group==='台股高股息選樣'?'選樣含一般、低波、科技、高填息及 ESG 等高股息策略，須考量設計差異。':'');
 $('metrics').innerHTML=metrics.map(([k,l],i)=>'<div><span>'+l+'</span><strong>'+n(totals[k],2,true)+'</strong><small>'+[('占期初 '+pct(totals.flowRate)),'含費用與估值誤差','按期初持有單位計算','期末 '+n(totals.endYi)+' 億'][i]+'</small></div>').join('');
 $('group').title=title();
 const list=($('complete').checked?eligible:filtered).sort(sorted);
 if(!list.some(r=>r.code===focus))focus=list[0]?.code;
 const groups=[...new Set(filtered.map(r=>r.issuer))].map(company=>{let x=F.rollup(filtered.filter(r=>r.issuer===company));return {...x,code:company,complete:x.count>0}}).filter(r=>!$('complete').checked||r.complete).sort(sorted);
 summary=which==='fund'?list:groups;
 $('nrow').textContent=summary.length+(which==='fund'?' 檔':' 家')+' · 新臺幣億元';
 $('fund').setAttribute('aria-pressed',which==='fund');$('company').setAttribute('aria-pressed',which==='company');
 ['csv','json','prices','data'].forEach(k=>$(k).disabled=!filtered.length);
 const cols=[['code',which==='fund'?'ETF ／ 投信':'投信 ／ 涵蓋'],['flowYi','淨申贖'],['flowRate','申贖率'],['pnlYi','投資損益'],['dividendYi','除息影響'],['aumDeltaYi','規模增減'],['endYi','期末規模'],...(which==='fund'?[['disc','折溢價']]:[])];
 const th=cols.map(([k,label])=>'<th><button data-sort="'+k+'">'+label+(sort===k?(dir<0?' ↓':' ↑'):'')+'</button></th>').join('');
 $('table').innerHTML=summary.length?'<div class="fr-scroll" tabindex="0"><table><thead><tr>'+th+'</tr></thead><tbody>'+summary.map(r=>{
 const l=which==='fund'?esc(r.code)+' '+esc(r.name):esc(r.code);
 const sub=which==='fund'?esc(r.issuer)+' · '+esc(r.note):r.count+' / '+r.size+' 檔可拆解';
 return '<tr class="'+(r.code===focus?'fr-current':'')+'"><td><button class="fr-pick" data-code="'+esc(r.code)+'">'+l+'</button><small>'+sub+'</small></td><td>'+v(r.flowYi)+'</td><td>'+pct(r.flowRate)+'</td><td>'+v(r.pnlYi)+'</td><td>'+v(r.dividendYi)+'</td><td>'+v(r.aumDeltaYi)+'</td><td>'+n(r.endYi)+'</td>'+(which==='fund'?'<td>'+pct(r.disc)+'</td>':'')+'</tr>'}).join('')+'</tbody></table></div>':'<p class="fr-empty">此條件下沒有可顯示的項目。可取消「只列可拆解」查原因，或切換為快照估算。</p>';
 $('detail').hidden=which!=='fund'||!list.length;
 if(!$('detail').hidden)detail(list.find(x=>x.code===focus));
}
function detail(r){
 const lim=Math.max(...metrics.map(([k])=>Math.abs(r[k]||0)),.000001);
 const bars=metrics.map(([k,l])=>'<div class="fr-bar"><span>'+l+'</span><div><i style="width:'+Math.abs(r[k]||0)/lim*50+'%;'+(r[k]<0?'right:50%;background:#718495':'left:50%;background:#008673')+'"></i></div><strong>'+n(r[k],3,true)+'</strong></div>').join('');
 const audit=r.path.map(x=>{const b=x.b;return tds([x.date,n(x.unitsDelta,0,true),n(b?.nav),n(b?.close),pct(x.disc),v(yi(x.flow)),v(yi(x.pnl)),v(yi(x.dist)),v(yi(x.delta)),esc(x.note)])}).join('');
 const trail=[r.path[0].a,...r.path.map(x=>x.b)].filter(Boolean);
 const diffs=trail.filter(x=>x.units&&x.rawUnits&&x.units!==x.rawUnits);
 const check=diffs.map(x=>esc(x.date)+' 投信資料 '+n(x.units,0)+' 單位，快照 '+n(x.rawUnits,0)+' 單位，差額 '+n(x.units-x.rawUnits,0,true)+'。').join(' ');
 $('detail').innerHTML='<div class="fr-line"><h2>'+esc(r.code+' '+r.name)+'</h2><span>單檔拆解 · 億元</span></div><div class="fr-grid"><div>'+bars+'</div><div class="fr-side"><p>期初規模 <b>'+n(r.openYi)+'</b>　期末規模 <b>'+n(r.endYi)+'</b></p><p>'+esc(r.note)+'</p>'+(check?'<p class="fr-warn">'+check+'</p>':'')+'</div></div>'+
 box(['資料日','單位增減','淨值','收盤','折溢價','淨申贖','投資損益','除息影響','規模增減','口徑'],audit)+
 '<details><summary>逐日來源與原值</summary>'+box(['日期','發行單位','淨資產（元）','單位淨值','原快照淨值','資料說明','出處'],trail.map(b=>tds([b.date,n(b.units,0),n(b.aum,0),n(b.nav),n(b.rawNav),esc(b.note),link(b.source,'明細')+' '+link(b.closeSource,'市價')+' '+link(b.rawSource,'快照')])).join(''))+'</details>';
}

function exportsFor(key){
 const codes=new Set(filtered.map(r=>r.code)),s=$('start').value,e=$('end').value,tag=s+'_'+e;
 const rows=all.filter(r=>codes.has(r.code)&&r.date>=dates[dates.indexOf(s)-1]&&r.date<=e);
 const events=(mode==='file'?imported.events:archive.events).filter(x=>codes.has(x.code)&&x.date>=rows.map(r=>r.date).sort()[0]&&x.date<=e);
 if(key==='csv')return csv('ETF逐日拆解_'+tag,[['來源類別','代號','名稱','投信','日期','期初元','期末元','單位增減','淨值','收盤','淨申贖元','投資損益元','除息影響元','規模增減元','查核狀態','來源'],...filtered.flatMap(r=>r.path.map(x=>[mode,r.code,r.name,r.issuer,x.date,x.open,x.end,x.unitsDelta,x.b?.nav,x.b?.close,x.flow,x.pnl,x.dist,x.delta,x.note,x.b?.source]))]);
 if(key==='prices'){
  const universe=all.filter(r=>codes.has(r.code)&&r.date>=dates[dates.indexOf(s)-1]&&r.date<=e);
  const blocked=new Set(universe.filter(r=>r.split!==false).map(r=>r.code));
  const priced=universe.filter(r=>r.close>0&&!blocked.has(r.code));
  if(!priced.length){$('message').textContent='缺可用的未調整市價。請擴大區間或改選有行情的 ETF。';return}
  if(blocked.size)$('message').textContent='區間內 '+blocked.size+' 檔分割狀態未通過，該檔整段市價不匯出。';
  return csv('ETF市價_'+tag,[['id','name','share_class','currency','basis','date','value','source'],...priced.map(r=>[r.code,r.name,'ETF','TWD','PRICE',r.date,r.close,r.closeSource||r.source])])
 }
 const output=key==='json'?F.peers(filtered,title(),s,e,mode):{schema:'tw-etf-daily/v1',rows,events};
 save((key==='json'?'ETF同業比較_':'ETF日資料_')+tag+'.json',JSON.stringify(output,null,2),'application/json')
}
function attach(){
 $('group').innerHTML=Object.keys(classes).map(x=>opt(x)).join('');
 for(const k of ['start','end','issuer','group','complete'])$(k).onchange=()=>{
  if($('end').value<$('start').value)$(k==='end'?'start':'end').value=$(k).value;
  render()
 };
 $('mode').onchange=()=>setRows();$('q').oninput=render;
 $('reset').onclick=()=>{$('q').value='';$('group').selectedIndex=0;$('issuer').selectedIndex=0;$('complete').checked=true;which='fund';focus='00919';setRows(true)};
 for(const n of [1,5,99])$('range'+n).onclick=()=>{$('start').value=dates[Math.max(1,dates.indexOf(lastChecked)+1-n)];$('end').value=lastChecked;render()};
 for(const w of ['fund','company'])$(w).onclick=()=>{which=w;render()};
 $('table').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.sort){dir=sort===b.dataset.sort?-dir:-1;sort=b.dataset.sort;render();return}
  if(which==='company'){$('issuer').value=b.dataset.code;which='fund';render();return}
  focus=b.dataset.code;const scroll=$('table').firstElementChild, top=scroll.scrollTop,left=scroll.scrollLeft;
  render();$('table').firstElementChild.scrollTo(left,top);$('detail').scrollIntoView({block:'start'})
 };
 for(const key of ['csv','json','prices','data'])$(key).onclick=()=>exportsFor(key);
 $('file').onchange=async e=>{
  let f=e.target.files[0];if(!f)return;
  try{
   if(f.size>15000000)throw Error('單檔上限 15 MB');
   let data=JSON.parse(await f.text());
   if(data.schema!=='tw-etf-daily/v1')throw Error('請使用本頁「日資料」匯出的格式');
   window.Payout.validateEvents(data.events);F.validate(data.rows,data.events);
   if(new Set(data.rows.map(x=>x.date)).size<2)throw Error('至少需要兩個交易日');
   imported=data;$('mode').querySelector('[value=file]').disabled=false;$('mode').value='file';$('reset').click();
   $('message').textContent='匯入 '+data.rows.length+' 筆，僅在此分頁試算。'
  }catch(error){$('message').textContent='沒有套用。'+error.message}finally{e.target.value=''}
 };
}
async function initialise(){
 try{
  const read=async path=>{let res=await fetch('./data/'+path,{cache:'no-store'});if(!res.ok)throw Error(path+' 未讀取');return res.json()};
  const embed=window.ETF_ARCHIVE;
  window.etfResearchReady=embed?.research||read('research.json');
  const e=await window.etfResearchReady;
  const ix=embed?.index||await read('history/index.json');
  const snapshots=embed?.snapshots||Object.fromEntries(await Promise.all(ix.dates.filter(x=>/^\d{4}-\d\d-\d\d$/.test(x.date)).slice(0,96).map(async x=>[x.date,await read('history/'+x.date+'.json')])));
  window.etfRadarSnapshots=snapshots;
  document.dispatchEvent(new Event('etf-snapshots'));
  archive=F.prepare(snapshots,e);archive.through=e.through;window.Payout.validateEvents(archive.events);
  for(const m of ['issuer','snapshot']) F.validate(F.selectRows(archive,m),archive.events);
  const status=archive.status;
  $('asof').textContent=F.coverageText(status)+(status.date>status.through?'。快捷區間截至核對日，之後日期可另選檢視缺項。':'');
  $('asof').classList.toggle('fr-stale',!!(status.warnings.length||status.staleHoldings||status.missingHoldings||status.twse!==status.date||status.tpex!==status.date||status.date>status.through));
  $('refs').innerHTML=link(e.divSource,'證交所配息清單')+'　'+link(e.splitSource,'分割及反分割')+'　'+link('https://github.com/gawain041-glitch/tw-etf-lens/tree/main/data/history','每日快照');
  attach();setRows(true);$('loading').hidden=true;$('panel').hidden=false
 }catch(e){
  if(!window.etfRadarSnapshots)document.dispatchEvent(new Event('etf-snapshots-error'));
  $('loading').textContent='無法完成資料核對，已停止試算。'+e.message
 }
}
initialise()
})();
