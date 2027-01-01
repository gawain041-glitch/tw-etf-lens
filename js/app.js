import {
  isHeld, normalizeSnapshot, aggregateByIssuer,
  analyzePortfolio,
  compareFundSnapshots,
  getPopularStocks,
  normalizeText,
  parseCustomEtfCsv,
  reverseLookupStock,
} from "./analytics.js";

const EMBED = window.ETF_ARCHIVE || null;
const MAX_POSITIONS = 8;
const INITIAL_CHOICES_LIMIT = 12;
const INITIAL_HOLDINGS_LIMIT = 30;
const INITIAL_UNIVERSE_LIMIT = 30;
const STORAGE_POSITIONS_KEY = "tw_etf_lens_positions_v2";
const STORAGE_CUSTOM_FUNDS_KEY = "tw_etf_lens_custom_funds_v2";

const state = {
  view: "portfolio",
  historyIndex: null,
  snapshotCache: new Map(),
  selectedDateKey: "latest",
  snapshot: null,
  prevSnapshot: null,
  marketReference: null,
  officialFunds: {}, // Strictly immutable official Top 30 funds (NEVER polluted by custom imports!)
  customFunds: {},   // Isolated under keys `custom:<CODE>`
  portfolioFunds: {}, // Merged map ONLY for Portfolio X-Ray
  positions: [], // [{ id, amountStr }]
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
  lookupSort: "weight", // "weight" | "value"
  universeSearch: "",
  issuerMode: "snapshot",
  issuerSpan: 1,
  universeIssuerFilter: "all",
  universeStrategyFilter: "all",
  showAllUniverse: false,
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
  const sign = val < 0 ? "-" : "";
  return `${sign}${Math.round(Math.abs(val)).toLocaleString("zh-TW")}`;
}

function fmtAum(aumYi) {
  if (!aumYi || aumYi <= 0) return "待核";
  return `${Number(aumYi).toLocaleString("zh-TW", { maximumFractionDigits: 2 })} 億`;
}

