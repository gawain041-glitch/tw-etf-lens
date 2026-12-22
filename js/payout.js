/* Single-event yield and simple holding-period returns, based on unadjusted prices. */
(function (scope) {
  'use strict';

  const positive = n => Number.isFinite(n) && n > 0;
  const text = value => typeof value === 'string' && value.trim() !== '';
  const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
    && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
  function validSource(s) {
    if (!text(s) || !/^https?:\/\/[^\s]+$/i.test(s)) return false;
    try {
      const u = new URL(s);
      return !!u.hostname && !u.username && !u.password;
    } catch { return false; }
  }
  const classes = ['股利所得', '利息所得', '收益平準金', '已實現資本利得', '其他所得'];
  const known = ['確定', '預估'];
  function validateEvents(events) {
    if (!Array.isArray(events)) throw Error('配息資料應為陣列');
    const seen = new Set();
    for (const [i, e] of events.entries()) {
      const fail = reason => { throw Error(`配息第${i + 1} 筆，${reason}`); };
      if (!e || typeof e.code !== 'string' || !/^\d{4,6}[A-Z]?$/.test(e.code) || !text(e.name)) fail('ETF 代號或名稱無效');
      if (!validDate(e.date)) fail('除息日無效');
      if (e.payDate != null && (!validDate(e.payDate) || e.payDate < e.date)) fail('發放日無效或早於除息日');
      const key = e.code + '/' + e.date;
      if (seen.has(key)) fail(`${key} 同日重複，請核對後保留一筆`);
      seen.add(key);
      if (!positive(e.amount) || !known.includes(e.amountStatus)) fail('每單位金額或確定狀態無效');
      for (const price of [e.prevClose, e.close]) if (price != null && !positive(price)) fail('收盤價應為正數或 null');
      if (!validSource(e.source)) fail('請附上有效的公告網址');
      if (e.sourceName != null && !text(e.sourceName)) fail('來源名稱無效');
      if (e.partsStatus === '未知' && e.parts == null) continue;
      if (!known.includes(e.partsStatus) || !e.parts || typeof e.parts !== 'object' || Array.isArray(e.parts)) fail('組成資料及狀態不相符');
      let sum = 0;
      for (const [name, value] of Object.entries(e.parts)) {
        if (!classes.includes(name) || !Number.isFinite(value) || value < 0 || value > 100) fail('組成名稱或占比無效');
        sum += value;
      }
      // Five published components can each have rounding error of 0.005 percentage points.
      if (Math.abs(sum - 100) > .03000001) fail('組成占比合計應為 100%（容許差 0.03 個百分點）');
    }
    return events;
  }

  // Event cash and composition statuses are independent. Only the amount affects returns.
  function eventMetrics(e, daily) {
    const out = {yieldPct: null, pricePct: null, incomePct: null, issue: ''};
    if (!positive(e.prevClose)) return {...out, issue: '缺除息前收盤價'};
    if (daily?.split === true) return {...out, issue: '涉及分割，需校正單位'};
    out.yieldPct = e.amount / e.prevClose * 100;
    if (!positive(e.close)) return {...out, issue: '缺除息日收盤價'};
    if (daily && daily.split !== false) return {...out, issue: '分割狀態待查'};
    if (positive(daily?.close) && daily.close !== e.close) return {...out, issue: '收盤價與日資料不符'};
    out.pricePct = (e.close - e.prevClose) / e.prevClose * 100;
    if (e.amountStatus !== '確定') return {...out, issue: '預估金額未計入'};
    if (Number.isFinite(daily?.dividend) && daily.dividend !== e.amount) return {...out, issue: '配息與日資料不符'};
    out.incomePct = (e.close - e.prevClose + e.amount) / e.prevClose * 100;
    return out;
  }

  // One fund per call. A buyer at the starting close does not earn that day's distribution.
  function periodMetrics(rows, start, end, events = []) {
    const stop = issue => ({pricePct: null, incomePct: null, cash: null, issue});
    if (!validDate(start) || !validDate(end) || start >= end) return stop('請選擇較晚的期末日');
    const days = rows.filter(d => validDate(d.date) && d.date >= start && d.date <= end)
      .sort((a,b) => a.date.localeCompare(b.date));
    if (days[0]?.date !== start || days[days.length - 1]?.date !== end) return stop('缺期初或期末資料');
    const code = days[0].code;
    const byDate = new Map();
    for (const d of days) {
      if (d.code !== code) return stop('混入其他 ETF 的資料');
      if (byDate.has(d.date)) return stop(d.date + ' 資料重複');
      if (!positive(d.close)) return stop(d.date + ' 缺收盤價');
      byDate.set(d.date,d);
    }
    let cash = 0;
    for (let i = 1; i < days.length; i++) {
      const d = days[i];
      if (d.prevDate !== days[i - 1].date) return stop(d.date + ' 前一交易日未銜接');
      if (d.split !== false) return stop(d.date + (d.split === true ? ' 涉及分割，需校正單位' : ' 分割狀態待查'));
      if (!Number.isFinite(d.dividend) || d.dividend < 0) return stop(d.date + ' 除息資料待查');
      cash += d.dividend;
    }
    for (const e of events) {
      if (e.code !== code || e.date <= start || e.date > end) continue;
      const d = byDate.get(e.date);
      if (!d) return stop(e.date + ' 缺除息日資料');
      if (e.amountStatus !== '確定') return stop(e.date + ' 配息金額仍為預估');
      if (d.dividend !== e.amount) return stop(e.date + ' 配息與日資料不符');
      if ((positive(e.close) && d.close !== e.close) ||
          (positive(e.prevClose) && byDate.get(d.prevDate).close !== e.prevClose)) return stop(e.date + ' 收盤價與日資料不符');
    }
    const initial = days[0].close;
    const diff = days[days.length - 1].close - initial;
    return {pricePct: diff / initial * 100, incomePct: (diff + cash) / initial * 100, cash, issue: ''};
  }

  const escape = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
  const money = n => Number.isFinite(n) ? n.toLocaleString('zh-TW', {maximumFractionDigits: 8}) : '—';
  const pct = n => Number.isFinite(n) ? (Math.abs(n) < .005 ? '0.00' : n.toFixed(2)) + '%' : '—';
  const link = (url, label) => validSource(url)
    ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>` : '缺來源';
  const badge = (s, suffix = '') => `<small class="py-tag ${s === '確定' ? '' : 'py-pending'}">${escape(s + suffix)}</small>`;
  const option = (value, label = value) => `<option value="${escape(value)}">${escape(label)}</option>`;
  function parts(e) {
    if (!e.parts) return '<span class="py-muted">組成未揭露</span>';
    const items = classes.filter(k => e.parts[k] > 0);
    const bars = items.map(k => `<i class="py-c${classes.indexOf(k)}" style="width:${e.parts[k]}%"></i>`).join('');
    const description = items.map(k => `<span><i class="py-c${classes.indexOf(k)}"></i>${k} ${pct(e.parts[k])}</span>`).join('');
    return `${badge(e.partsStatus, '組成')}<div class="py-bar" aria-hidden="true">${bars}</div><div class="py-key">${description}</div>`;
  }
  const table = (label, headings, content) => `<div class="py-scroll" role="region" aria-label="${label}" tabindex="0"><table aria-label="${label}">
    <thead><tr>${headings.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${content}</tbody></table></div>`;

  function history(events, days, amountStatus, partsStatus) {
    const filtered = events.filter(e => (!amountStatus || e.amountStatus === amountStatus) && (!partsStatus || e.partsStatus === partsStatus));
    if (!events.length) return '<p class="py-empty">目前沒有這些 ETF 的配息公告。未收錄公告無法證明零配息。</p>';
    if (!filtered.length) return '<p class="py-empty">沒有符合所選金額及組成狀態的公告。</p>';
    const count = filtered.filter(e => e.amountStatus === '確定').length;
    const entries = filtered.map(e => {
      const m = eventMetrics(e, days.get(e.code + '/' + e.date));
      return `<tr><td><b>${e.code}</b><small>${escape(e.name)}</small></td>
        <td>${e.date}<small>${e.payDate || '發放日待查'}</small></td>
        <td>${money(e.amount)} ${badge(e.amountStatus)}<small>${e.amountStatus === '預估' ? '預估 ' : ''}${pct(m.yieldPct)}</small></td>
        <td class="py-parts">${parts(e)}</td>
        <td>${pct(m.pricePct)}<small>${money(e.prevClose)} → ${money(e.close)} 元</small></td>
        <td><b>${pct(m.incomePct)}</b>${m.issue ? `<small class="py-warning">${m.issue}</small>` : ''}</td>
        <td>${link(e.source, e.sourceName || '來源公告')}</td></tr>`;
    });
    return `<p>共 ${filtered.length} 次除息，金額已確定 ${count} 次，預估 ${filtered.length - count} 次。</p>` +
      table('配息公告與除息日表現', ['ETF','除息日／發放日','每單位元／息率','收益分配組成','當日價格報酬','當日含息報酬','查核'], entries.join(''));
  }

  function auditDays(fund, start, end) {
    const lines = fund.days.filter(d => d.date >= start && d.date <= end)
      .sort((a,b) => b.date.localeCompare(a.date))
      .map(d => `<tr><td>${d.date}${d.date === start ? '（期初）' : ''}</td>
        <td>${validDate(d.prevDate) ? d.prevDate : '待查'}</td><td>${money(d.close)}</td>
        <td>${money(d.dividend)}</td><td>${d.split === false ? '無' : d.split === true ? '有' : '待查'}</td>
        <td>${link(d.source,'日資料')}</td></tr>`);
    return `<details><summary>查核 ${escape(fund.code)} 每日收盤、配息及來源</summary>
      ${table('逐日查核', ['交易日','前一交易日','收盤（元）','每單位配息（元）','單位分割','來源'],lines.join(''))}</details>`;
  }

  function periods(funds, start, end, events) {
    if (!funds.length) return '<p class="py-empty">沒有逐日收盤資料，暫無法比較期間報酬。</p>';
    if (!start || !end || start === end) return '<p class="py-empty">至少需要兩個不同交易日的資料。</p>';
    if (start > end) return '<p class="py-empty">請選擇晚於期初的日期。</p>';
    let complete = 0;
    const lines = funds.map(f => {
      const m = periodMetrics(f.days, start, end, events);
      if (!m.issue) complete++;
      const first = f.days.find(d => d.date === start);
      const last = f.days.find(d => d.date === end);
      return `<tr><td><b>${escape(f.code)}</b><small>${escape(f.name)}</small></td>
        <td>${money(first?.close)} → ${money(last?.close)}</td><td>${money(m.cash)}</td>
        <td>${pct(m.pricePct)}</td><td><b>${pct(m.incomePct)}</b></td>
        <td>${m.issue ? `<small class="py-warning">${escape(m.issue)}</small>` : '逐日銜接'}
          <small>${link(first?.source, '期初')} · ${link(last?.source, '期末')}</small></td></tr>`;
    });
    const audit = funds.length === 1 ? auditDays(funds[0],start,end) : '<p>選取單一 ETF 可展開逐日資料與來源。</p>';
    return `<p>同期間可比較 ${complete}／${funds.length} 檔。金額累計以除息日為準。</p>` +
      table('價格與含息報酬比較', ['ETF','期初 → 期末（元）','每單位配息（元）','價格報酬','含息未再投入','資料查核'],lines.join('')) + audit;
  }

  const styles = `<style>
    .py-wrap{color:var(--ink,#122d2d);font-variant-numeric:tabular-nums}
    .py-wrap section{margin:1rem 0;padding:clamp(.9rem,2vw,1.5rem);border:1px solid var(--line,#d7e5e1);border-radius:1rem;background:white}
    .py-wrap h2,.py-wrap h3{margin:0;line-height:1.4}
    .py-wrap h2{font-size:1.5rem}.py-wrap h3{font-size:1.18rem}
    .py-wrap p,.py-wrap small,.py-wrap .py-muted{color:var(--muted,#4a6361);font-size:.9rem;line-height:1.6}
    .py-wrap p{margin:.45rem 0}.py-wrap small{display:block}
    .py-wrap .py-tools{display:flex;align-items:center;gap:.8rem;flex-wrap:wrap;margin:.8rem 0}
    .py-wrap label{font-size:.88rem;font-weight:600;max-width:100%}
    .py-wrap select,.py-wrap input{display:block;border:1px solid #a9c9bd;background:white;border-radius:.55rem;padding:.48rem .65rem;margin-top:.2rem;font-size:.95rem;font-weight:400;max-width:100%}
    .py-wrap .py-scroll{overflow:auto;max-height:30rem;border:1px solid var(--line,#d7e5e1);border-radius:.7rem;margin-top:.85rem}
    .py-wrap table{width:100%;font-size:.9rem;border-collapse:collapse}
    .py-wrap td,.py-wrap th{text-align:right;padding:.72rem .6rem;border-bottom:1px solid var(--line,#d7e5e1);white-space:nowrap}
    .py-wrap th{background:#eff7f4;font-size:.88rem;position:sticky;top:0;z-index:1}
    .py-wrap td:first-child,.py-wrap th:first-child,.py-wrap .py-parts{text-align:left}
    .py-wrap td:first-child small{min-width:7rem;max-width:10rem;white-space:normal;overflow-wrap:anywhere}
    .py-wrap td:last-child{white-space:normal;min-width:6rem;overflow-wrap:anywhere}
    .py-wrap .py-tag{display:inline-block;font-size:.81rem;background:#e2f4ec;color:#005640;padding:.04rem .4rem;border-radius:.35rem}
    .py-wrap .py-pending{background:#fff2d9;color:#754800}
    .py-wrap .py-bar{display:flex;height:.42rem;min-width:10rem;border-radius:.22rem;overflow:hidden;margin:.35rem 0;background:#ebefee}
    .py-wrap .py-key{display:flex;flex-direction:column;gap:.08rem;font-size:.875rem}
    .py-wrap .py-key i{display:inline-block;width:.55rem;height:.55rem;border-radius:50%;margin-right:.3rem}
    .py-wrap .py-c0{background:#00735d}.py-wrap .py-c1{background:#569cad}.py-wrap .py-c2{background:#bd6d1f}
    .py-wrap .py-c3{background:#605e9b}.py-wrap .py-c4{background:#7b8485}
    .py-wrap .py-warning{color:#825100;max-width:12rem;white-space:normal}
    .py-wrap .py-empty{padding:.85rem 1rem;background:#f3f8f6;border-radius:.65rem}
    .py-wrap a,.py-wrap summary{color:var(--accent,#006652);font-weight:600;cursor:pointer}
    .py-wrap details{font-size:.9rem;margin-top:1rem}.py-wrap a{text-decoration:underline;text-underline-offset:.17rem}
    @media(max-width:600px){.py-wrap .py-tools{gap:.45rem}.py-wrap td,.py-wrap th{padding:.55rem .45rem}}
  </style>`;

  function render(root, {rows = [], events = []} = {}) {
    if (!root) return;
    const funds = new Map(), days = new Map(), dates = new Set();
    let error = '';
    try { validateEvents(events); }
    catch (err) { error = err.message; events = []; }
    function fund(record) {
      if (!funds.has(record.code)) funds.set(record.code, {code:record.code,name:record.name,issuer:record.issuer,days:[]});
      return funds.get(record.code);
    }
    for (const d of Array.isArray(rows) ? rows : []) {
      if (!d || !validDate(d.date) || !text(d.code)) continue;
      fund(d).days.push(d);
      days.set(d.code + '/' + d.date, d);
      dates.add(d.date);
    }
    const historyEvents = [...events].sort((a,b) => b.date.localeCompare(a.date) || a.code.localeCompare(b.code));
    historyEvents.forEach(fund);
    const universe = [...funds.values()].sort((a,b) => a.code.localeCompare(b.code));
    const ordered = [...dates].sort();
    const endpoints = ordered.map(d => option(d)).join('') || option('', '無日資料');
    const options = known.map(s => option(s)).join('');
    root.innerHTML = styles + `<div class="py-wrap">
      <h2>配息來源與含息表現</h2>
      <p>配息率不等於投資報酬率。每次配發金額與來源組成分開標示，實際組成以收益分配通知書為準。</p>
      <div class="py-tools">
        <label>搜尋 ETF<input type="search" data-py="search" placeholder="代號、名稱或投信" autocomplete="off"></label>
        <label>查看單一 ETF<select data-py="code">${option('', '全部 ETF')}${universe.map(f => option(f.code, f.code + ' ' + (f.name || ''))).join('')}</select></label>
      </div>
      <section>
        <h3>歷次配息與組成</h3>
        <div class="py-tools"><label>配發金額<select data-py="amount">${option('', '全部狀態')}${options}</select></label>
          <label>來源組成<select data-py="parts">${option('', '全部狀態')}${options}${option('未知', '未揭露')}</select></label></div>
        <div data-py="history" aria-live="polite"></div>
        <details><summary>如何解讀單次息率與組成</summary>
          <p>單次息率為每單位配息除以除息前一交易日收盤價，不推算年化。當日價格報酬以除息前收盤價為起點，含息報酬另加本次確定配息。價格取自事件所附資料，假設當天沒有單位分割或合併。</p>
          <p>色帶顯示各項來源占本次配息的比重，僅列非零項目。不同來源無法單獨判定配息能否持續。可對照 ${link('https://www.twse.com.tw/zh/ETFortune/dividendList','證交所配息清單')} 及各投信公告。</p>
        </details>
      </section>
      <section>
        <h3>同期間價格與含息報酬</h3>
        <p>以期初收盤買入、期末收盤持有計算。配息保留現金，未再投入，未扣稅費。上方公告狀態篩選不影響期間試算。</p>
        <div class="py-tools"><label>期初收盤日<select data-py="start">${endpoints}</select></label>
          <label>期末收盤日<select data-py="end">${endpoints}</select></label></div>
        <div data-py="period" aria-live="polite"></div>
        <details><summary>報酬公式與缺值處理</summary>
          <p>價格報酬＝（期末收盤價－期初收盤價）÷ 期初收盤價。含息報酬＝（期末收盤價－期初收盤價＋期間每單位配息）÷ 期初收盤價。</p>
          <p>只計期初之後至期末當日已除息的確定金額，含尚未發放的應收配息。以每日資料核算，遇到交易日銜接、分割、除息或價格問題時停算，缺值以「—」表示。</p>
        </details>
      </section>
    </div>`;
    const field = id => root.querySelector(`[data-py="${id}"]`);
    field('end').value = ordered[ordered.length - 1] || '';
    function update() {
      const term = field('search').value.trim().toLowerCase();
      const code = field('code').value;
      const selected = universe.filter(f => (!code || code === f.code)
        && [f.code, f.name, f.issuer].some(v => String(v || '').toLowerCase().includes(term)));
      const codes = new Set(selected.map(f => f.code));
      const filtered = historyEvents.filter(e => codes.has(e.code));
      const warning = error ? `<p class="py-warning" role="alert">公告待核，暫停試算。${escape(error)}</p>` :
        (!selected.length && universe.length ? '<p class="py-empty">沒有符合篩選的 ETF，請清除搜尋或改選全部 ETF。</p>' : '');
      field('history').innerHTML = warning || history(filtered, days, field('amount').value, field('parts').value);
      field('period').innerHTML = warning || periods(selected.filter(f => f.days.length), field('start').value, field('end').value, filtered);
    }
    field('search').addEventListener('input',update);
    for (const key of ['code','amount','parts','start','end']) field(key).addEventListener('change',update);
    update();
  }

  const api = {validateEvents, eventMetrics, periodMetrics, render};
  if (scope) scope.Payout = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? null : window);
