import {
  aggregateByIssuer,
  analyzePortfolio,
  compareFundSnapshots,
  getPopularStocks,
  normalizeText,
  parseCustomEtfCsv,
  reverseLookupStock,
} from "./analytics.js";

const MAX_POSITIONS = 8;
const INITIAL_CHOICES_LIMIT = 10;
const INITIAL_HOLDINGS_LIMIT = 30;
const STORAGE_POSITIONS_KEY = "tw_etf_lens_positions_v1";
const STORAGE_CUSTOM_FUNDS_KEY = "tw_etf_lens_custom_funds_v1";

const state = {
  view: "portfolio",
  historyIndex: null, // { latest, dates: [...] }
  snapshotCache: new Map(), // dateKey -> snapshot object
  selectedDateKey: "latest", // "latest" or "YYYY-MM-DD"
  snapshot: null,
  prevSnapshot: null, // previous day snapshot for competitor diffs
  customFunds: {},
  funds: {},
  positions: [], // [{ code, amountStr }]
  searchQuery: "",
  portfolioIssuerFilter: "all",
  strategyFilter: "all",
  showAllChoices: false,
  includeDerivatives: true,
  holdingFilter: "",
  showAllHoldings: false,
  sortKey: "weight",
  sortDir: "desc",
  expandedStocks: new Set(),
  expandedPairs: new Set(),
  lookupQuery: "",
  universeIssuerFilter: "all",
  universeStrategyFilter: "all",
  diffFundCode: "00406A",
  diffBaseDate: "",
  diffFilter: "changed",
  lastAnalysis: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtPct(val, digits = 2) {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `${val.toFixed(digits)}%`;
}

function fmtSignedPct(val, digits = 2, suffix = "%") {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(digits)}${suffix}`;
}

function fmtCurrency(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return Math.round(val).toLocaleString("zh-TW");
}

function fmtAum(aumYi) {
  if (!aumYi || aumYi <= 0) return "自訂";
  return `${Number(aumYi).toLocaleString("zh-TW", { maximumFractionDigits: 1 })} 億`;
}

function fmtSignedAum(delta) {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return "—";
  if (Math.abs(delta) < 0.005) return "0.0 億";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toLocaleString("zh-TW", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} 億`;
}

function shortDate(iso) {
  if (!iso || iso.length < 10) return iso || "";
  return iso.slice(5);
}

function signClass(val) {
  if (val === null || val === undefined || !Number.isFinite(val) || Math.abs(val) < 1e-6) return "muted";
  return val > 0 ? "gain" : "loss";
}

function formatQuoteDateSummary(quotes) {
  if (!quotes) return "";
  const tw = quotes.twseDate || "";
  const tp = quotes.tpexDate || "";
  if (tw && tp && tw !== tp) {
    return `上市行情 ${tw} · 上櫃行情 ${tp}`;
  }
  const single = tw || tp || quotes.date || "";
  return single ? `上市／上櫃收盤行情 ${single}` : "";
}

let toastTimer = null;
function showToast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

function getSortedFundsList() {
  return Object.values(state.funds).sort((a, b) => {
    const rankA = a.aumRank || 999;
    const rankB = b.aumRank || 999;
    if (rankA !== rankB) return rankA - rankB;
    return String(a.code).localeCompare(String(b.code));
  });
}

function getUniqueIssuers() {
  const { issuers } = aggregateByIssuer(state.funds);
  return issuers.map((x) => x.issuer);
}

function loadCustomFunds() {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_FUNDS_KEY);
    state.customFunds = raw ? JSON.parse(raw) : {};
  } catch {
    state.customFunds = {};
  }
}

function saveCustomFunds() {
  try {
    localStorage.setItem(STORAGE_CUSTOM_FUNDS_KEY, JSON.stringify(state.customFunds));
  } catch {}
}

function mergeFunds() {
  const base = (state.snapshot && state.snapshot.funds) || {};
  state.funds = { ...base, ...state.customFunds };
}

function savePositions() {
  try {
    localStorage.setItem(STORAGE_POSITIONS_KEY, JSON.stringify(state.positions));
  } catch {}
}

function loadInitialPositions() {
  const params = new URLSearchParams(window.location.search);
  const pParam = params.get("p");
  if (pParam) {
    const parsed = [];
    for (const part of pParam.split(",")) {
      const [codeRaw, amtRaw] = part.split(":");
      const code = (codeRaw || "").trim().toUpperCase();
      if (!code || !state.funds[code]) continue;
      if (parsed.some((x) => x.code === code)) continue;
      const amt = Number(amtRaw);
      parsed.push({ code, amountStr: Number.isFinite(amt) && amt > 0 ? String(amt) : "100000" });
      if (parsed.length >= MAX_POSITIONS) break;
    }
    if (parsed.length > 0) {
      state.positions = parsed;
      return;
    }
  }

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_POSITIONS_KEY) || "[]");
    if (Array.isArray(saved) && saved.length > 0) {
      const valid = saved.filter((x) => x && state.funds[x.code]).slice(0, MAX_POSITIONS);
      if (valid.length > 0) {
        state.positions = valid;
        return;
      }
    }
  } catch {}

  const defaults = ["0050", "00878"].filter((c) => state.funds[c]);
  if (defaults.length > 0) {
    state.positions = defaults.map((code) => ({ code, amountStr: "100000" }));
  }
}

/* ==================== DATA LOADING & HISTORY ==================== */

async function fetchHistoryIndex(bustCache = false) {
  try {
    const url = bustCache ? `./data/history/index.json?t=${Date.now()}` : "./data/history/index.json";
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    state.historyIndex = await res.json();
    return state.historyIndex;
  } catch {
    return null;
  }
}

async function fetchSnapshotByKey(dateKey, bustCache = false) {
  if (!bustCache && state.snapshotCache.has(dateKey)) {
    return state.snapshotCache.get(dateKey);
  }
  const basePath = dateKey === "latest" ? "./data/snapshot.json" : `./data/history/${dateKey}.json`;
  const url = bustCache ? `${basePath}?t=${Date.now()}` : basePath;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`無法載入快照 ${dateKey} (${res.status})`);
  const data = await res.json();
  state.snapshotCache.set(dateKey, data);
  return data;
}

function getEffectiveCurrentDate() {
  if (state.selectedDateKey !== "latest") return state.selectedDateKey;
  return (
    (state.historyIndex && state.historyIndex.latest) ||
    (state.snapshot && state.snapshot.rankingDate) ||
    ""
  );
}

function findPreviousDate(currDate) {
  const dates = (state.historyIndex && state.historyIndex.dates) || [];
  const idx = dates.findIndex((d) => d.date === currDate);
  if (idx >= 0 && idx + 1 < dates.length) return dates[idx + 1].date;
  const older = dates.find((d) => d.date < currDate);
  return older ? older.date : "";
}

async function activateSnapshot(dateKey, bustCache = false) {
  state.selectedDateKey = dateKey;
  state.snapshot = await fetchSnapshotByKey(dateKey, bustCache);
  mergeFunds();

  const currDate = getEffectiveCurrentDate();
  const prevDate = findPreviousDate(currDate);
  if (prevDate) {
    try {
      state.prevSnapshot = await fetchSnapshotByKey(prevDate, false);
    } catch {
      state.prevSnapshot = null;
    }
    if (!state.diffBaseDate || state.diffBaseDate === currDate) {
      state.diffBaseDate = prevDate;
    }
  } else {
    state.prevSnapshot = null;
    state.diffBaseDate = "";
  }

  if (!state.funds[state.diffFundCode]) {
    const first = getSortedFundsList()[0];
    if (first) state.diffFundCode = first.code;
  }
}