function referenceNote(f) {
  if (!(f.referenceAumYi>0)) return "";
  if (!f.aumYi) return "原估 " + fmtAum(f.referenceAumYi) + "，未列入合計";
  if (Math.abs(f.aumYi-f.referenceAumYi)<0.005) return "";
  return "原估 " + fmtAum(f.referenceAumYi) + "，修正 " + fmtSignedAum(f.aumYi - f.referenceAumYi);
}
function amount(v){
  if (v==null || !Number.isFinite(v)) return "待核";
  return v>0 && v<0.01 ? fmtCurrency(v*1e8)+" 元" : v.toLocaleString("zh-TW",{maximumFractionDigits:2})+" 億";
}
function fmtSignedAum(delta) {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return "—";
  if (!delta) return "0 億";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toLocaleString("zh-TW", { minimumFractionDigits: 1, maximumFractionDigits: 4 })} 億`;
}

function fmtUnitLots(unitChange) {
  if (unitChange === null || unitChange === undefined || !Number.isFinite(unitChange)) return "";
  const lots = unitChange / 1000;
  if (lots === 0) return "0 單位";
  const sign = lots > 0 ? "+" : "";
  return `${sign}${unitChange.toLocaleString("zh-TW")} 單位`;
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
  const carried = [...new Set(Object.values(quotes?.carried || {}).map(([, date]) => date))].sort();
  const carriedSpan = carried.length > 1 ? `${carried[0]} 至 ${carried.at(-1)}` : carried[0];
  const tpex = quotes?.tpexDate || (carriedSpan ? `當日未取得，沿用 ${carriedSpan} 收盤價` : "缺資料");
  return `上市行情 ${quotes?.twseDate || "缺資料"} · 上櫃行情 ${tpex}`;
}

let toastTimer = null;
function showToast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

function getSortedOfficialFunds() {
  return Object.values(state.officialFunds).sort((a, b) => {
    const rankA = a.aumRank || 999;
    const rankB = b.aumRank || 999;
    if (rankA !== rankB) return rankA - rankB;
    return String(a.code).localeCompare(String(b.code));
  });
}

function getSortedPortfolioFunds() {
  return Object.entries(state.portfolioFunds)
    .map(([id, f]) => ({ ...f, id }))
    .sort((a, b) => {
      const rankA = a.isCustom ? 9999 : a.aumRank || 999;
      const rankB = b.isCustom ? 9999 : b.aumRank || 999;
      if (rankA !== rankB) return rankA - rankB;
      return String(a.code).localeCompare(String(b.code));
    });
}

function getOfficialIssuers() {
  const { issuers } = aggregateByIssuer(state.officialFunds);
  return issuers.map((x) => x.issuer);
}

function loadCustomFunds() {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_FUNDS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const normalized = {};
    for (const [k, v] of Object.entries(parsed || {})) {
      if (!v || !v.code) continue;
      const safeId = k.startsWith("custom:") ? k : `custom:${v.code}`;
      normalized[safeId] = { ...v, id: safeId, isCustom: true };
    }
    state.customFunds = normalized;
  } catch {
    state.customFunds = {};
  }
}

function saveCustomFunds() {
  try {
    localStorage.setItem(STORAGE_CUSTOM_FUNDS_KEY, JSON.stringify(state.customFunds));
  } catch {}
}

function rebuildFundMaps() {
  const official = {};
  const rawOfficial = (state.snapshot && state.snapshot.funds) || {};
  for (const [code, f] of Object.entries(rawOfficial)) {
    official[code] = { ...f, id: code, isCustom: false };
  }
  state.officialFunds = official;
  // Custom funds ALWAYS use `custom:<CODE>` keys so they can NEVER overwrite official funds!
  state.portfolioFunds = { ...official, ...state.customFunds };
}

function savePositions() {
  try {
    localStorage.setItem(STORAGE_POSITIONS_KEY, JSON.stringify(state.positions));
  } catch {}
}

function loadInitialPositionsFromUrlOrStorage() {
  const params = new URLSearchParams(window.location.search);

  const derivParam = params.get("deriv");
  if (derivParam === "0" || derivParam === "false") {
    state.includeDerivatives = false;
  }

  const pParam = params.get("p");
  if (pParam) {
    const parsed = [];
    for (const part of pParam.split(",")) {
      const idx = part.lastIndexOf(":");
      if (idx <= 0) continue;
      const rawId = part.slice(0, idx).trim();
      const amtRaw = part.slice(idx + 1).trim();
      const id = rawId.startsWith("custom:") ? rawId : rawId.toUpperCase();
      if (!id || !state.portfolioFunds[id]) continue;
      if (parsed.some((x) => x.id === id)) continue;
      const amt = Number(amtRaw);
      parsed.push({ id, amountStr: Number.isFinite(amt) && amt > 0 ? String(amt) : "100000" });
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
      const valid = saved
        .map((x) => ({ id: x.id || x.code, amountStr: x.amountStr }))
        .filter((x) => x.id && state.portfolioFunds[x.id])
        .slice(0, MAX_POSITIONS);
      if (valid.length > 0) {
        state.positions = valid;
        return;
      }
    }
  } catch {}

  const defaults = (EMBED?.focus ? ["0050", "00981A"] : ["0050", "006208"]).filter((c) => state.officialFunds[c]);
  if (defaults.length > 0) {
    state.positions = defaults.map((id) => ({ id, amountStr: "100000" }));
  }
}

/* ==================== DATA LOADING & HISTORY ==================== */

async function fetchHistoryIndex(bustCache = false) {
  if (EMBED) return state.historyIndex=EMBED.index;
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
  if (EMBED) {
    const raw=EMBED.snapshots[dateKey==="latest" ? EMBED.index.latest : dateKey];
    if(!raw) throw new Error("這個日期沒有資料");
    const snap=normalizeSnapshot(raw,EMBED.research);
    state.snapshotCache.set(dateKey,snap);
    return snap;
  }
  const basePath = dateKey === "latest" ? "./data/snapshot.json" : `./data/history/${dateKey}.json`;
  const url = bustCache ? `${basePath}?t=${Date.now()}` : basePath;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`無法載入快照 ${dateKey} (${res.status})`);
  let research;
  try {
    if(bustCache){
      const evidence=await fetch('./data/research.json?t='+Date.now(),{cache:"no-store"});
      if(!evidence.ok)throw new Error("同日投信資料暫時無法讀取");
      window.etfResearchReady=await evidence.json();
    }
    research=await window.etfResearchReady;
  } catch (error) { if (bustCache) throw error; /* Leave amounts unconfirmed on initial load. */ }
  const data = normalizeSnapshot(await res.json(),research);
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
  const snapshot = await fetchSnapshotByKey(dateKey, bustCache);
  if (bustCache && dateKey === "latest" && snapshot.rankingDate !== state.historyIndex?.latest) {
    throw new Error("最新快照與索引日期不同，請稍後再試");
  }
  state.selectedDateKey = dateKey;
  state.snapshot = snapshot;
  rebuildFundMaps();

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

  // An earlier snapshot may identify the trading venue, never the current price or return.
  state.marketReference = null;
  const q = state.snapshot.quotes;
  if (!q?.tpexDate || !q?.twseDate) {
    const prior = state.historyIndex?.dates?.find(d=>d.date<currDate && d.twseDate===d.date && d.tpexDate===d.date);
    if (prior) {
      try {
        const ref = await fetchSnapshotByKey(prior.date);
        if (ref.quotes?.twseDate===prior.date && ref.quotes.tpexDate===prior.date) {
          state.marketReference = {date:prior.date,markets:ref.quotes.markets};
        }
      } catch { /* Unknown venues are explicitly labelled. */ }
    }
  }
  if (!state.officialFunds[state.diffFundCode]) {
    const first = getSortedOfficialFunds()[0];
    if (first) state.diffFundCode = first.code;
  }
}

/* ==================== RENDERING ==================== */

function renderHeaderAndFilters() {
  const snap = state.snapshot;
  if (!snap) return;

  const sel = $("snapshotDateSelect");
  const dates = (state.historyIndex && state.historyIndex.dates) || [];
  const latestLabel = snap.rankingDate || snap.latestHoldingDate || "最新";
  if (dates.length > 0) {
    sel.innerHTML = dates
      .map((d, idx) => {
        const key = idx === 0 ? "latest" : d.date;
        const cntText = d.totalFunds ? `（${d.totalFunds} 檔）` : "";
        const label = idx === 0 ? `最新快照 ${d.date}${cntText}` : `歷史快照 ${d.date}${cntText}`;
        return `<option value="${escapeHtml(key)}">${escapeHtml(label)}</option>`;
      })
      .join("");
    sel.value = state.selectedDateKey;
  } else {
    sel.innerHTML = `<option value="latest">基準日 ${escapeHtml(latestLabel)}</option>`;
  }

  const banner = $("historyModeBanner");
  if (state.selectedDateKey !== "latest") {
    $("historyModeText").textContent = `目前正在檢視歷史快照：${state.selectedDateKey}（依各檔明細及行情實際基準日判讀）。`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  const stats = snap.stats || {};
  const customCount = Object.keys(state.customFunds).length;
  const customSuffix = customCount > 0 ? ` ＋ 本機自訂 ${customCount} 檔（隔離不影響榜單）` : "";
  const issuersCount = stats.issuerCount || getOfficialIssuers().length;
  const histDays = dates.length;
  $("coverageText").textContent =
    `收錄台股股票型 ETF 共 ${stats.totalFunds || 0} 檔（${issuersCount} 家投信 · 被動 ${stats.passiveCount || 0}、主動 ${stats.activeCount || 0}）${customSuffix}，` +
    `已核對現股明細 ${stats.completeCount || 0} 檔` +
    `${histDays > 0 ? `，已歸檔 ${histDays} 日歷史快照` : ""}。每次可分析 1～${MAX_POSITIONS} 檔。` +
    ` 最新持股日 ${snap.latestHoldingDate || "待核"} · ${formatQuoteDateSummary(snap.quotes)}`;

  const issuers = getOfficialIssuers();
  const optionsHtml =
    `<option value="all">全部投信（${issuers.length} 家）</option>` +
    issuers.map((iss) => `<option value="${escapeHtml(iss)}">${escapeHtml(iss)}</option>`).join("");

  const pSel = $("portfolioIssuerFilter");
  pSel.innerHTML = optionsHtml;
  pSel.value = issuers.includes(state.portfolioIssuerFilter) ? state.portfolioIssuerFilter : "all";

  const uSel = $("universeIssuerFilter");
  uSel.innerHTML = optionsHtml;
  uSel.value = issuers.includes(state.universeIssuerFilter) ? state.universeIssuerFilter : "all";

  const sampleFund = getSortedOfficialFunds()[0];
  const basisNote = `規模日期已核 ${stats.verifiedAum}／${stats.totalFunds} 檔`;
  const quoteText = formatQuoteDateSummary(snap.quotes);
  const flowNote = "個檔榜單維持公告及日期核對結果，不隨上方模式切換。單位日未確認時暫停估算淨申贖";
  $("universeMeta").textContent = [basisNote, quoteText, flowNote].filter(Boolean).join(" · ");
}

function renderChoices() {
  const container = $("etfChoices");
  const q = normalizeText(state.searchQuery);
  const selectedIds = new Set(state.positions.map((p) => p.id));
  const atLimit = state.positions.length >= MAX_POSITIONS;

  const matched = getSortedPortfolioFunds().filter((f) => {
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
      const isAdded = selectedIds.has(f.id);
      const noHoldings = !(f.stocks && f.stocks.length > 0);
      const disabled = isAdded || noHoldings || atLimit;
      const suffix = isAdded ? "（已加入）" : noHoldings ? "（持股待補）" : "";
      const aumTag = f.isCustom
        ? `<span class="badge badge-custom">自訂</span>`
        : f.aumYi > 0
        ? `<span class="chip-aum">${Math.round(f.aumYi).toLocaleString()}億</span>`
        : "";
      const futSum = Number(f.futuresNetSum ?? f.derivativesSum) || 0;
      const optSum = Number(f.optionsNetSum) || 0;
      const derivTag =
        Math.abs(futSum) >= 2 || Math.abs(optSum) >= 1
          ? `<span class="badge badge-deriv">衍生品</span>`
          : "";
      return `<button type="button" class="chip" data-add-id="${escapeHtml(f.id)}" ${disabled ? "disabled" : ""}>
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
    container.innerHTML = `<div class="empty-state">尚未加入任何 ETF。請點選上方標籤或示範組合開始透視現股、期貨與選擇權部位。</div>`;
    return;
  }

  container.innerHTML = state.positions
    .map((pos) => {
      const f = state.portfolioFunds[pos.id];
      if (!f) return "";
      const badgeClass = f.isCustom
        ? "badge badge-custom"
        : f.strategy === "主動式"
        ? "badge badge-active"
        : "badge";
      const futSum = Number(f.futuresNetSum ?? f.derivativesSum) || 0;
      const optSum = Number(f.optionsNetSum) || 0;
      const futPill =
        Math.abs(futSum) >= 0.05
          ? `<span class="badge badge-deriv">期貨 ${fmtSignedPct(futSum, 2)}</span>`
          : "";
      const optPill =
        Math.abs(optSum) >= 0.05
          ? `<span class="badge badge-option">選擇權 ${fmtSignedPct(optSum, 2)}</span>`
          : "";
      return `<div class="position-row" data-pos-id="${escapeHtml(pos.id)}">
        <div class="position-info">
          <div class="position-code">
            <span>${escapeHtml(f.code)}</span>
            <span class="${badgeClass}">${escapeHtml(f.isCustom ? "自訂籃子" : f.strategy)}</span>
            ${f.issuer && !f.isCustom ? `<span class="badge badge-issuer">${escapeHtml(f.issuer)}</span>` : ""}
            ${futPill}
            ${optPill}
            ${!f.isCustom && f.aumRank && f.aumRank <= 100 ? `<span class="muted" style="font-size:0.78rem;font-weight:500;">AUM #${f.aumRank}</span>` : ""}
          </div>
          <div class="position-name">${escapeHtml(f.name)}</div>
        </div>
        <div class="position-controls">
          <div class="amount-wrap">
            <label for="amt-${escapeHtml(pos.id)}">市值（NT$）</label>
            <input
              id="amt-${escapeHtml(pos.id)}"
              class="amount-input"
              type="number"
              inputmode="decimal"
              min="1"
              step="any"
              placeholder="輸入金額"
              value="${escapeHtml(pos.amountStr)}"
              data-amount-id="${escapeHtml(pos.id)}"
            >
          </div>
          <button type="button" class="btn btn-sm" data-quick-add="${escapeHtml(pos.id)}" title="增加 10 萬">+10萬</button>
          <button type="button" class="btn btn-sm" data-remove-id="${escapeHtml(pos.id)}">刪除</button>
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
    id: p.id,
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
    state.portfolioFunds,
    state.snapshot ? state.snapshot.quotes : null,
    { includeDerivatives: state.includeDerivatives, marketReference: state.marketReference }
  );
  state.lastAnalysis = analysis;

  if (!analysis) {
    resultsEl.classList.add("hidden");
    renderSources();
    return;
  }

  resultsEl.classList.remove("hidden");

  // 1. Summary KPI cards (Transparently labeled 已收錄部位, separating stocks, futures, options & disclosed cash)
  const derivCount = analysis.derivativeHoldings.length;
  $("summaryTotalText").textContent =
    `組合總市值 NT$${fmtCurrency(analysis.totalAmount)} · 已收錄現股 ${analysis.stockHoldings.length} 家` +
    `${derivCount > 0 ? ` ＋ 衍生品 ${derivCount} 項` : ""}`;

  const top1Text = analysis.top1 ? fmtPct(analysis.top1.weight) : "—";
  const top1Label =
    analysis.top1 && analysis.top1.assetType === "future"
      ? "最大單一已收錄部位（期貨）"
      : analysis.top1 && analysis.top1.assetType === "option"
      ? "最大單一已收錄部位（選擇權）"
      : "最大單一公司曝險";
  const top1Sub = analysis.top1
    ? `${analysis.top1.name} (${analysis.top1.ticker}) · NT$${fmtCurrency(analysis.top1.value)}`
    : "—";

  const cashPart =
    analysis.totalDisclosedCashWeight !== null
      ? ` · 公告現金 ${fmtPct(analysis.totalDisclosedCashWeight)}`
      : " · 現金部分未揭露";
  const partsSummary = [
    `現股 ${fmtPct(analysis.totalEquityWeight)}`,
    Math.abs(analysis.totalFuturesNet) >= 0.005 ? `期貨 ${fmtSignedPct(analysis.totalFuturesNet)}` : "",
    Math.abs(analysis.totalOptionsNet) >= 0.005 ? `選擇權 ${fmtSignedPct(analysis.totalOptionsNet)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const hasDerivs =
    Math.abs(analysis.totalFuturesNet) >= 0.005 || Math.abs(analysis.totalOptionsNet) >= 0.005;

  const derivCardHtml = hasDerivs
    ? `<div class="stat-card stat-card-deriv">
        <div class="stat-label">已收錄衍生品（期貨／選擇權）</div>
        <div class="stat-value num">期 ${escapeHtml(fmtSignedPct(analysis.totalFuturesNet))}</div>
        <div class="stat-note">${
          Math.abs(analysis.totalOptionsNet) >= 0.005
            ? `選擇權 ${fmtSignedPct(analysis.totalOptionsNet)} · 已收錄淨曝險 ${fmtPct(analysis.totalRecordedNet)}`
            : `約 NT$${fmtCurrency(analysis.totalFuturesValue)} · ${analysis.futuresHoldings.length} 項期貨合約`
        }</div>
      </div>`
    : "";

  const sharedSub =
    analysis.positions.length >= 2
      ? `至少兩檔同時持有（現股共 ${analysis.stockHoldings.length} 家）`
      : "加入兩檔以上 ETF 即可檢視現股重疊";

  $("summaryStats").innerHTML = `
    <div class="stat-card">
      <div class="stat-label">${escapeHtml(top1Label)}</div>
      <div class="stat-value num">${escapeHtml(top1Text)}</div>
      <div class="stat-note">${escapeHtml(top1Sub)}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">前五大公司合計曝險</div>
      <div class="stat-value num">${escapeHtml(fmtPct(analysis.top5Weight))}</div>
      <div class="stat-note">已收錄：${escapeHtml(partsSummary + cashPart)}</div>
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
      text: `各檔 ETF 持股基準日不同（${analysis.holdingDates[0]} ～ ${analysis.holdingDates[analysis.holdingDates.length - 1]}），因各投信公告時間略有差異，試算以各自最新已揭露明細為準。`,
    });
  }
  if (Math.abs(analysis.taiexFuturesWeight) >= 0.5) {
    notices.push({
      warn: false,
      text: `期貨穿透提醒：台指期部位（${fmtSignedPct(analysis.taiexFuturesWeight)}）為大盤指數曝險，未拆算灌入台積電等個股現股權重；若評估大盤權值股之合成曝險請一併留意${
        Math.abs(analysis.totalOptionsNet) >= 0.05
          ? "（本組合同時持有賣出選擇權，非線性 Delta 亦會抵銷部分上行曝險）"
          : ""
      }。`,
    });
  }
  if (Math.abs(analysis.totalOptionsNet) >= 0.05) {
    notices.push({
      warn: false,
      text: `組合含選擇權部位（淨權重 ${fmtSignedPct(analysis.totalOptionsNet)}，如賣出買權掩護性策略以負權重表示），期貨、選擇權與現股已分列於下方明細；實際保證金與現金配置請以投信公告為準。`,
    });
  }
  if (analysis.positions.some(p=>p.fund.derivativesUnverified)) {
    notices.push({warn:true, text:"部分衍生品資料未查核，組合僅合計已收錄部位。"});
  }
  if (analysis.hasIncomplete) {
    notices.push({
      warn: false,
      text: "部分持股表未逐檔核對，未列出的股票無法確認是否持有。",
    });
  }

  $("summaryNotices").innerHTML = notices
    .map((n) => `<div class="notice ${n.warn ? "notice-warn" : ""}">${escapeHtml(n.text)}</div>`)
    .join("");

  // 2. Top 10 horizontal exposure bar chart (using |weight| so negative options show clearly!)
  const top10 = analysis.holdings.slice(0, 10);
  const maxAbsW = top10.length > 0 ? Math.max(...top10.map((h) => Math.abs(h.weight)), 1) : 1;
  const chartScope =
    state.includeDerivatives && hasDerivs ? "（已收錄現股＋期貨＋選擇權）" : "（僅現股）";
  const legendBadges =
    state.includeDerivatives && hasDerivs
      ? `<span style="display:inline-flex; gap:0.35rem; font-size:0.78rem; font-weight:500;">
          <span class="badge badge-deriv">琥珀色＝期貨</span>
          ${Math.abs(analysis.totalOptionsNet) >= 0.005 ? `<span class="badge badge-option">紫色＝選擇權(空單負值)</span>` : ""}
        </span>`
      : "";

  $("topBarsChart").innerHTML =
    `<div class="bar-chart-title">
      <span>前 ${top10.length} 大已收錄部位佔比 ${chartScope}</span>
      ${legendBadges}
    </div>` +
    top10
      .map((h) => {
        const pctWidth = Math.max(2, (Math.abs(h.weight) / maxAbsW) * 100);
        const fillCls =
          h.assetType === "option"
            ? "bar-fill bar-fill-option"
            : h.assetType === "future"
            ? "bar-fill bar-fill-deriv"
            : "bar-fill";
        const tag =
          h.assetType === "option"
            ? `<span class="badge badge-option" style="margin-right:0.25rem;">選擇權</span>`
            : h.assetType === "future"
            ? `<span class="badge badge-deriv" style="margin-right:0.25rem;">期貨</span>`
            : "";
        const valText = h.weight < 0 ? fmtSignedPct(h.weight) : fmtPct(h.weight);
        return `<div class="bar-row">
          <div class="bar-label" title="${escapeHtml(h.name)} (${escapeHtml(h.ticker)})">${tag}${escapeHtml(h.name)}</div>
          <div class="bar-track"><div class="${fillCls}" style="width:${pctWidth.toFixed(1)}%"></div></div>
          <div class="bar-val num">${valText}</div>
        </div>`;
      })
      .join("");

  // Use the portfolio weight, not a percentage of just the returned quotes.
  const quoteSummary = formatQuoteDateSummary(state.snapshot ? state.snapshot.quotes : null);
  const gaps = analysis.excludedHoldings;
  const byMarket = new Map();
  for(const item of gaps.filter(x=>x.quoteGap)){
    const m = byMarket.get(item.marketLabel) || {count:0, weight:0};
    m.count++; m.weight += item.weight;
    byMarket.set(item.marketLabel,m);
  }
  const labels = [...byMarket].map(([market,m])=>`${market} ${m.count} 檔（${fmtPct(m.weight)}）`).join("、");
  const holdings = analysis.positions.map(p=>`${p.code} 持股日 ${p.fund.date || "待核"}`).join(" · ");
  const gapLines = gaps.slice().sort((a,b)=>Number(b.quoteGap)-Number(a.quoteGap)).map(x=>`${x.ticker} ${x.name} · ${x.marketLabel}${x.marketReferenceDate ? "（市場別參考 "+x.marketReferenceDate+"）":""} · ${fmtPct(x.weight)} · ${x.reason}`);
  const mismatch = gaps.length - analysis.quoteGapCount;
  const sourceNote = gaps.some(x=>x.carriedDate) ? "。沿用的收盤價只供查閱，不計入漲跌與價格貢獻"
    : gaps.some(x=>x.marketReferenceDate) ? "。部分市場別參考先前快照，未沿用舊行情" : "";
  const futEstHtml =
    analysis.futuresEstImpact !== null
      ? ` · 台指期估算 <span class="${signClass(analysis.futuresEstImpact)}">${fmtSignedPct(
          analysis.futuresEstImpact,
          2,
          " pp"
        )}</span>（依加權指數 ${fmtSignedPct(analysis.taiexReturn)}，未計基差與選擇權 Delta）`
      : "";
  const impactHtml =
    analysis.totalReturnImpact !== null
      ? `單日現股價格貢獻估算 <span class="${signClass(analysis.totalReturnImpact)}">${fmtSignedPct(
          analysis.totalReturnImpact,
          2,
          " 個百分點"
        )}</span>${futEstHtml}`
      : `<strong class="coverage-warning">${gaps.length ? "部分現股無法計算" : analysis.hasIncomplete ? "持股明細尚未核齊" : "缺可比資料"}，暫不加總價格貢獻</strong>`;
  $("holdingsMeta").innerHTML = `${escapeHtml(holdings)}<br>${escapeHtml(quoteSummary)}<br>${impactHtml}
    <br>現股共 ${analysis.stockHoldings.length} 檔，可計算貢獻 ${analysis.stockHoldings.length - gaps.length} 檔（配置 ${fmtPct(analysis.quotedWeightSum)}）。
    行情或比價未涵蓋 ${analysis.quoteGapCount} 檔（配置 ${fmtPct(analysis.quoteGapWeight)}）。${escapeHtml(labels + sourceNote)}
    ${mismatch ? `<br>另有 ${mismatch} 檔（配置 ${fmtPct(analysis.excludedWeightSum-analysis.quoteGapWeight)}）持股日與行情日不符，保留個股漲跌供查閱。` : ""}
    ${gaps.length ? `<details class="coverage-gaps"${gaps.length<=5?" open":""}><summary>查看 ${gaps.length} 檔未計入明細與原因</summary>${gapLines.map(line=>"<div>"+escapeHtml(line)+"</div>").join("")}</details>` : ""}`;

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
    const typeLabel = h.assetType === "option" ? "選擇權 買權 賣權 衍生品" : h.assetType === "future" ? "期貨 衍生品" : "現股";
    return normalizeText(`${h.ticker} ${h.name} ${typeLabel}`).includes(filterQ);
  });

  const dir = state.sortDir === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    if (state.sortKey === "weight") {
      return (Math.abs(a.weight) - Math.abs(b.weight)) * dir;
    }
    const va = a[state.sortKey];
    const vb = b[state.sortKey];
    if (va === null && vb === null) return Math.abs(b.weight) - Math.abs(a.weight);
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

  const visible = state.showAllHoldings || filterQ ? rows : rows.slice(0, INITIAL_HOLDINGS_LIMIT);
  const tbody = $("holdingsBody");

  if (visible.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">找不到符合「${escapeHtml(state.holdingFilter)}」的標的。</td></tr>`;
    $("holdingsMoreWrap").innerHTML = "";
    return;
  }

  tbody.innerHTML = visible
    .map((h) => {
      const isExpanded = state.expandedStocks.has(h.key);
      const contribLines = h.breakdown
        .filter((b) => isHeld(b.fundWeight,b.qty))
        .map((b) => {
          const wText = b.portfolioWeight < 0 ? fmtSignedPct(b.portfolioWeight) : `${b.portfolioWeight.toFixed(2)}%`;
          return `<span>${escapeHtml(b.code)} ${wText}</span>`;
        })
        .join("");

      const marketLabel = h.marketLabel || "";
      const mktTag =
        !h.isDerivative && marketLabel
          ? `<div class="mkt-tag">${escapeHtml(marketLabel)} ${h.quoteDate ? escapeHtml(shortDate(h.quoteDate)) : h.carriedDate ? "當日行情未取得" : "行情待核"}</div>`
          : "";

      const retCell = h.isDerivative
        ? `<span class="muted">—</span><span class="ticker-sub">${escapeHtml(h.excludeReason)}</span>`
        : h.returnPct !== null
        ? `<span class="${signClass(h.returnPct)}">${fmtSignedPct(h.returnPct)}</span>${mktTag}${h.excludeReason ? '<div class="coverage-warning">'+escapeHtml(h.excludeReason)+'</div>' : ''}`
        : `<span class="muted">${escapeHtml(h.excludeReason || "無比價")}</span>${mktTag}`;

      let detailRow = "";
      if (isExpanded) {
        const unitLabel = h.isDerivative ? "口" : "股";
        const cards = h.breakdown
          .map((b) => {
            if (isHeld(b.fundWeight,b.qty)) {
              const qtyText =
                b.qty !== null && Number.isFinite(b.qty)
                  ? ` · 持有 ${b.qty.toLocaleString("zh-TW")} ${unitLabel}`
                  : "";
              return `<div class="detail-card">
                <strong>${escapeHtml(b.code)} ${escapeHtml(b.name)}</strong>
                ${!h.isDerivative ? "<div>持股日 "+escapeHtml(b.holdingDate || "待核")+"</div>" : ""}
                <div>基金內權重：<span class="num">${b.fundWeight < 0 ? fmtSignedPct(b.fundWeight) : fmtPct(b.fundWeight)}</span>${escapeHtml(qtyText)}</div>
                <div>對組合貢獻：<span class="num">${b.portfolioWeight < 0 ? fmtSignedPct(b.portfolioWeight) : fmtPct(b.portfolioWeight)}</span>（NT$${fmtCurrency(b.value)}）</div>
              </div>`;
            }
            return `<div class="detail-card muted">
              <strong>${escapeHtml(b.code)} ${escapeHtml(b.name)}</strong>
              <div>此期明細未列，部位待核</div>
            </div>`;
          })
          .join("");
        detailRow = `<tr class="detail-row"><td colspan="6"><div class="detail-grid">${cards}</div></td></tr>`;
      }

      const badgeHtml =
        h.assetType === "option"
          ? `<span class="badge badge-option" style="margin-right:0.35rem;">選擇權</span>`
          : h.assetType === "future"
          ? `<span class="badge badge-deriv" style="margin-right:0.35rem;">期貨</span>`
          : "";
      const cleanTicker = h.ticker.replace(/^(FUT|OPT|OTH):/, "");
      const subText = h.isDerivative
        ? `${cleanTicker === h.name ? "台灣期貨交易所" : cleanTicker} · ${h.weight < 0 ? "空方部位" : "多方部位"}`
        : `${h.ticker}${marketLabel ? ` (${marketLabel})` : ""}${h.price ? ` · 收盤 ${h.price}` : ""}`;

      return `<tr>
        <td>
          ${badgeHtml}<button type="button" class="row-btn" data-toggle-stock="${escapeHtml(h.key)}" aria-expanded="${isExpanded}">
            ${escapeHtml(h.name)}
          </button>
          <span class="ticker-sub num">${escapeHtml(subText)}</span>
        </td>
        <td class="num"><strong>${h.weight < 0 ? fmtSignedPct(h.weight) : fmtPct(h.weight)}</strong></td>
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
        ? `持股基準日 ${p.dateA}`
        : `持股基準日 ${p.dateA || "—"} / ${p.dateB || "—"}`;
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
  const selectedIds = state.positions.map((p) => p.id).filter((id) => state.portfolioFunds[id]);
  const listIds =
    selectedIds.length > 0
      ? selectedIds
      : ["0050", "006208", "00406A"].filter((c) => state.officialFunds[c]);

  $("sourcesSub").textContent =
    selectedIds.length > 0
      ? `顯示目前已選 ${selectedIds.length} 檔 ETF 的投信、持股基準日、規模口徑與已收錄部位組成。`
      : "尚未選擇 ETF，以下先以代表標的（0050、006208、00406A）為例。";

  $("sourcesGrid").innerHTML = listIds
    .map((id) => {
      const f = state.portfolioFunds[id];
      const futSum = Number(f.futuresNetSum ?? f.derivativesSum) || 0;
      const optSum = Number(f.optionsNetSum) || 0;
      const cashText =
        f.cashPct !== null && f.cashPct !== undefined && Number.isFinite(Number(f.cashPct))
          ? `${Number(f.cashPct).toFixed(2)}%（公告）`
          : "未揭露";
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
            <span class="badge ${f.isCustom ? "badge-custom" : f.strategy === "主動式" ? "badge-active" : ""}">${escapeHtml(f.isCustom ? "自訂籃子" : f.strategy)}</span>
          </span>
        </h3>
        <div class="source-meta num">
          <span>規模：${escapeHtml(fmtAum(f.aumYi))}${f.aumBasis ? `（${escapeHtml(f.aumBasis)}）` : ""}</span>
          <span>${escapeHtml(referenceNote(f))}</span>
          <span>現股資料 · ${f.complete?"已核對":"尚待核對"} · ${escapeHtml(f.source || "")}</span>
          <span>持股基準日：${escapeHtml(f.date || "—")}</span>
          <span>現股：${(f.stocks || []).length} 檔（${fmtPct(f.stockWeightSum)}）</span>
          <span>期貨多空：${f.derivativesUnverified ? "未查核" : Math.abs(futSum) > 0 ? fmtSignedPct(futSum) : "0%"}</span>
          <span>選擇權：${f.derivativesUnverified ? "未查核" : Math.abs(optSum) > 0 ? fmtSignedPct(optSum) : "0%"}</span>
          <span>公告現金：${escapeHtml(cashText)}</span>
        </div>
        <div>${links || `<span class="muted">${escapeHtml(f.source || "")}</span>`}</div>
      </div>`;
    })
    .join("");
}