/* ==================== RENDERING ==================== */

function renderHeaderAndFilters() {
  const snap = state.snapshot;
  if (!snap) return;

  // Snapshot Date Selector in Header
  const sel = $("snapshotDateSelect");
  const dates = (state.historyIndex && state.historyIndex.dates) || [];
  const latestLabel = snap.rankingDate || snap.latestHoldingDate || "最新";
  if (dates.length > 0) {
    sel.innerHTML = dates
      .map((d, idx) => {
        const key = idx === 0 ? "latest" : d.date;
        const label = idx === 0 ? `最新快照 ${d.date}` : `歷史快照 ${d.date}`;
        return `<option value="${escapeHtml(key)}">${escapeHtml(label)}</option>`;
      })
      .join("");
    sel.value = state.selectedDateKey;
  } else {
    sel.innerHTML = `<option value="latest">基準日 ${escapeHtml(latestLabel)}</option>`;
  }

  // Historical view banner
  const banner = $("historyModeBanner");
  if (state.selectedDateKey !== "latest") {
    $("historyModeText").textContent = `目前正在檢視歷史快照：${state.selectedDateKey}（所有持股、規模、重疊與行情均對應當日歸檔資料）。`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  // Coverage line
  const stats = snap.stats || {};
  const customCount = Object.keys(state.customFunds).length;
  const customSuffix = customCount > 0 ? ` ＋ 自訂 ${customCount} 檔` : "";
  const issuersCount = stats.issuerCount || getUniqueIssuers().length;
  const histDays = dates.length;
  $("coverageText").textContent =
    `收錄台股 AUM 前 ${stats.totalFunds || 0} 大 ETF（${issuersCount} 家投信 · 被動 ${stats.passiveCount || 0}、主動 ${stats.activeCount || 0}）${customSuffix}，` +
    `完整股票與期貨明細 ${stats.completeCount || 0} 檔` +
    `${histDays > 0 ? `，已歸檔 ${histDays} 日歷史快照` : ""}。每次可分析 1～${MAX_POSITIONS} 檔。`;

  // Populate issuer dropdowns
  const issuers = getUniqueIssuers();
  const optionsHtml =
    `<option value="all">全部投信（${issuers.length} 家）</option>` +
    issuers.map((iss) => `<option value="${escapeHtml(iss)}">${escapeHtml(iss)}</option>`).join("");

  const pSel = $("portfolioIssuerFilter");
  pSel.innerHTML = optionsHtml;
  pSel.value = issuers.includes(state.portfolioIssuerFilter) ? state.portfolioIssuerFilter : "all";

  const uSel = $("universeIssuerFilter");
  uSel.innerHTML = optionsHtml;
  uSel.value = issuers.includes(state.universeIssuerFilter) ? state.universeIssuerFilter : "all";

  // Universe meta
  const genAt = snap.generatedAt ? snap.generatedAt.replace("T", " ").slice(0, 16) : "";
  const quoteText = formatQuoteDateSummary(snap.quotes);
  $("universeMeta").textContent =
    `規模排名日 ${snap.rankingDate || "—"} · ${quoteText || "—"} · 快照產出 ${genAt}`;
}

function renderChoices() {
  const container = $("etfChoices");
  const q = normalizeText(state.searchQuery);
  const selectedCodes = new Set(state.positions.map((p) => p.code));
  const atLimit = state.positions.length >= MAX_POSITIONS;

  const matched = getSortedFundsList().filter((f) => {
    if (state.strategyFilter !== "all" && f.strategy !== state.strategyFilter) return false;
    if (state.portfolioIssuerFilter !== "all" && (f.issuer || "") !== state.portfolioIssuerFilter) return false;
    if (!q) return true;
    const hay = normalizeText(`${f.code} ${f.name} ${f.fullName || ""} ${f.issuer || ""} ${f.strategy} ${f.market}`);
    return hay.includes(q);
  });

  if (matched.length === 0) {
    container.innerHTML = `<span class="muted" style="font-size:0.9rem;">沒有符合條件的台股 ETF，可試試切換「反查個股」搜尋公司名稱。</span>`;
    return;
  }

  const visible =
    state.showAllChoices || q || state.portfolioIssuerFilter !== "all"
      ? matched
      : matched.slice(0, INITIAL_CHOICES_LIMIT);

  const html = visible
    .map((f) => {
      const isAdded = selectedCodes.has(f.code);
      const noHoldings = !(f.stocks && f.stocks.length > 0);
      const disabled = isAdded || noHoldings || atLimit;
      const suffix = isAdded ? "（已加入）" : noHoldings ? "（持股待補）" : "";
      const aumTag = f.aumYi > 0 ? `<span class="chip-aum">${Math.round(f.aumYi).toLocaleString()}億</span>` : `<span class="chip-aum">自訂</span>`;
      const derivTag =
        f.derivativesSum >= 2 ? `<span class="badge badge-deriv">期${Math.round(f.derivativesSum)}%</span>` : "";
      return `<button type="button" class="chip" data-add-code="${escapeHtml(f.code)}" ${disabled ? "disabled" : ""}>
        <span>${escapeHtml(f.code)} ${escapeHtml(f.name)}${suffix}</span>
        ${derivTag}
        ${isAdded ? "" : aumTag}
      </button>`;
    })
    .join("");

  const toggleBtn =
    !q && state.portfolioIssuerFilter === "all" && matched.length > INITIAL_CHOICES_LIMIT
      ? `<button type="button" class="chip chip-toggle" id="toggleChoicesBtn">${
          state.showAllChoices ? "收合清單" : `顯示全部 ${matched.length} 檔`
        }</button>`
      : "";

  container.innerHTML = html + toggleBtn;
}

function renderPositions() {
  const container = $("positionsContainer");
  if (state.positions.length === 0) {
    container.innerHTML = `<div class="empty-state">尚未加入任何 ETF。請點選上方標籤或示範組合開始透視現股與期貨曝險。</div>`;
    return;
  }

  container.innerHTML = state.positions
    .map((pos) => {
      const f = state.funds[pos.code];
      if (!f) return "";
      const badgeClass = f.isCustom
        ? "badge badge-custom"
        : f.strategy === "主動式"
        ? "badge badge-active"
        : "badge";
      const derivPill =
        f.derivativesSum >= 0.5
          ? `<span class="badge badge-deriv">期貨 ${f.derivativesSum.toFixed(1)}%</span>`
          : "";
      return `<div class="position-row" data-pos-code="${escapeHtml(pos.code)}">
        <div class="position-info">
          <div class="position-code">
            <span>${escapeHtml(f.code)}</span>
            <span class="${badgeClass}">${escapeHtml(f.strategy)}</span>
            ${f.issuer ? `<span class="badge badge-issuer">${escapeHtml(f.issuer)}</span>` : ""}
            ${derivPill}
            ${f.aumRank && f.aumRank <= 30 ? `<span class="muted" style="font-size:0.78rem;font-weight:500;">AUM #${f.aumRank}</span>` : ""}
          </div>
          <div class="position-name">${escapeHtml(f.name)}</div>
        </div>
        <div class="position-controls">
          <div class="amount-wrap">
            <label for="amt-${escapeHtml(pos.code)}">市值（NT$）</label>
            <input
              id="amt-${escapeHtml(pos.code)}"
              class="amount-input"
              type="number"
              inputmode="decimal"
              min="1"
              step="any"
              placeholder="輸入金額"
              value="${escapeHtml(pos.amountStr)}"
              data-amount-code="${escapeHtml(pos.code)}"
            >
          </div>
          <button type="button" class="btn btn-sm" data-quick-add="${escapeHtml(pos.code)}" title="增加 10 萬">+10萬</button>
          <button type="button" class="btn btn-sm" data-remove-code="${escapeHtml(pos.code)}">刪除</button>
        </div>
      </div>`;
    })
    .join("");
}

function renderAnalysis() {
  const hint = $("validationHint");
  const resultsEl = $("resultsContainer");

  if (state.positions.length === 0) {
    hint.classList.add("hidden");
    resultsEl.classList.add("hidden");
    state.lastAnalysis = null;
    renderSources();
    return;
  }

  const parsedPositions = state.positions.map((p) => ({
    code: p.code,
    amount: Number(p.amountStr),
  }));
  const hasInvalid = parsedPositions.some((p) => !Number.isFinite(p.amount) || p.amount <= 0);

  if (hasInvalid) {
    hint.textContent = "請確認每檔 ETF 的市值皆為大於零的有效金額。";
    hint.classList.remove("hidden");
    resultsEl.classList.add("hidden");
    state.lastAnalysis = null;
    renderSources();
    return;
  }

  hint.classList.add("hidden");
  const analysis = analyzePortfolio(
    parsedPositions,
    state.funds,
    state.snapshot ? state.snapshot.quotes : null,
    { includeDerivatives: state.includeDerivatives }
  );
  state.lastAnalysis = analysis;

  if (!analysis) {
    resultsEl.classList.add("hidden");
    renderSources();
    return;
  }

  resultsEl.classList.remove("hidden");

  // 1. Summary KPI cards
  const derivNote =
    analysis.totalDerivativesWeight > 0
      ? ` ＋ ${analysis.derivativeHoldings.length} 項期貨部位`
      : "";
  $("summaryTotalText").textContent =
    `組合總市值 NT$${fmtCurrency(analysis.totalAmount)} · 共 ${analysis.stockHoldings.length} 家公司${derivNote}`;

  const top1Text = analysis.top1 ? fmtPct(analysis.top1.weight) : "—";
  const top1Label = analysis.top1 && analysis.top1.isDerivative ? "最大單一曝險（期貨）" : "最大單一曝險";
  const top1Sub = analysis.top1
    ? `${analysis.top1.name} (${analysis.top1.ticker}) · NT$${fmtCurrency(analysis.top1.value)}`
    : "—";

  const exposureBreakdownText =
    analysis.totalDerivativesWeight > 0
      ? `總市場曝險 ${fmtPct(analysis.totalGrossExposure)}（現股 ${fmtPct(analysis.totalEquityWeight)} ＋ 期貨 ${fmtPct(analysis.totalDerivativesWeight)}）`
      : `現股部位合計 ${fmtPct(analysis.totalEquityWeight)}`;

  const sharedSub =
    analysis.positions.length >= 2
      ? `至少兩檔同時持有（現股共 ${analysis.stockHoldings.length} 家）`
      : "加入兩檔以上 ETF 即可檢視重疊";

  const derivCardHtml =
    analysis.totalDerivativesWeight > 0
      ? `<div class="stat-card stat-card-deriv">
          <div class="stat-label">期貨／衍生性曝險</div>
          <div class="stat-value num">${escapeHtml(fmtPct(analysis.totalDerivativesWeight))}</div>
          <div class="stat-note">約 NT$${fmtCurrency(analysis.totalDerivativesValue)} · ${analysis.derivativeHoldings.length} 項合約</div>
        </div>`
      : "";

  $("summaryStats").innerHTML = `
    <div class="stat-card">
      <div class="stat-label">${escapeHtml(top1Label)}</div>
      <div class="stat-value num">${escapeHtml(top1Text)}</div>
      <div class="stat-note">${escapeHtml(top1Sub)}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">前五大合計曝險</div>
      <div class="stat-value num">${escapeHtml(fmtPct(analysis.top5Weight))}</div>
      <div class="stat-note">${escapeHtml(exposureBreakdownText)}</div>
    </div>
    ${derivCardHtml}
    <div class="stat-card">
      <div class="stat-label">共同持有公司數</div>
      <div class="stat-value num">${analysis.positions.length >= 2 ? `${analysis.sharedCount} 家` : "—"}</div>
      <div class="stat-note">${escapeHtml(sharedSub)}</div>
    </div>
  `;

  // Contextual notices
  const notices = [];
  if (analysis.quoteDatesDiffer) {
    notices.push({
      warn: true,
      text: `注意：上市行情基準日（${analysis.twseDate}）與上櫃行情基準日（${analysis.tpexDate}）不同，個股漲跌已於各列分別標註所屬市場與日期。`,
    });
  }
  if (analysis.hasDifferentDates) {
    notices.push({
      warn: false,
      text: `各檔 ETF 持股基準日不同（${analysis.holdingDates[0]} ～ ${analysis.holdingDates[analysis.holdingDates.length - 1]}），因各投信公告時間略有差異，試算以該快照最新明細為準。`,
    });
  }
  if (analysis.totalGrossExposure > 100.5) {
    notices.push({
      warn: false,
      text: `所選組合因持有期貨多單，現股（${fmtPct(analysis.totalEquityWeight)}）＋期貨（${fmtPct(analysis.totalDerivativesWeight)}）合計總曝險達 ${fmtPct(analysis.totalGrossExposure)}（高於 100%）。`,
    });
  }
  if (analysis.hasIncomplete) {
    notices.push({
      warn: false,
      text: "部分自訂 ETF 為不完整持股，個股曝險與排名僅供估算。",
    });
  }

  $("summaryNotices").innerHTML = notices
    .map((n) => `<div class="notice ${n.warn ? "notice-warn" : ""}">${escapeHtml(n.text)}</div>`)
    .join("");

  // 2. Top 10 horizontal exposure bar chart
  const top10 = analysis.holdings.slice(0, 10);
  const maxW = top10.length > 0 ? Math.max(top10[0].weight, 1) : 1;
  const chartScope = state.includeDerivatives && analysis.totalDerivativesWeight > 0 ? "（含期貨曝險）" : "（僅現股）";
  $("topBarsChart").innerHTML =
    `<div class="bar-chart-title">
      <span>前 ${top10.length} 大標的實際曝險佔比 ${chartScope}</span>
      ${
        state.includeDerivatives && analysis.totalDerivativesWeight > 0
          ? `<span style="font-size:0.78rem; font-weight:500;"><span class="badge badge-deriv">琥珀色＝期貨部位</span></span>`
          : ""
      }
    </div>` +
    top10
      .map((h) => {
        const pctWidth = Math.max(2, (h.weight / maxW) * 100);
        const fillCls = h.isDerivative ? "bar-fill bar-fill-deriv" : "bar-fill";
        const tag = h.isDerivative ? `<span class="badge badge-deriv" style="margin-right:0.25rem;">期貨</span>` : "";
        return `<div class="bar-row">
          <div class="bar-label" title="${escapeHtml(h.name)} (${escapeHtml(h.ticker)})">${tag}${escapeHtml(h.name)} <span class="muted">${escapeHtml(h.ticker)}</span></div>
          <div class="bar-track"><div class="${fillCls}" style="width:${pctWidth.toFixed(1)}%"></div></div>
          <div class="bar-val num">${fmtPct(h.weight)}</div>
        </div>`;
      })
      .join("");

  // 3. Holdings table header metadata (explicit per-market quote dates!)
  const quoteSummary = formatQuoteDateSummary(state.snapshot ? state.snapshot.quotes : null);
  const impactHtml =
    analysis.totalReturnImpact !== null
      ? `單日現股價格貢獻估算 <span class="${signClass(analysis.totalReturnImpact)}">${fmtSignedPct(
          analysis.totalReturnImpact,
          2,
          " 個百分點"
        )}</span> · 涵蓋組合市值 ${fmtPct(analysis.quotedWeightSum)}`
      : "暫無現股收盤漲跌資料";
  $("holdingsMeta").innerHTML = `${impactHtml}${quoteSummary ? ` · ${escapeHtml(quoteSummary)}` : ""}`;

  // Sync derivative toggle pills
  document.querySelectorAll("[data-deriv-mode]").forEach((btn) => {
    const wantInclude = btn.dataset.derivMode === "include";
    btn.classList.toggle("is-active", wantInclude === state.includeDerivatives);
  });

  renderHoldingsTable(analysis);
  renderOverlapTable(analysis);
  renderSources();
}

function renderHoldingsTable(analysis) {
  const filterQ = normalizeText(state.holdingFilter);
  let rows = analysis.holdings.filter((h) => {
    if (!filterQ) return true;
    const typeLabel = h.isDerivative ? "期貨 衍生性" : "現股";
    return normalizeText(`${h.ticker} ${h.name} ${typeLabel}`).includes(filterQ);
  });

  const dir = state.sortDir === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    const va = a[state.sortKey];
    const vb = b[state.sortKey];
    if (va === null && vb === null) return b.weight - a.weight;
    if (va === null) return 1;
    if (vb === null) return -1;
    return (va - vb) * dir;
  });

  document.querySelectorAll(".sort-btn").forEach((btn) => {
    const key = btn.dataset.sort;
    const baseLabel = { weight: "權重", returnPct: "個股漲跌", impact: "報酬貢獻" }[key] || key;
    if (key === state.sortKey) {
      btn.classList.add("is-sorted");
      btn.textContent = `${baseLabel} ${state.sortDir === "desc" ? "↓" : "↑"}`;
    } else {
      btn.classList.remove("is-sorted");
      btn.textContent = baseLabel;
    }
  });

  const visible =
    state.showAllHoldings || filterQ
      ? rows
      : rows.slice(0, INITIAL_HOLDINGS_LIMIT);

  const tbody = $("holdingsBody");
  if (visible.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">找不到符合「${escapeHtml(state.holdingFilter)}」的標的。</td></tr>`;
    $("holdingsMoreWrap").innerHTML = "";
    return;
  }

  tbody.innerHTML = visible
    .map((h) => {
      const rowKey = `${h.isDerivative ? "D" : "S"}:${h.ticker}`;
      const isExpanded = state.expandedStocks.has(rowKey);
      const contribLines = h.breakdown
        .filter((b) => b.fundWeight > 0)
        .map((b) => `<span>${escapeHtml(b.code)} ${b.portfolioWeight.toFixed(2)}%</span>`)
        .join("");

      const marketLabel = h.market === "TWSE" ? "上市" : h.market === "TPEx" ? "上櫃" : "";
      const mktTag =
        !h.isDerivative && analysis.quoteDatesDiffer && marketLabel && h.quoteDate
          ? `<div class="mkt-tag">${marketLabel} ${shortDate(h.quoteDate)}</div>`
          : "";

      const retCell = h.isDerivative
        ? `<span class="muted">—</span><span class="ticker-sub">期貨合約</span>`
        : h.returnPct !== null
        ? `<span class="${signClass(h.returnPct)}">${fmtSignedPct(h.returnPct)}</span>${mktTag}`
        : h.price
        ? `<span class="muted">除權息／無比價</span>${mktTag}`
        : `<span class="muted">—</span>`;

      let detailRow = "";
      if (isExpanded) {
        const cards = h.breakdown
          .map((b) => {
            if (b.fundWeight > 0) {
              return `<div class="detail-card">
                <strong>${escapeHtml(b.code)} ${escapeHtml(b.name)}</strong>
                <div>基金內權重：<span class="num">${fmtPct(b.fundWeight)}</span></div>
                <div>對組合貢獻：<span class="num">${fmtPct(b.portfolioWeight)}</span>（NT$${fmtCurrency(b.value)}）</div>
              </div>`;
            }
            return `<div class="detail-card muted">
              <strong>${escapeHtml(b.code)} ${escapeHtml(b.name)}</strong>
              <div>${b.complete ? (h.isDerivative ? "當日無此期貨部位" : "當日無此股票") : "未列於已匯入明細"}</div>
            </div>`;
          })
          .join("");
        detailRow = `<tr class="detail-row"><td colspan="6"><div class="detail-grid">${cards}</div></td></tr>`;
      }

      const badgeHtml = h.isDerivative
        ? `<span class="badge badge-deriv" style="margin-right:0.35rem;">期貨</span>`
        : "";
      const subText = h.isDerivative
        ? `${h.ticker} · 衍生性商品曝險`
        : `${h.ticker}${marketLabel ? ` (${marketLabel})` : ""}${h.price ? ` · 收盤 ${h.price}` : ""}`;

      return `<tr>
        <td>
          ${badgeHtml}<button type="button" class="row-btn" data-toggle-stock="${escapeHtml(rowKey)}" aria-expanded="${isExpanded}">
            ${escapeHtml(h.name)}
          </button>
          <span class="ticker-sub num">${escapeHtml(subText)}</span>
        </td>
        <td class="num"><strong>${fmtPct(h.weight)}</strong></td>
        <td class="num">${fmtCurrency(h.value)}</td>
        <td class="num">${retCell}</td>
        <td class="num ${signClass(h.impact)}">${h.isDerivative ? "—" : fmtSignedPct(h.impact, 2, " pp")}</td>
        <td><div class="etf-contrib-list num">${contribLines}</div></td>
      </tr>${detailRow}`;
    })
    .join("");

  if (!filterQ && rows.length > INITIAL_HOLDINGS_LIMIT) {
    $("holdingsMoreWrap").innerHTML = `<button type="button" class="btn btn-soft btn-sm" id="toggleMoreHoldingsBtn">${
      state.showAllHoldings ? "收合至前 30 大標的" : `展開全部 ${rows.length} 筆標的`
    }</button>`;
  } else {
    $("holdingsMoreWrap").innerHTML = "";
  }
}

function renderOverlapTable(analysis) {
  const panel = $("overlapPanel");
  if (analysis.pairs.length === 0) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");

  $("overlapBody").innerHTML = analysis.pairs
    .map((p) => {
      const isExpanded = state.expandedPairs.has(p.id);
      const dateNote = p.sameDate
        ? `基準日 ${p.dateA}`
        : `基準日 ${p.dateA || "—"} / ${p.dateB || "—"}`;
      const barWidth = Math.min(100, Math.max(0, p.overlapWeight));

      let detailRow = "";
      if (isExpanded) {
        if (p.common.length === 0) {
          detailRow = `<tr class="detail-row"><td colspan="3" class="muted">此組合沒有共同持有的成分股。</td></tr>`;
        } else {
          const innerRows = p.common
            .map(
              (c) => `<tr>
                <td>${escapeHtml(c.name)} <span class="muted num">${escapeHtml(c.ticker)}</span></td>
                <td class="num">${fmtPct(c.weightA)}</td>
                <td class="num">${fmtPct(c.weightB)}</td>
                <td class="num"><strong>${fmtPct(c.minWeight)}</strong></td>
              </tr>`
            )
            .join("");
          detailRow = `<tr class="detail-row">
            <td colspan="3">
              <div style="font-weight:700; margin-bottom:0.45rem;">重疊公司明細（共 ${p.common.length} 家）</div>
              <div class="scroll">
                <table style="background:#fff; border-radius:0.5rem; overflow:hidden;">
                  <thead>
                    <tr>
                      <th>公司</th>
                      <th class="num">${escapeHtml(p.codeA)} 權重</th>
                      <th class="num">${escapeHtml(p.codeB)} 權重</th>
                      <th class="num">取較小值</th>
                    </tr>
                  </thead>
                  <tbody>${innerRows}</tbody>
                </table>
              </div>
            </td>
          </tr>`;
        }
      }

      return `<tr>
        <td>
          <button type="button" class="row-btn" data-toggle-pair="${escapeHtml(p.id)}" aria-expanded="${isExpanded}">
            ${escapeHtml(p.codeA)} ${escapeHtml(p.nameA)} ＋ ${escapeHtml(p.codeB)} ${escapeHtml(p.nameB)}
          </button>
          <span class="ticker-sub">${escapeHtml(dateNote)}</span>
        </td>
        <td class="num">${p.sharedCount} 家</td>
        <td class="num">
          <div class="overlap-cell">
            <span class="mini-bar"><span style="width:${barWidth.toFixed(1)}%"></span></span>
            <strong>${fmtPct(p.overlapWeight)}</strong>
          </div>
        </td>
      </tr>${detailRow}`;
    })
    .join("");
}

function renderSources() {
  const selectedCodes = state.positions.map((p) => p.code).filter((c) => state.funds[c]);
  const listCodes =
    selectedCodes.length > 0
      ? selectedCodes
      : ["0050", "00878", "00406A"].filter((c) => state.funds[c]);

  $("sourcesSub").textContent =
    selectedCodes.length > 0
      ? `顯示目前已選 ${selectedCodes.length} 檔 ETF 的投信、持股基準日與現股／期貨組成。`
      : "尚未選擇 ETF，以下先以代表標的（0050、00878、00406A）為例。";

  $("sourcesGrid").innerHTML = listCodes
    .map((code) => {
      const f = state.funds[code];
      const derivText = f.derivativesSum > 0 ? `${f.derivativesSum.toFixed(2)}%` : "0%";
      const grossText = ((Number(f.stockWeightSum) || 0) + (Number(f.derivativesSum) || 0)).toFixed(2);
      const links = [
        f.url ? `<a href="${escapeHtml(f.url)}" target="_blank" rel="noopener">全部持股明細 ↗</a>` : "",
        f.issuerUrl ? `<a href="${escapeHtml(f.issuerUrl)}" target="_blank" rel="noopener">投信官網專區 ↗</a>` : "",
      ]
        .filter(Boolean)
        .join(" · ");

      return `<div class="source-card">
        <h3>
          <span>${escapeHtml(f.code)} ${escapeHtml(f.name)}</span>
          <span style="display:flex; gap:0.3rem; flex-wrap:wrap;">
            ${f.issuer ? `<span class="badge badge-issuer">${escapeHtml(f.issuer)}</span>` : ""}
            <span class="badge ${f.strategy === "主動式" ? "badge-active" : ""}">${escapeHtml(f.strategy)}</span>
          </span>
        </h3>
        <div class="source-meta num">
          <span>規模：${escapeHtml(fmtAum(f.aumYi))}</span>
          <span>基準日：${escapeHtml(f.date || "—")}</span>
          <span>現股：${(f.stocks || []).length} 檔（${fmtPct(f.stockWeightSum)}）</span>
          <span>期貨：${derivText}</span>
          <span>總曝險：${grossText}%</span>
          <span>現金／其他：${fmtPct(f.cashOrOther)}</span>
        </div>
        <div>${links || `<span class="muted">${escapeHtml(f.source || "")}</span>`}</div>
      </div>`;
    })
    .join("");
}

/* ==================== VIEW 2: REVERSE LOOKUP ==================== */

function renderLookupView() {
  const popular = getPopularStocks(state.funds, 12);
  $("popularStockChips").innerHTML = popular
    .map(
      (s) => `<button type="button" class="chip" data-lookup-stock="${escapeHtml(s.ticker)}">
        <span>${escapeHtml(s.ticker)} ${escapeHtml(s.name)}</span>
        <span class="chip-aum">${s.etfCount}檔持有</span>
      </button>`
    )
    .join("");

  const resultsEl = $("lookupResults");
  const q = state.lookupQuery.trim();
  if (!q) {
    resultsEl.innerHTML = `<section class="panel"><div class="empty-state">輸入股票代號（如 <code>2330</code>）或點選上方熱門公司，即可反查前 30 大台股 ETF 與投信誰買最多。</div></section>`;
    return;
  }

  const matches = reverseLookupStock(q, state.funds);
  if (matches.length === 0) {
    resultsEl.innerHTML = `<section class="panel"><div class="empty-state">在前 30 大台股 ETF 成分股中找不到符合「${escapeHtml(q)}」的公司。</div></section>`;
    return;
  }

  const selectedCodes = new Set(state.positions.map((p) => p.code));
  const quotes = state.snapshot?.quotes || {};

  resultsEl.innerHTML = matches
    .slice(0, 10)
    .map((m) => {
      const ret = Object.prototype.hasOwnProperty.call(quotes.returns || {}, m.ticker)
        ? quotes.returns[m.ticker]
        : null;
      const price = quotes.prices?.[m.ticker];
      const mkt = quotes.markets?.[m.ticker];
      const mktDate = mkt === "TWSE" ? quotes.twseDate : mkt === "TPEx" ? quotes.tpexDate : quotes.date;
      const mktLabel = mkt === "TWSE" ? "上市" : mkt === "TPEx" ? "上櫃" : "";

      const rows = m.holders
        .map((h) => {
          const isAdded = selectedCodes.has(h.code);
          return `<tr>
            <td><strong>${escapeHtml(h.code)}</strong> ${escapeHtml(h.fundName)}</td>
            <td><span class="badge badge-issuer">${escapeHtml(h.issuer || "—")}</span></td>
            <td><span class="badge ${h.strategy === "主動式" ? "badge-active" : ""}">${escapeHtml(h.strategy)}</span></td>
            <td class="num">${escapeHtml(fmtAum(h.aumYi))}</td>
            <td class="num"><strong>${fmtPct(h.weight)}</strong></td>
            <td class="muted num">${escapeHtml(h.date || "—")}</td>
            <td class="num">
              <button type="button" class="btn btn-soft btn-sm" data-add-and-jump="${escapeHtml(h.code)}" ${isAdded ? "disabled" : ""}>
                ${isAdded ? "已在組合" : "+ 加入組合"}
              </button>
            </td>
          </tr>`;
        })
        .join("");

      const quoteSub = price
        ? ` · ${mktLabel ? `${mktLabel} ` : ""}收盤 ${price}${
            ret !== null ? ` (<span class="${signClass(ret)}">${fmtSignedPct(ret)}</span>)` : " (除權息／無比價)"
          }${mktDate ? ` · ${mktDate}` : ""}`
        : "";

      return `<section class="panel">
        <div class="lookup-head">
          <h3>${escapeHtml(m.name)} <span class="muted num">${escapeHtml(m.ticker)}</span></h3>
          <span class="muted num" style="font-size:0.88rem;">共 ${m.holders.length} 檔 ETF 持有${quoteSub}</span>
        </div>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>ETF</th>
                <th>投信</th>
                <th>類型</th>
                <th class="num">規模</th>
                <th class="num">持股權重</th>
                <th>基準日</th>
                <th class="num">操作</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>`;
    })
    .join("");
}

/* ==================== VIEW 3: COMPETITOR OBSERVATORY ==================== */

function renderUniverseView() {
  const prevFunds = state.prevSnapshot ? state.prevSnapshot.funds : null;
  const prevDateLabel = state.prevSnapshot
    ? state.prevSnapshot.rankingDate || state.prevSnapshot.latestHoldingDate || ""
    : "";

  // 1. Issuer Market Share Summary
  const { totalTopAum, issuers } = aggregateByIssuer(state.funds, prevFunds);
  $("issuerShareMeta").textContent =
    `前 30 大合計規模 ${totalTopAum.toLocaleString("zh-TW", { maximumFractionDigits: 1 })} 億元 · 共 ${issuers.length} 家投信入榜` +
    `${prevDateLabel ? `（規模增減比較基準：${prevDateLabel}）` : ""}`;

  $("resetIssuerFilterBtn").classList.toggle("hidden", state.universeIssuerFilter === "all");

  $("issuerSummaryBody").innerHTML = issuers
    .map((row) => {
      const selected = state.universeIssuerFilter === row.issuer;
      const barW = Math.min(100, Math.max(2, row.marketSharePct));
      return `<tr class="clickable-row ${selected ? "is-selected-row" : ""}" data-select-issuer="${escapeHtml(row.issuer)}">
        <td><strong>${escapeHtml(row.issuer)}</strong></td>
        <td class="num">${row.fundCount} 檔 <span class="muted">(${row.passiveCount}被 / ${row.activeCount}主)</span></td>
        <td class="num"><strong>${row.totalAumYi.toLocaleString("zh-TW", { maximumFractionDigits: 1 })}</strong></td>
        <td class="num ${signClass(row.aumDeltaYi)}">${fmtSignedAum(row.aumDeltaYi)}</td>
        <td class="num">
          <div class="overlap-cell">
            <span class="mini-bar"><span style="width:${barW.toFixed(1)}%"></span></span>
            <strong>${fmtPct(row.marketSharePct, 1)}</strong>
          </div>
        </td>
        <td class="muted num">${escapeHtml(row.topFunds.join("、"))}</td>
      </tr>`;
    })
    .join("");

  // 2. Top 30 ETF Table
  const selectedCodes = new Set(state.positions.map((p) => p.code));
  const list = getSortedFundsList().filter((f) => {
    if (state.universeIssuerFilter !== "all" && (f.issuer || "") !== state.universeIssuerFilter) return false;
    if (state.universeStrategyFilter !== "all" && f.strategy !== state.universeStrategyFilter) return false;
    return true;
  });

  $("universeBody").innerHTML = list
    .map((f) => {
      const isAdded = selectedCodes.has(f.code);
      const badgeClass = f.isCustom
        ? "badge badge-custom"
        : f.strategy === "主動式"
        ? "badge badge-active"
        : "badge";
      const prevF = prevFunds ? prevFunds[f.code] : null;
      const aumDelta = prevF && f.aumYi > 0 ? Number((f.aumYi - prevF.aumYi).toFixed(2)) : null;
      const rankDelta =
        prevF && f.aumRank && f.aumRank <= 30 && prevF.aumRank ? prevF.aumRank - f.aumRank : 0;
      const rankIndicator =
        rankDelta > 0
          ? ` <span class="gain" title="名次上升 ${rankDelta}">▲${rankDelta}</span>`
          : rankDelta < 0
          ? ` <span class="loss" title="名次下降 ${Math.abs(rankDelta)}">▼${Math.abs(rankDelta)}</span>`
          : "";
      const derivBadge =
        f.derivativesSum > 0
          ? ` / <span class="badge badge-deriv">期 ${f.derivativesSum.toFixed(1)}%</span>`
          : ` / <span class="muted">0%</span>`;

      return `<tr>
        <td class="num muted">${f.aumRank && f.aumRank <= 30 ? `#${f.aumRank}` : "自訂"}${rankIndicator}</td>
        <td>
          <strong>${escapeHtml(f.code)}</strong> ${escapeHtml(f.name)}
          ${f.url ? `<a href="${escapeHtml(f.url)}" target="_blank" rel="noopener" style="font-size:0.76rem; margin-left:0.25rem;">明細↗</a>` : ""}
        </td>
        <td><span class="badge badge-issuer">${escapeHtml(f.issuer || "—")}</span></td>
        <td><span class="${badgeClass}">${escapeHtml(f.strategy)}</span></td>
        <td class="num">${escapeHtml(fmtAum(f.aumYi))}</td>
        <td class="num ${signClass(aumDelta)}">${fmtSignedAum(aumDelta)}</td>
        <td class="num">${fmtPct(f.stockWeightSum, 1)}${derivBadge}</td>
        <td class="num muted">${escapeHtml(shortDate(f.date) || "—")}</td>
        <td class="num">
          <div style="display:inline-flex; gap:0.35rem;">
            ${
              prevF
                ? `<button type="button" class="btn btn-sm" data-inspect-diff="${escapeHtml(f.code)}">異動</button>`
                : ""
            }
            <button type="button" class="btn btn-soft btn-sm" data-add-and-jump="${escapeHtml(f.code)}" ${isAdded ? "disabled" : ""}>
              ${isAdded ? "已加入" : "+ 加入"}
            </button>
          </div>
        </td>
      </tr>`;
    })
    .join("");

  renderDiffPanel();
}

async function renderDiffPanel() {
  const fundSel = $("diffFundSelect");
  const dateSel = $("diffBaseDateSelect");
  const summaryEl = $("diffSummary");
  const wrapEl = $("diffTableWrap");

  const nonCustomFunds = getSortedFundsList().filter((f) => !f.isCustom);
  fundSel.innerHTML = nonCustomFunds
    .map(
      (f) =>
        `<option value="${escapeHtml(f.code)}">${escapeHtml(f.code)} ${escapeHtml(f.name)}（${escapeHtml(
          f.issuer || ""
        )}）</option>`
    )
    .join("");
  if (nonCustomFunds.some((f) => f.code === state.diffFundCode)) {
    fundSel.value = state.diffFundCode;
  } else if (nonCustomFunds.length > 0) {
    state.diffFundCode = nonCustomFunds[0].code;
    fundSel.value = state.diffFundCode;
  }

  const currDate = getEffectiveCurrentDate();
  const allDates = (state.historyIndex && state.historyIndex.dates) || [];
  const otherDates = allDates.filter((d) => d.date !== currDate);

  if (otherDates.length === 0) {
    dateSel.innerHTML = `<option value="">尚無其他歷史快照可比對</option>`;
    summaryEl.innerHTML = "";
    wrapEl.innerHTML = `<div class="empty-state">每日排程歸檔至少 2 天歷史快照後，此區將自動顯示單檔 ETF 的新進、剔除與加減碼異動。</div>`;
    return;
  }

  dateSel.innerHTML = otherDates
    .map((d) => `<option value="${escapeHtml(d.date)}">對比歷史快照：${escapeHtml(d.date)}</option>`)
    .join("");
  if (!otherDates.some((d) => d.date === state.diffBaseDate)) {
    state.diffBaseDate = otherDates[0].date;
  }
  dateSel.value = state.diffBaseDate;

  let baseSnap = null;
  try {
    baseSnap = await fetchSnapshotByKey(state.diffBaseDate, false);
  } catch {
    wrapEl.innerHTML = `<div class="empty-state">讀取比較基準快照（${escapeHtml(state.diffBaseDate)}）失敗。</div>`;
    return;
  }

  const diff = compareFundSnapshots(state.diffFundCode, state.snapshot.funds, baseSnap.funds);
  if (!diff) {
    summaryEl.innerHTML = "";
    wrapEl.innerHTML = `<div class="empty-state">${escapeHtml(state.diffFundCode)} 在 ${escapeHtml(
      state.diffBaseDate
    )} 不在 AUM 前 30 大名單內，無法直接比對。</div>`;
    return;
  }

  summaryEl.innerHTML = `
    <span class="diff-pill">比對區間：${escapeHtml(state.diffBaseDate)} → ${escapeHtml(currDate)}</span>
    <span class="diff-pill num">規模變動：<strong class="${signClass(diff.aumDelta)}">${fmtSignedAum(diff.aumDelta)}</strong></span>
    <span class="diff-pill num">期貨變動：<strong class="${signClass(diff.derivDelta)}">${fmtSignedPct(diff.derivDelta, 2, " pp")}</strong>（現 ${fmtPct(diff.derivCurr)}）</span>
    <span class="diff-pill">新進 <strong>${diff.addedCount}</strong> · 剔除 <strong>${diff.removedCount}</strong> · 加碼 <strong>${diff.increasedCount}</strong> · 減碼 <strong>${diff.decreasedCount}</strong></span>
  `;

  const rows =
    state.diffFilter === "changed"
      ? diff.changes.filter((c) => c.status !== "flat")
      : diff.changes;

  if (rows.length === 0) {
    wrapEl.innerHTML = `<div class="empty-state">此區間內 ${escapeHtml(diff.code)} 各部位權重變動皆小於 0.01%（可切換「顯示全部部位」檢視）。</div>`;
    return;
  }

  const bodyHtml = rows
    .slice(0, 60)
    .map((c) => {
      const statusBadge =
        c.status === "new"
          ? `<span class="badge badge-new">新進</span>`
          : c.status === "removed"
          ? `<span class="badge badge-removed">剔除</span>`
          : c.status === "up"
          ? `<span class="gain">加碼</span>`
          : c.status === "down"
          ? `<span class="loss">減碼</span>`
          : `<span class="muted">持平</span>`;
      const typeTag = c.isDerivative
        ? `<span class="badge badge-deriv" style="margin-right:0.3rem;">期貨</span>`
        : "";
      return `<tr>
        <td>${typeTag}<strong>${escapeHtml(c.name)}</strong> <span class="muted num">${escapeHtml(c.ticker)}</span></td>
        <td>${statusBadge}</td>
        <td class="num">${fmtPct(c.prevWeight)}</td>
        <td class="num"><strong>${fmtPct(c.currWeight)}</strong></td>
        <td class="num ${signClass(c.deltaWeight)}">${fmtSignedPct(c.deltaWeight, 2, " pp")}</td>
      </tr>`;
    })
    .join("");

  wrapEl.innerHTML = `<table>
    <thead>
      <tr>
        <th>標的（現股／期貨）</th>
        <th>異動狀態</th>
        <th class="num">${escapeHtml(state.diffBaseDate)} 權重</th>
        <th class="num">${escapeHtml(currDate)} 權重</th>
        <th class="num">權重變動</th>
      </tr>
    </thead>
    <tbody>${bodyHtml}</tbody>
  </table>`;
}

function renderAll() {
  renderHeaderAndFilters();
  renderChoices();
  renderPositions();
  renderAnalysis();
  renderLookupView();
  renderUniverseView();
}

/* ==================== ACTIONS ==================== */

function switchView(viewName) {
  state.view = viewName;
  ["portfolio", "lookup", "universe"].forEach((v) => {
    $(`view-${v}`).classList.toggle("hidden", v !== viewName);
  });
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.view === viewName);
  });
}

function addPosition(code, defaultAmount = "100000") {
  if (!state.funds[code]) return;
  if (state.positions.some((p) => p.code === code)) return;
  if (state.positions.length >= MAX_POSITIONS) {
    showToast(`最多同時分析 ${MAX_POSITIONS} 檔 ETF`);
    return;
  }
  state.positions.push({ code, amountStr: defaultAmount });
  savePositions();
  renderAll();
}

function exportAnalysisCsv() {
  const analysis = state.lastAnalysis;
  if (!analysis) return;

  const headers = [
    "部位類型",
    "代號",
    "名稱",
    "組合權重(%)",
    "等值金額(NT$)",
    "市場別",
    "行情基準日",
    "個股漲跌(%)",
    "報酬貢獻(百分點)",
    ...analysis.positions.map((p) => `${p.code}貢獻(%)`),
  ];

  const lines = [headers.join(",")];
  for (const h of analysis.holdings) {
    const row = [
      h.isDerivative ? "期貨" : "現股",
      h.ticker,
      `"${String(h.name).replace(/"/g, '""')}"`,
      h.weight.toFixed(4),
      Math.round(h.value),
      h.market || "",
      h.quoteDate || "",
      h.returnPct !== null ? h.returnPct.toFixed(2) : "",
      h.impact !== null ? h.impact.toFixed(4) : "",
      ...h.breakdown.map((b) => b.portfolioWeight.toFixed(4)),
    ];
    lines.push(row.join(","));
  }

  const csvContent = "\uFEFF" + lines.join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `etf-holdings-xray-${getEffectiveCurrentDate() || new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("已匯出持股與期貨曝險 CSV");
}

function copyShareUrl() {
  if (state.positions.length === 0) {
    showToast("請先加入至少一檔 ETF");
    return;
  }
  const encoded = state.positions
    .map((p) => `${p.code}:${Number(p.amountStr) > 0 ? Number(p.amountStr) : 100000}`)
    .join(",");
  const url = new URL(window.location.href);
  url.search = `?p=${encoded}`;
  window.history.replaceState({}, "", url.toString());

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url.toString()).then(
      () => showToast("已複製組合分享連結！"),
      () => showToast("網址列已更新為分享連結")
    );
  } else {
    showToast("網址列已更新為分享連結");
  }
}

/* ==================== EVENT WIRING ==================== */

function bindEvents() {
  // Navigation tabs
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Historical Snapshot Date Selector
  $("snapshotDateSelect").addEventListener("change", async (e) => {
    const key = e.target.value;
    try {
      await activateSnapshot(key, false);
      renderAll();
      showToast(key === "latest" ? "已切換回最新快照" : `已載入 ${key} 歷史快照`);
    } catch (err) {
      showToast(`切換快照失敗：${err.message}`);
    }
  });

  $("backToLatestBtn").addEventListener("click", async () => {
    await activateSnapshot("latest", false);
    renderAll();
    showToast("已切回最新快照");
  });

  // Preset buttons
  $("demoPairBtn").addEventListener("click", () => {
    state.positions = ["0050", "006208"]
      .filter((c) => state.funds[c])
      .map((code) => ({ code, amountStr: "100000" }));
    state.expandedStocks.clear();
    state.expandedPairs.clear();
    savePositions();
    renderAll();
    showToast("已載入 0050＋006208 示範組合");
  });

  $("demoDivBtn").addEventListener("click", () => {
    state.positions = ["0056", "00878", "00919"]
      .filter((c) => state.funds[c])
      .map((code) => ({ code, amountStr: "100000" }));
    state.expandedStocks.clear();
    state.expandedPairs.clear();
    savePositions();
    renderAll();
    showToast("已載入高股息三雄（0056＋00878＋00919）");
  });

  $("demoActiveBtn").addEventListener("click", () => {
    state.positions = ["00406A", "00981A"]
      .filter((c) => state.funds[c])
      .map((code) => ({ code, amountStr: "100000" }));
    state.includeDerivatives = true;
    state.expandedStocks.clear();
    state.expandedPairs.clear();
    savePositions();
    renderAll();
    showToast("已載入主動＋期貨示範（00406A＋00981A）");
  });

  $("clearAllBtn").addEventListener("click", () => {
    state.positions = [];
    state.expandedStocks.clear();
    state.expandedPairs.clear();
    savePositions();
    renderAll();
  });

  $("shareUrlBtn").addEventListener("click", copyShareUrl);
  $("exportCsvBtn").addEventListener("click", exportAnalysisCsv);

  // Portfolio search, issuer & strategy filter
  $("etfSearch").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderChoices();
  });

  $("portfolioIssuerFilter").addEventListener("change", (e) => {
    state.portfolioIssuerFilter = e.target.value;
    renderChoices();
  });

  document.querySelectorAll("[data-strategy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.strategyFilter = btn.dataset.strategy;
      document.querySelectorAll("[data-strategy]").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderChoices();
    });
  });

  // Derivatives inclusion toggle
  document.querySelectorAll("[data-deriv-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.includeDerivatives = btn.dataset.derivMode === "include";
      renderAnalysis();
    });
  });

  // Choices click delegation
  $("etfChoices").addEventListener("click", (e) => {
    const toggle = e.target.closest("#toggleChoicesBtn");
    if (toggle) {
      state.showAllChoices = !state.showAllChoices;
      renderChoices();
      return;
    }
    const btn = e.target.closest("[data-add-code]");
    if (btn && !btn.disabled) {
      addPosition(btn.dataset.addCode, "100000");
    }
  });

  // Positions input & button delegation
  $("positionsContainer").addEventListener("input", (e) => {
    const inp = e.target.closest("[data-amount-code]");
    if (!inp) return;
    const pos = state.positions.find((p) => p.code === inp.dataset.amountCode);
    if (pos) {
      pos.amountStr = inp.value;
      savePositions();
      renderAnalysis();
    }
  });

  $("positionsContainer").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-remove-code]");
    if (rm) {
      state.positions = state.positions.filter((p) => p.code !== rm.dataset.removeCode);
      savePositions();
      renderAll();
      return;
    }
    const qa = e.target.closest("[data-quick-add]");
    if (qa) {
      const pos = state.positions.find((p) => p.code === qa.dataset.quickAdd);
      if (pos) {
        const cur = Number(pos.amountStr) || 0;
        pos.amountStr = String(cur + 100000);
        savePositions();
        renderPositions();
        renderAnalysis();
      }
    }
  });

  // Holdings table filter, sort, expand, show more
  $("holdingFilter").addEventListener("input", (e) => {
    state.holdingFilter = e.target.value;
    if (state.lastAnalysis) renderHoldingsTable(state.lastAnalysis);
  });

  document.querySelectorAll(".sort-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.sort;
      if (state.sortKey === key) {
        state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
      } else {
        state.sortKey = key;
        state.sortDir = "desc";
      }
      if (state.lastAnalysis) renderHoldingsTable(state.lastAnalysis);
    });
  });

  $("holdingsBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-toggle-stock]");
    if (!btn) return;
    const key = btn.dataset.toggleStock;
    if (state.expandedStocks.has(key)) state.expandedStocks.delete(key);
    else state.expandedStocks.add(key);
    if (state.lastAnalysis) renderHoldingsTable(state.lastAnalysis);
  });

  $("holdingsMoreWrap").addEventListener("click", (e) => {
    if (e.target.closest("#toggleMoreHoldingsBtn")) {
      state.showAllHoldings = !state.showAllHoldings;
      if (state.lastAnalysis) renderHoldingsTable(state.lastAnalysis);
    }
  });

  // Pairwise overlap expand
  $("overlapBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-toggle-pair]");
    if (!btn) return;
    const id = btn.dataset.togglePair;
    if (state.expandedPairs.has(id)) state.expandedPairs.delete(id);
    else state.expandedPairs.add(id);
    if (state.lastAnalysis) renderOverlapTable(state.lastAnalysis);
  });

  // Reverse lookup
  $("stockSearch").addEventListener("input", (e) => {
    state.lookupQuery = e.target.value;
    renderLookupView();
  });

  $("popularStockChips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lookup-stock]");
    if (!btn) return;
    state.lookupQuery = btn.dataset.lookupStock;
    $("stockSearch").value = state.lookupQuery;
    renderLookupView();
  });

  // Competitor Observatory events
  $("issuerSummaryBody").addEventListener("click", (e) => {
    const tr = e.target.closest("[data-select-issuer]");
    if (!tr) return;
    const iss = tr.dataset.selectIssuer;
    state.universeIssuerFilter = state.universeIssuerFilter === iss ? "all" : iss;
    $("universeIssuerFilter").value = state.universeIssuerFilter;
    renderUniverseView();
  });

  $("resetIssuerFilterBtn").addEventListener("click", () => {
    state.universeIssuerFilter = "all";
    $("universeIssuerFilter").value = "all";
    renderUniverseView();
  });

  $("universeIssuerFilter").addEventListener("change", (e) => {
    state.universeIssuerFilter = e.target.value;
    renderUniverseView();
  });

  $("universeStrategyFilter").addEventListener("change", (e) => {
    state.universeStrategyFilter = e.target.value;
    renderUniverseView();
  });

  $("universeBody").addEventListener("click", (e) => {
    const diffBtn = e.target.closest("[data-inspect-diff]");
    if (!diffBtn) return;
    state.diffFundCode = diffBtn.dataset.inspectDiff;
    renderDiffPanel();
    $("diffPanel").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  $("diffFundSelect").addEventListener("change", (e) => {
    state.diffFundCode = e.target.value;
    renderDiffPanel();
  });

  $("diffBaseDateSelect").addEventListener("change", (e) => {
    state.diffBaseDate = e.target.value;
    renderDiffPanel();
  });

  document.querySelectorAll("[data-diff-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.diffFilter = btn.dataset.diffFilter;
      document.querySelectorAll("[data-diff-filter]").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderDiffPanel();
    });
  });

  // Global add-and-jump buttons
  document.body.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-add-and-jump]");
    if (!btn || btn.disabled) return;
    addPosition(btn.dataset.addAndJump, "100000");
    switchView("portfolio");
    showToast(`已將 ${btn.dataset.addAndJump} 加入組合`);
  });

  // Reload snapshot button
  $("reloadSnapshotBtn").addEventListener("click", async () => {
    try {
      state.snapshotCache.clear();
      await fetchHistoryIndex(true);
      await activateSnapshot(state.selectedDateKey, true);
      renderAll();
      showToast("已重新讀取最新快照與歷史索引");
    } catch (err) {
      showToast(`讀取失敗：${err.message}`);
    }
  });

  // Custom CSV import
  $("customDate").value = new Date().toISOString().slice(0, 10);
  $("customImportForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const msgEl = $("customImportMsg");
    try {
      const fund = parseCustomEtfCsv({
        code: $("customCode").value,
        name: $("customName").value,
        issuer: $("customIssuer").value,
        date: $("customDate").value,
        csvText: $("customCsv").value,
      });
      state.customFunds[fund.code] = fund;
      saveCustomFunds();
      mergeFunds();
      addPosition(fund.code, "100000");
      msgEl.textContent = `已匯入 ${fund.code}（${fund.stocks.length} 檔持股，合計 ${fund.stockWeightSum}%）`;
      $("customImportForm").reset();
      $("customDate").value = new Date().toISOString().slice(0, 10);
      switchView("portfolio");
      showToast(`已匯入並加入 ${fund.code}`);
    } catch (err) {
      msgEl.textContent = err.message;
    }
  });

  $("clearCustomBtn").addEventListener("click", () => {
    state.customFunds = {};
    saveCustomFunds();
    mergeFunds();
    state.positions = state.positions.filter((p) => state.funds[p.code]);
    savePositions();
    renderAll();
    showToast("已清除所有自訂匯入 ETF");
  });
}

async function init() {
  loadCustomFunds();
  bindEvents();
  try {
    await fetchHistoryIndex(false);
    await activateSnapshot("latest", false);
    loadInitialPositions();
    renderAll();
  } catch (err) {
    $("coverageText").textContent = `載入資料快照失敗：${err.message}`;
    $("snapshotDateSelect").innerHTML = `<option value="latest">載入失敗</option>`;
  }
}

init();