/* ==================== VIEW 2: REVERSE LOOKUP ==================== */

function renderLookupView() {
  // Always strictly query officialFunds (never custom imports)
  const popular = getPopularStocks(state.officialFunds, 12);
  $("popularStockChips").innerHTML = popular
    .map(
      (s) => `<button type="button" class="chip" data-lookup-stock="${escapeHtml(s.ticker)}">
        <span>${escapeHtml(s.ticker)} ${escapeHtml(s.name)}</span>
        <span class="chip-aum">${s.etfCount}檔</span>
      </button>`
    )
    .join("");

  document.querySelectorAll("[data-lookup-sort]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.lookupSort === state.lookupSort);
  });

  const resultsEl = $("lookupResults");
  const q = state.lookupQuery.trim();
  if (!q) {
    resultsEl.innerHTML = `<section class="panel"><div class="empty-state">輸入股票代號（如 <code>2330</code>）或點選上方熱門公司，即可同時從「持股權重」與「估計持有金額（億元）」檢視收錄台股 ETF 與各投信部位。</div></section>`;
    return;
  }

  const matches = reverseLookupStock(q, state.officialFunds, state.lookupSort);
  if (matches.length === 0) {
    resultsEl.innerHTML = `<section class="panel"><div class="empty-state">收錄明細無「${escapeHtml(q)}」的符合列。未出現不代表未持有。</div></section>`;
    return;
  }

  const selectedIds = new Set(state.positions.map((p) => p.id));
  const quotes = state.snapshot?.quotes || {};

  resultsEl.innerHTML = matches
    .slice(0, 10)
    .map((m) => {
      const ret = Object.prototype.hasOwnProperty.call(quotes.returns || {}, m.ticker)
        ? quotes.returns[m.ticker]
        : null;
      const price = quotes.prices?.[m.ticker];
      const [carriedPrice, carriedDate] = quotes.carried?.[m.ticker] || [];
      const mkt = quotes.markets?.[m.ticker] || (carriedDate ? "TPEx" : "") || state.marketReference?.markets?.[m.ticker];
      const exclReason = quotes.excludedReasons?.[m.ticker];
      const mktDate = mkt === "TWSE" ? quotes.twseDate : mkt === "TPEx" ? quotes.tpexDate : quotes.date;
      const mktLabel = mkt === "TWSE" ? "上市" : mkt === "TPEx" ? "上櫃" : "";

      const issuerPillsHtml = m.issuerBreakdown
        .map(
          (g) => `<div class="issuer-stat-pill num">
            <strong>${escapeHtml(g.issuer)}</strong>
            <span>${amount(g.totalValueYi)}</span>
            <span class="muted">(${fmtPct(g.sharePct,1)} · ${g.fundCount}檔)</span>
          </div>`
        )
        .join("");

      const rows = m.holders
        .map((h) => {
          const isAdded = selectedIds.has(h.code);
          return `<tr>
            <td><strong>${escapeHtml(h.code)}</strong> ${escapeHtml(h.fundName)}</td>
            <td><span class="badge badge-issuer">${escapeHtml(h.issuer)}</span></td>
            <td><span class="badge ${h.strategy === "主動式" ? "badge-active" : ""}">${escapeHtml(h.strategy)}</span></td>
            <td class="num">${escapeHtml(fmtAum(h.aumYi))}</td>
            <td class="num">${fmtPct(h.weight)}${h.weight===0 && h.qty>0 ? ' <strong class="gain">仍持有</strong>' : ''}</td>
            <td class="num">${h.qty==null?"待核":fmtCurrency(h.qty)}</td>
            <td class="num">${amount(h.holdingValueYi)}</td>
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
            ret !== null
              ? ` (<span class="${signClass(ret)}">${fmtSignedPct(ret)}</span>)`
              : ` (${escapeHtml(exclReason || "無比價")})`
          }${mktDate ? ` · ${mktDate}` : ""}`
        : carriedDate
        ? ` · 上櫃當日收盤未取得，沿用 ${escapeHtml(carriedDate)} 收盤 ${carriedPrice}`
        : ` · ${mktLabel || "市場待核"}收盤行情未取得${!quotes.markets?.[m.ticker] && mktLabel ? "（市場別參考 "+escapeHtml(state.marketReference.date)+"）" : ""}`;

      return `<section class="panel">
        <div class="lookup-head">
          <h3>${escapeHtml(m.name)} <span class="muted num">${escapeHtml(m.ticker)}</span></h3>
          <span class="muted num" style="font-size:0.88rem;">
            收錄共 ${m.holders.length} 檔持有 · 合計估計 <strong>${amount(m.totalHoldingValueYi)}</strong>${quoteSub}
          </span>
        </div>
        <div class="field-label" style="margin-bottom:0.4rem;">各投信合計持有金額（收錄台股 ETF 合計）</div>
        <div class="issuer-chips-grid">${issuerPillsHtml}</div>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>ETF</th>
                <th>投信</th>
                <th>類型</th>
                <th class="num">基金規模</th>
                <th class="num">持股權重</th>
                <th class="num">持有股數</th><th class="num">估計持有金額</th>
                <th>持股日</th>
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

/* ==================== VIEW 3: COMPETITOR OBSERVATORY (STRICTLY OFFICIAL!) ==================== */

function renderIssuerEvidence() {
  const info = window.ETFIssuer?.disclosures?.(state.snapshot,state.prevSnapshot);
  if (!info) return new Map();
  const number = x => Number.isFinite(x) ? x.toLocaleString("zh-TW") : "—";
  $("issuerEvidenceLabel").textContent =
    `逐檔核對投信公告　已追蹤 ${info.tracked} 家 ${info.rows.length} 檔，當日可用 ${info.issuers} 家 ${info.usable} 檔，兩日可比 ${info.comparable} 檔`;
  const awaiting=info.rows.filter(r=>!r.valid).map(r=>r.code);
  $("issuerPending").textContent =
    (awaiting.length ? `已接來源，當日尚待核對 ${awaiting.join("、")}。` : "") +
    (info.pending.length ? `尚未接入的投信包括 ${info.pending.join("、")}。` : "");
  $("issuerEvidenceBody").innerHTML=info.rows.sort((a,b)=>
    Number(b.valid)-Number(a.valid) || b.count-a.count || a.issuer.localeCompare(b.issuer,"zh-TW") || a.code.localeCompare(b.code)
  ).map(r=>{
    const diff=r.change!=null&&r.rawDelta!=null&&r.change!==r.rawDelta;
    const link=r.source?`<a href="${escapeHtml(r.source)}" rel="noopener noreferrer" target="_blank">公告 ↗</a>`:"待核";
    return `<tr data-issuer-code="${escapeHtml(r.code)}"><td><strong>${escapeHtml(r.code)}</strong> ${link}<div class="ticker-sub">${escapeHtml(r.name)}</div></td>
      <td>${escapeHtml(r.issuer)}</td><td>${escapeHtml(r.latest||"—")}<div class="ticker-sub">已收錄 ${r.count} 日</div></td>
      <td class="num">${r.valid?r.aum.toFixed(4):"—"}</td><td class="num">${r.valid?r.nav.toFixed(2):"—"}</td><td class="num">${number(r.units)}</td>
      <td class="num">${number(r.change)}</td><td class="num${diff?" mismatch":""}">${number(r.rawDelta)}${diff?'<div>與公告不同</div>':""}</td>
      <td class="num">${r.conflict?"增減待核":fmtSignedAum(r.flow)}</td></tr>`;
  }).join("");
  return new Map(info.rows.map(r=>[r.code,r]));
}

function issuerSummary() {
  const official = state.issuerMode === "official";
  for (const [id, selected] of [["issuerSnapshotMode", !official], ["issuerOfficialMode", official]]) {
    $(id).setAttribute("aria-pressed", String(selected));
    $(id).classList.toggle("btn-primary", selected);
    $(id).classList.toggle("btn-soft", !selected);
  }
  if (!window.ETFIssuer) {
    $("issuerShareMeta").textContent = "總覽計算程式未載入，請重新整理網頁。";
    return [];
  }
  const s = window.ETFIssuer.summarize(state.snapshot, state.prevSnapshot, state.issuerMode);
  const {rankingDate, generatedAt} = state.snapshot;
  const stamp = Number.isFinite(Date.parse(generatedAt)) ?
    new Date(generatedAt).toLocaleString("zh-TW", {timeZone:"Asia/Taipei", hour12:false}) : "待核";
  $("issuerShareMeta").textContent = [
    (official ? "投信公告" : "快照估算") + " · 基準日 " + rankingDate,
    "快照產生於 " + stamp + "（台灣時間）",
    `收錄 ${s.count} 檔、${s.issuers.length} 家投信，可用 ${s.usable} 檔`,
    "占比分母 " + (s.total ? amount(s.total) : "待核")
  ].join(" ｜ ");
  $("issuerShareMethod").textContent = (official
    ? "規模採投信同日基金資產公告或申購買回清單的淨資產。"
    : "估算規模以當日快照單位數乘以同日預估淨值，可能與投信公告不同。") +
    "樣本占比只計本模式可用商品，並非全市場占有率。淨申贖估算以兩日單位數之差乘以當日淨值。";
  const span=state.issuerSpan;
  for(const n of [1,7,30,90]){
    const btn=$("issuerDays"+n);
    btn.setAttribute("aria-pressed",String(n===span));
    btn.classList.toggle("btn-primary",n===span);
    btn.classList.toggle("btn-soft",n!==span);
  }
  $("issuerRange").hidden=span===1;
  $("issuerAumLabel").textContent=span===1?"單日規模變動":"區間規模變動";
  $("issuerFlowLabel").textContent=span===1?"單日淨申贖估算":"累計淨申贖估算";
  $("issuerShareLabel").textContent=span===1?"樣本占比":"期末樣本占比";
  if(span!==1){
    const r=window.ETFIssuer.period(state.snapshot,window.etfRadarSnapshots||EMBED?.snapshots,state.issuerMode,span,s.issuers);
    const label=r.complete?`近 ${span} 天`:`未滿 ${span} 天，僅列可查區間`;
    $("issuerRangeLabel").textContent=r.days.length?
      `${label}　${r.days[0]} 收盤至 ${r.end} 收盤，共 ${r.days.length-1} 個交易日`:
      `近 ${span} 天　缺期初資料或交易日曆，暫不計算`;
    $("issuerRangeNote").textContent=`規模變動可比 ${r.count} 檔，淨申贖可估 ${r.flowCount||0} 檔。`+
      (!r.complete&&!official?"尚無完整期間的快照，可切換投信公告查看已回補的商品。":"")+
      (r.unchecked.length?`${r.unchecked.length} 檔的部分日期未涵蓋分割查核，僅供估算。`:"");
    $("issuerFullPeriod").hidden=official||r.complete;
    $("issuerShareMethod").textContent=(official?"採投信同日公告。":"採同日單位數及預估淨值。")+
      "以基準日往前推算日曆天數，遇休市取前一交易日收盤。期末規模與占比採當日全部可用樣本。區間變動只計全期資料齊全的商品，淨申贖按每日單位差乘當日淨值後累加。";
    $("issuerShareNotes").textContent=`全期可比檔數列在規模變動下方。「—」代表資料不足。`+
      (r.conflicts.length?`單位差與列報增減不符的商品有 ${r.conflicts.join("、")}，${official?"暫不計算淨申贖":"快照採兩日差額"}。`:"");
    return r.issuers;
  }
  const notes = [];
  for (const [reason,codes] of s.excluded)
    notes.push(`未納入 ${codes.length} 檔（${reason}${codes.length <= 6 ? " · " + codes.join("、") : ""}）`);
  if (!s.comparableDay) notes.push("無法確認前一交易日資料，暫停計算單日規模變動與淨申贖");
  else notes.push(`與 ${s.prev} 比較，僅列同一投信兩日可用商品一致的日變動` +
    (s.changed.length ? "（" + s.changed.join("、") + " 樣本異動）" : ""));
  if (s.mismatches.length) notes.push(`${s.mismatches.length} 檔單位增減欄與兩日差額不符（${s.mismatches.join("、")}），此處採兩日差額`);
  if (s.unchecked) notes.push(`${s.unchecked} 檔分割狀態待核，單位數異動可能包含分割，淨申贖僅供估算`);
  if (s.splits.length) notes.push("涉及分割，暫停計算該投信淨申贖（" + s.splits.join("、") + "）");
  $("issuerShareNotes").textContent = notes.join("。") + "。";
  if (EMBED) $("issuerUpdateInfo").textContent = "離線版本僅能重讀檔內最新快照。線上版週一至週五台灣時間 15:30、20:00 排程抓取資料。";
  return s.issuers;
}

function renderUniverseView() {
  const prevOfficial = state.prevSnapshot?.funds;
  const issuers = issuerSummary();
  const disclosures = renderIssuerEvidence();
  const funds = Object.values(state.officialFunds);
  $("universeHeading").textContent = funds.some(f => !(f.aumYi > 0)) ?
    "收錄清單（部分規模待核，暫不排名）" : `樣本規模排行（${funds.length} 檔）`;

  $("resetIssuerFilterBtn").classList.toggle("hidden", state.universeIssuerFilter === "all");

  $("issuerSummaryBody").innerHTML = issuers
    .map((row) => {
      const selected = state.universeIssuerFilter === row.issuer;
      const barW = row.marketSharePct==null?0:Math.min(100, Math.max(0, row.marketSharePct));
      const paired=state.issuerSpan===1?"":`<small title="${escapeHtml(row.pairedCodes?.join("、")||"")}">區間可比 ${row.paired||0} 檔</small>`;
      return `<tr class="clickable-row ${row.paired?"period-ok":""} ${selected ? "is-selected-row" : ""}" data-select-issuer="${escapeHtml(row.issuer)}">
        <td><strong>${escapeHtml(row.issuer)}</strong></td>
        <td class="num">${row.fundCount}／${row.collectedCount} 檔 <span class="muted">(${row.passiveCount}被 / ${row.activeCount}主)</span></td>
        <td class="num"><strong>${amount(row.totalAumYi)}</strong></td>
        <td class="num ${signClass(row.aumDeltaYi)}">${fmtSignedAum(row.aumDeltaYi)}${paired}</td>
        <td class="num ${signClass(row.netFlowYi)}">${fmtSignedAum(row.netFlowYi)}</td>
        <td class="num">
          <div class="overlap-cell">
            <span class="mini-bar"><span style="width:${barW.toFixed(3)}%"></span></span>
            <strong>${fmtPct(row.marketSharePct, 3)}</strong>
          </div>
        </td>
        <td class="muted num">${escapeHtml(row.topFunds.join("、") || "—")}</td>
      </tr>`;
    })
    .join("");

  // Top N ETF Table — strictly officialFunds!
  const selectedIds = new Set(state.positions.map((p) => p.id));
  const uq = normalizeText(state.universeSearch);
  const list = getSortedOfficialFunds().filter((f) => {
    if (state.universeIssuerFilter !== "all" && (f.issuer || "") !== state.universeIssuerFilter) return false;
    if (state.universeStrategyFilter !== "all" && f.strategy !== state.universeStrategyFilter) return false;
    if (uq && !normalizeText(`${f.code} ${f.name} ${f.issuer || ""}`).includes(uq)) return false;
    return true;
  });

  const hasFilter =
    Boolean(uq) ||
    state.universeIssuerFilter !== "all" ||
    state.universeStrategyFilter !== "all";
  const visibleList =
    state.showAllUniverse || hasFilter ? list : list.slice(0, INITIAL_UNIVERSE_LIMIT);

  $("universeBody").innerHTML = visibleList
    .map((f) => {
      const isAdded = selectedIds.has(f.code);
      const badgeClass = f.strategy === "主動式" ? "badge badge-active" : "badge";
      const prevF = prevOfficial ? prevOfficial[f.code] : null;
      const disclosure = disclosures.get(f.code);
      const aumDelta = disclosure?.delta ?? f.aumDayDeltaYi;
      const rankDelta =
        prevF && f.aumRank && f.aumRank <= 200 && prevF.aumRank ? prevF.aumRank - f.aumRank : 0;
      const rankIndicator =
        rankDelta > 0
          ? ` <span class="gain" title="名次上升 ${rankDelta}">▲${rankDelta}</span>`
          : rankDelta < 0
          ? ` <span class="loss" title="名次下降 ${Math.abs(rankDelta)}">▼${Math.abs(rankDelta)}</span>`
          : "";

      const flow = disclosure?.conflict ? null : disclosure?.flow ?? f.netFlowYi;
      const flowCell =
        flow != null
          ? `<div class="${signClass(flow)}">${fmtSignedAum(flow)}</div><div class="ticker-sub">${escapeHtml(fmtUnitLots(disclosure?.change??f.unitChange))}</div>`
          : `<span class="muted">—</span>`;

      const futSum = Number(f.futuresNetSum ?? f.derivativesSum) || 0;
      const optSum = Number(f.optionsNetSum) || 0;
      const cashDisp =
        f.cashPct !== null && f.cashPct !== undefined && Number.isFinite(Number(f.cashPct))
          ? `現 ${Number(f.cashPct).toFixed(2)}%`
          : "現 未揭露";
      const partsHtml = [
        `<span>股 ${f.stockWeightSum.toFixed(1)}%</span>`,
        Math.abs(futSum) >= 0.01 ? `<span class="badge badge-deriv">期 ${fmtSignedPct(futSum, 1)}</span>` : "",
        Math.abs(optSum) >= 0.01 ? `<span class="badge badge-option">選 ${fmtSignedPct(optSum, 1)}</span>` : "",
        `<span class="muted" style="font-size:0.78rem;">${cashDisp}</span>`,
      ]
        .filter(Boolean)
        .join(" ");

      return `<tr>
        <td class="num muted">${f.aumRank ? "#"+f.aumRank : "—"}${rankIndicator}</td>
        <td>
          <strong>${escapeHtml(f.code)}</strong> ${escapeHtml(f.name)}
          ${disclosure?.source ? `<a href="${escapeHtml(disclosure.source)}" target="_blank" rel="noopener noreferrer">投信公告↗</a>` : ""}
          ${f.url ? `<a href="${escapeHtml(f.url)}" target="_blank" rel="noopener" style="font-size:0.76rem; margin-left:0.25rem; white-space:nowrap;">明細↗</a>` : ""}
        </td>
        <td><span class="badge badge-issuer">${escapeHtml(f.issuer || "—")}</span></td>
        <td><span class="${badgeClass}">${escapeHtml(f.strategy)}</span></td>
        <td class="num">${escapeHtml(fmtAum(f.aumYi))}<div class="ticker-sub">${escapeHtml(f.aumBasis)}</div><div class="ticker-sub">${escapeHtml(referenceNote(f))}</div></td>
        <td class="num ${signClass(aumDelta)}">${fmtSignedAum(aumDelta)}</td>
        <td class="num">${flowCell}</td>
        <td class="num" style="white-space:normal; min-width:11rem;">${partsHtml}</td>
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

  const moreWrap = $("universeMoreWrap");
  if (moreWrap) {
    if (!hasFilter && list.length > INITIAL_UNIVERSE_LIMIT) {
      moreWrap.innerHTML = `<button type="button" class="btn btn-soft btn-sm" id="toggleMoreUniverseBtn">${
        state.showAllUniverse ? `收合為 ${INITIAL_UNIVERSE_LIMIT} 檔` : `展開全部 ${list.length} 檔台股 ETF`
      }</button>`;
    } else {
      moreWrap.innerHTML = "";
    }
  }

  renderDiffPanel();
}

async function renderDiffPanel() {
  const fundSel = $("diffFundSelect");
  const dateSel = $("diffBaseDateSelect");
  const noticeEl = $("diffDateNotice");
  const summaryEl = $("diffSummary");
  const wrapEl = $("diffTableWrap");

  const officialList = getSortedOfficialFunds();
  fundSel.innerHTML = officialList
    .map(
      (f) =>
        `<option value="${escapeHtml(f.code)}">${escapeHtml(f.code)} ${escapeHtml(f.name)}（${escapeHtml(
          f.issuer || ""
        )}）</option>`
    )
    .join("");
  if (officialList.some((f) => f.code === state.diffFundCode)) {
    fundSel.value = state.diffFundCode;
  } else if (officialList.length > 0) {
    state.diffFundCode = officialList[0].code;
    fundSel.value = state.diffFundCode;
  }

  const currSnapDate = getEffectiveCurrentDate();
  const allDates = (state.historyIndex && state.historyIndex.dates) || [];
  const otherDates = allDates.filter((d) => d.date < currSnapDate);

  if (otherDates.length === 0) {
    dateSel.innerHTML = `<option value="">尚無其他歷史快照可比對</option>`;
    noticeEl.classList.add("hidden");
    summaryEl.innerHTML = "";
    wrapEl.innerHTML = `<div class="empty-state">每日排程歸檔至少 2 天歷史快照後，此區將自動顯示單檔 ETF 的持股與衍生品異動。</div>`;
    return;
  }

  dateSel.innerHTML = otherDates
    .map((d) => `<option value="${escapeHtml(d.date)}">對比歷史快照：${escapeHtml(d.date)}</option>`)
    .join("");
  if (!otherDates.some((d) => d.date === state.diffBaseDate)) {
    state.diffBaseDate = otherDates[0].date;
  }
  dateSel.value = state.diffBaseDate;

  const expectedKey = [currSnapDate,state.diffBaseDate,state.diffFundCode].join("/");
  let baseSnap = null;
  try {
    baseSnap = await fetchSnapshotByKey(state.diffBaseDate, false);
  } catch {
    noticeEl.classList.add("hidden");
    wrapEl.innerHTML = `<div class="empty-state">讀取比較基準快照（${escapeHtml(state.diffBaseDate)}）失敗。</div>`;
    return;
  }

  if (expectedKey !== [getEffectiveCurrentDate(),state.diffBaseDate,state.diffFundCode].join("/")) return;
  const diff = compareFundSnapshots(state.diffFundCode, state.officialFunds, baseSnap.funds);
  if (!diff) {
    noticeEl.classList.add("hidden");
    summaryEl.innerHTML = "";
    wrapEl.innerHTML = `<div class="empty-state">${escapeHtml(state.diffFundCode)} 在 ${escapeHtml(
      state.diffBaseDate
    )} 未收錄於所選樣本，無法直接比對。</div>`;
    return;
  }

  // Explicitly surface TRUE holdings dates vs snapshot dates!
  const prevHold = diff.prevHoldingDate || "未知";
  const currHold = diff.currHoldingDate || "未知";
  if (diff.sameHoldingDate) {
    noticeEl.textContent = `提醒：所選兩份快照（${state.diffBaseDate} 與 ${currSnapDate}）中，${diff.code} 的實際持股基準日皆為 ${currHold}（尚未發布新一期明細）。`;
    noticeEl.classList.remove("hidden");
  } else if (prevHold !== state.diffBaseDate || currHold !== currSnapDate) {
    noticeEl.textContent = `持股日期對齊提醒：所選快照日為 ${state.diffBaseDate} → ${currSnapDate}，但 ${diff.code} 的真實持股基準日為 ${prevHold} → ${currHold}（下表已直接使用真實持股基準日標示）。`;
    noticeEl.classList.remove("hidden");
  } else {
    noticeEl.classList.add("hidden");
  }

  const wordingNote = diff.hasShareComparison
    ? "（含股數／口數變動對照）"
    : "（缺少可比股數或日期，暫不判斷增減持）";

  summaryEl.innerHTML = `
    <span class="diff-pill">真實持股基準日：<strong>${escapeHtml(prevHold)} → ${escapeHtml(currHold)}</strong></span>
    <span class="diff-pill num">兩期規模差：<strong class="${signClass(diff.aumDelta)}">${fmtSignedAum(diff.aumDelta)}</strong>${
      diff.netFlowYi !== null ? ` · 淨申贖 <strong class="${signClass(diff.netFlowYi)}">${fmtSignedAum(diff.netFlowYi)}</strong>` : ""
    }</span>
    <span class="diff-pill num">期貨變動：<strong class="${signClass(diff.futDelta)}">${fmtSignedPct(diff.futDelta, 2, " pp")}</strong>${
      Math.abs(diff.optCurr) >= 0.01 || Math.abs(diff.optDelta) >= 0.01
        ? ` · 選擇權現 ${fmtSignedPct(diff.optCurr)}`
        : ""
    }</span>
    <span class="diff-pill">新進 <strong>${diff.addedCount}</strong> · 剔除 <strong>${diff.removedCount}</strong> · 待核 <strong>${diff.unknownCount}</strong> · 權重上升 <strong>${diff.weightUpCount}</strong> · 權重下降 <strong>${diff.weightDownCount}</strong> <span class="muted">${wordingNote}</span></span>
  `;

  const rows =
    state.diffFilter === "changed"
      ? diff.changes.filter((c) => c.status !== "flat" || (c.qtyDelta !== null && c.qtyDelta !== 0))
      : diff.changes;

  if (rows.length === 0) {
    wrapEl.innerHTML = `<div class="empty-state">此區間內 ${escapeHtml(diff.code)} 各部位權重變動皆小於 0.01%（可切換「顯示全部部位」檢視）。</div>`;
    return;
  }

  const bodyHtml = rows
    .map((c) => {
      const unitLabel = c.isDerivative ? "口" : "股";
      let statusBadge = `<span class="muted">持平</span>`;
      if (c.status === "unknown") {
        statusBadge = '<span class="muted">待核（缺列、缺數或日期不可比）</span>';
      } else if (c.status === "new") {
        statusBadge = `<span class="badge badge-new">新進</span>`;
      } else if (c.status === "removed") {
        statusBadge = `<span class="badge badge-removed">剔除</span>`;
      } else if (c.qtyDelta !== null) {
        if (c.qtyDelta > 0) statusBadge = `<span class="gain">增持</span>`;
        else if (c.qtyDelta < 0) statusBadge = `<span class="loss">${c.currQty>0 && c.currWeight===0 ? "減持，仍持有" : "減持"}</span>`;
        else if (c.status === "up") statusBadge = `<span class="gain">權重上升（${unitLabel}數未變）</span>`;
        else if (c.status === "down") statusBadge = `<span class="loss">權重下降（${unitLabel}數未變）</span>`;
      } else if (c.status === "up") {
        statusBadge = `<span class="gain">權重上升</span>`;
      } else if (c.status === "down") {
        statusBadge = `<span class="loss">權重下降</span>`;
      }

      const typeTag =
        c.assetType === "option"
          ? `<span class="badge badge-option" style="margin-right:0.3rem;">選擇權</span>`
          : c.assetType === "future"
          ? `<span class="badge badge-deriv" style="margin-right:0.3rem;">期貨</span>`
          : "";
      const cleanTicker = c.ticker.replace(/^(FUT|OPT|OTH):/, "");
      const qtyCell =
        c.qtyDelta !== null
          ? `<span class="${signClass(c.qtyDelta)}">${c.qtyDelta > 0 ? "+" : ""}${c.qtyDelta.toLocaleString("zh-TW")} ${unitLabel}</span>`
          : c.currQty !== null
          ? `<span class="muted">現 ${c.currQty.toLocaleString("zh-TW")} ${unitLabel}</span>`
          : `<span class="muted">—</span>`;

      return `<tr>
        <td>${typeTag}<strong>${escapeHtml(c.name)}</strong> ${cleanTicker !== c.name ? `<span class="muted num">${escapeHtml(cleanTicker)}</span>` : ""}</td>
        <td>${statusBadge}</td>
        <td class="num">${c.prevWeight < 0 ? fmtSignedPct(c.prevWeight) : fmtPct(c.prevWeight)}</td>
        <td class="num"><strong>${c.currWeight < 0 ? fmtSignedPct(c.currWeight) : fmtPct(c.currWeight)}</strong></td>
        <td class="num ${signClass(c.deltaWeight)}">${fmtSignedPct(c.deltaWeight, 2, " pp")}</td>
        <td class="num">${qtyCell}<div class="ticker-sub">${fmtCurrency(c.prevQty)} → ${fmtCurrency(c.currQty)} ${unitLabel}</div></td>
      </tr>`;
    })
    .join("");

  wrapEl.innerHTML = `<table>
    <thead>
      <tr>
        <th>標的（現股／期貨／選擇權）</th>
        <th>變動判讀</th>
        <th class="num">${escapeHtml(prevHold)} 權重</th>
        <th class="num">${escapeHtml(currHold)} 權重</th>
        <th class="num">權重變動</th>
        <th class="num">異動量與兩期餘額</th>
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

function syncUniverseUrl() {
  if (EMBED || !window.history?.replaceState || state.view !== "universe") return;
  const url = new URL(window.location.href);
  url.search = "?view=universe";
  if(state.issuerMode==="official") url.searchParams.set("mode","official");
  if(state.issuerSpan!==1) url.searchParams.set("days",String(state.issuerSpan));
  if (state.selectedDateKey !== "latest") url.searchParams.set("d", state.selectedDateKey);
  window.history.replaceState({}, "", url.toString());
}

function switchView(viewName) {
  state.view = viewName;
  document.body.classList.toggle("research-active", ["flows","payout","radar"].includes(viewName));
  ["flows","payout","radar","portfolio", "lookup", "universe"].forEach((v) => {
    $(`view-${v}`).classList.toggle("hidden", v !== viewName);
  });
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.view === viewName);
  });
  if(viewName==="radar")window.ETFOpenRadar?.();
}

function addPosition(id, defaultAmount = "100000") {
  if (!state.portfolioFunds[id]) return;
  if (state.positions.some((p) => p.id === id)) return;
  if (state.positions.length >= MAX_POSITIONS) {
    showToast(`最多同時分析 ${MAX_POSITIONS} 檔 ETF`);
    return;
  }
  state.positions.push({ id, amountStr: defaultAmount });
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
    "排除原因",
    "報酬貢獻(百分點)",
    ...analysis.positions.map((p) => `${p.code}貢獻(%)`),
    "持股基準日","市場別參考日",
  ];

  const lines = [headers.join(",")];
  for (const h of analysis.holdings) {
    const typeText = h.assetType === "option" ? "選擇權" : h.assetType === "future" ? "期貨" : "現股";
    const row = [
      typeText,
      h.ticker.replace(/^(FUT|OPT|OTH):/, ""),
      `"${String(h.name).replace(/"/g, '""')}"`,
      h.weight.toFixed(4),
      Math.round(h.value),
      h.market || h.marketLabel || "",
      h.quoteDate || "",
      h.returnPct !== null ? h.returnPct.toFixed(2) : "",
      `"${String(h.excludeReason || "").replace(/"/g, '""')}"`,
      h.impact !== null ? h.impact.toFixed(4) : "",
      ...h.breakdown.map((b) => b.portfolioWeight.toFixed(4)),
      h.holdingDates?.join(" / ") || "",h.marketReferenceDate || "",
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
  showToast("已匯出已收錄部位 CSV");
}

function copyShareUrl() {
  if(EMBED) return showToast("離線檔不產生含本機路徑的連結");
  if (state.positions.length === 0) {
    showToast("請先加入至少一檔 ETF");
    return;
  }
  const encoded = state.positions
    .map((p) => `${p.id}:${Number(p.amountStr) > 0 ? Number(p.amountStr) : 100000}`)
    .join(",");
  const url = new URL(window.location.href);
  const params = new URLSearchParams();
  params.set("p", encoded);
  // Preserve selected historical date in share link!
  if (state.selectedDateKey !== "latest") {
    params.set("d", state.selectedDateKey);
  }
  if (!state.includeDerivatives) {
    params.set("deriv", "0");
  }
  url.search = `?${params.toString()}`;
  window.history.replaceState({}, "", url.toString());

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url.toString()).then(
      () => showToast(state.selectedDateKey !== "latest" ? `已複製分享連結（含歷史日期 ${state.selectedDateKey}）` : "已複製組合分享連結！"),
      () => showToast("網址列已更新為分享連結")
    );
  } else {
    showToast("網址列已更新為分享連結");
  }
}

/* ==================== EVENT WIRING ==================== */

function bindEvents() {
  $("auditActions")?.addEventListener("click", async (e)=>{
    const btn=e.target.closest("button");
    if (!btn) return;
    if(state.selectedDateKey!=="latest") await activateSnapshot("latest", false);
    state.diffFundCode="00981A"; state.diffBaseDate=findPreviousDate(getEffectiveCurrentDate());
    if (btn.dataset.ticker) {
      state.lookupQuery=btn.dataset.ticker; $("stockSearch").value=state.lookupQuery;
      switchView("lookup");
    } else {
      switchView("universe");
    }
    renderAll();
    if(!btn.dataset.ticker) $("diffPanel").scrollIntoView({block:"start"});
  });
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchView(btn.dataset.view);
      syncUniverseUrl();
    });
  });

  $("snapshotDateSelect").addEventListener("change", async (e) => {
    const key = e.target.value;
    try {
      await activateSnapshot(key, false);
      syncUniverseUrl();
      renderAll();
      showToast(key === "latest" ? "已切換回最新快照" : `已載入 ${key} 歷史快照`);
    } catch (err) {
      showToast(`切換快照失敗：${err.message}`);
    }
  });

  $("backToLatestBtn").addEventListener("click", async () => {
    await activateSnapshot("latest", false);
    syncUniverseUrl();
    renderAll();
    showToast("已切回最新快照");
  });

  $("demoPairBtn").addEventListener("click", () => {
    state.positions = (EMBED?.focus ? ["0050","00981A"] : ["0050", "006208"])
      .filter((c) => state.officialFunds[c])
      .map((id) => ({ id, amountStr: "100000" }));
    state.expandedStocks.clear();
    state.expandedPairs.clear();
    savePositions();
    renderAll();
    showToast("已載入示範組合");
  });

  $("demoDivBtn").addEventListener("click", () => {
    state.positions = ["0056", "00878", "00919"]
      .filter((c) => state.officialFunds[c])
      .map((id) => ({ id, amountStr: "100000" }));
    state.expandedStocks.clear();
    state.expandedPairs.clear();
    savePositions();
    renderAll();
    showToast("已載入高股息三雄（0056＋00878＋00919）");
  });

  $("demoActiveBtn").addEventListener("click", () => {
    state.positions = ["00406A", "00981A"]
      .filter((c) => state.officialFunds[c])
      .map((id) => ({ id, amountStr: "100000" }));
    state.includeDerivatives = true;
    state.expandedStocks.clear();
    state.expandedPairs.clear();
    savePositions();
    renderAll();
    showToast("已載入 00406A＋00981A（含期貨與選擇權示範）");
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

  document.querySelectorAll("[data-deriv-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.includeDerivatives = btn.dataset.derivMode === "include";
      renderAnalysis();
    });
  });

  $("etfChoices").addEventListener("click", (e) => {
    const toggle = e.target.closest("#toggleChoicesBtn");
    if (toggle) {
      state.showAllChoices = !state.showAllChoices;
      renderChoices();
      return;
    }
    const btn = e.target.closest("[data-add-id]");
    if (btn && !btn.disabled) {
      addPosition(btn.dataset.addId, "100000");
    }
  });

  $("positionsContainer").addEventListener("input", (e) => {
    const inp = e.target.closest("[data-amount-id]");
    if (!inp) return;
    const pos = state.positions.find((p) => p.id === inp.dataset.amountId);
    if (pos) {
      pos.amountStr = inp.value;
      savePositions();
      renderAnalysis();
    }
  });

  $("positionsContainer").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-remove-id]");
    if (rm) {
      state.positions = state.positions.filter((p) => p.id !== rm.dataset.removeId);
      savePositions();
      renderAll();
      return;
    }
    const qa = e.target.closest("[data-quick-add]");
    if (qa) {
      const pos = state.positions.find((p) => p.id === qa.dataset.quickAdd);
      if (pos) {
        const cur = Number(pos.amountStr) || 0;
        pos.amountStr = String(cur + 100000);
        savePositions();
        renderPositions();
        renderAnalysis();
      }
    }
  });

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

  $("overlapBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-toggle-pair]");
    if (!btn) return;
    const id = btn.dataset.togglePair;
    if (state.expandedPairs.has(id)) state.expandedPairs.delete(id);
    else state.expandedPairs.add(id);
    if (state.lastAnalysis) renderOverlapTable(state.lastAnalysis);
  });

  // Reverse Lookup events
  $("stockSearch").addEventListener("input", (e) => {
    state.lookupQuery = e.target.value;
    renderLookupView();
  });

  document.querySelectorAll("[data-lookup-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.lookupSort = btn.dataset.lookupSort;
      renderLookupView();
    });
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

  $("universeSearch").addEventListener("input", (e) => {
    state.universeSearch = e.target.value;
    renderUniverseView();
  });

  $("universeMoreWrap").addEventListener("click", (e) => {
    if (e.target.closest("#toggleMoreUniverseBtn")) {
      state.showAllUniverse = !state.showAllUniverse;
      renderUniverseView();
    }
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

  document.body.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-add-and-jump]");
    if (!btn || btn.disabled) return;
    addPosition(btn.dataset.addAndJump, "100000");
    switchView("portfolio");
    showToast(`已將 ${btn.dataset.addAndJump} 加入組合`);
  });

  document.addEventListener?.("etf-snapshots",()=>{
    if(state.snapshot && state.issuerSpan!==1)renderUniverseView();
  });
  for(const n of [1,7,30,90])$("issuerDays"+n).addEventListener("click",()=>{
    state.issuerSpan=n;
    syncUniverseUrl();
    if(state.snapshot)renderUniverseView();
  });
  $("issuerFullPeriod").addEventListener("click",()=>{
    state.issuerMode="official";
    syncUniverseUrl();
    if(state.snapshot)renderUniverseView();
  });
  for (const [id, mode] of [["issuerSnapshotMode", "snapshot"], ["issuerOfficialMode", "official"]]) {
    $(id).addEventListener("click", () => {
      state.issuerMode = mode;
      syncUniverseUrl();
      if (state.snapshot) renderUniverseView();
    });
  }
  $("reloadSnapshotBtn").addEventListener("click", async () => {
    const oldIndex = state.historyIndex;
    const button = $("reloadSnapshotBtn");
    button.disabled = true;
    button.textContent = "讀取最新快照中…";
    $("snapshotDateSelect").disabled = true;
    try {
      if (!(await fetchHistoryIndex(true))?.latest) throw new Error("無法取得最新日期");
      state.snapshotCache.clear();
      await activateSnapshot("latest", true);
      syncUniverseUrl();
      renderAll();
      showToast("已重新讀取最新快照 " + state.snapshot.rankingDate);
    } catch (err) {
      state.historyIndex = oldIndex;
      state.snapshotCache.clear();
      showToast(`讀取失敗：${err.message}`);
    } finally {
      $("snapshotDateSelect").disabled = false;
      button.disabled = false;
      button.textContent = "重新讀取最新快照";
    }
  });

  // Custom CSV import — isolated under `custom:<CODE>`, NEVER touches officialFunds!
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
      state.customFunds[fund.id] = fund;
      saveCustomFunds();
      rebuildFundMaps();
      addPosition(fund.id, "100000");
      msgEl.textContent = `已匯入自訂籃子 ${fund.code}（${fund.stocks.length} 檔持股，獨立儲存不影響官方榜單）`;
      $("customImportForm").reset();
      $("customDate").value = new Date().toISOString().slice(0, 10);
      switchView("portfolio");
      showToast(`已匯入自訂籃子 ${fund.code}`);
    } catch (err) {
      msgEl.textContent = err.message;
    }
  });

  $("clearCustomBtn").addEventListener("click", () => {
    state.customFunds = {};
    saveCustomFunds();
    rebuildFundMaps();
    state.positions = state.positions.filter((p) => state.portfolioFunds[p.id]);
    savePositions();
    renderAll();
    showToast("已清除所有自訂籃子");
  });
}

async function init() {
  loadCustomFunds();
  bindEvents();
  const view = new URLSearchParams(location.search).get("view");
  if(view==="universe" && new URLSearchParams(location.search).get("mode")==="official")state.issuerMode="official";
  const span=Number(new URLSearchParams(location.search).get("days"));
  if(view==="universe"&&[7,30,90].includes(span))state.issuerSpan=span;
  switchView(["radar","universe"].includes(view) ? view : location.search ? "portfolio" : "flows");
  try {
    await fetchHistoryIndex(false);
    // Restore historical snapshot date from URL `?d=YYYY-MM-DD` if present!
    const params = new URLSearchParams(window.location.search);
    const dParam = (params.get("d") || "").trim();
    const validDates = new Set(((state.historyIndex && state.historyIndex.dates) || []).map((x) => x.date));
    const initialKey =
      dParam && validDates.has(dParam) && dParam !== (state.historyIndex && state.historyIndex.latest)
        ? dParam
        : "latest";

    await activateSnapshot(initialKey, false);
    loadInitialPositionsFromUrlOrStorage();
    if(EMBED && !EMBED.focus && state.officialFunds["00981A"]) state.diffFundCode="00981A";
    if(EMBED?.focus && state.selectedDateKey==="latest") {
      state.diffFundCode="00981A"; state.diffBaseDate="2026-12-11";
      state.lookupQuery="3231"; $("stockSearch").value="3231";
      switchView("lookup");
    }
    renderAll();
    if(view==="universe"&&location.hash==="#issuerShareHeading")$("issuerShareHeading").scrollIntoView();
    if(view==="universe"&&location.hash==="#issuerEvidence"){
      $("issuerEvidence").open=true;
      $("issuerEvidence").scrollIntoView();
    }
  } catch (err) {
    $("coverageText").textContent = `載入資料快照失敗：${err.message}`;
    $("snapshotDateSelect").innerHTML = `<option value="latest">載入失敗</option>`;
  }
}

init();
