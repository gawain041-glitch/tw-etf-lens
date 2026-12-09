import {
  analyzePortfolio,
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
  snapshot: null,
  customFunds: {},
  funds: {},
  positions: [], // [{ code, amountStr }]
  searchQuery: "",
  strategyFilter: "all",
  showAllChoices: false,
  holdingFilter: "",
  showAllHoldings: false,
  sortKey: "weight",
  sortDir: "desc",
  expandedStocks: new Set(),
  expandedPairs: new Set(),
  lookupQuery: "",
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

function signClass(val) {
  if (val === null || val === undefined || !Number.isFinite(val) || val === 0) return "muted";
  return val > 0 ? "gain" : "loss";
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
  // 1. Check URL query ?p=0050:100000,006208:100000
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

  // 2. Check localStorage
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

  // 3. Default welcoming demo: 0050 + 00878
  const defaults = ["0050", "00878"].filter((c) => state.funds[c]);
  if (defaults.length > 0) {
    state.positions = defaults.map((code) => ({ code, amountStr: "100000" }));
  }
}

async function fetchSnapshot(bustCache = false) {
  const url = bustCache ? `./data/snapshot.json?t=${Date.now()}` : "./data/snapshot.json";
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`無法載入快照 (${res.status})`);
  state.snapshot = await res.json();
  mergeFunds();
}

/* ==================== RENDERING ==================== */

function renderHeaderAndCoverage() {
  const snap = state.snapshot;
  if (!snap) return;

  const badge = $("headerDateBadge");
  const latestDate = snap.latestHoldingDate || snap.rankingDate || "";
  badge.textContent = latestDate ? `持股基準日 ${latestDate}` : "快照已載入";

  const stats = snap.stats || {};
  const customCount = Object.keys(state.customFunds).length;
  const customSuffix = customCount > 0 ? ` ＋ 自訂 ${customCount} 檔` : "";
  $("coverageText").textContent =
    `收錄台股 AUM 前 ${stats.totalFunds || 0} 大 ETF（被動 ${stats.passiveCount || 0}、主動 ${stats.activeCount || 0}）${customSuffix}，` +
    `完整股票明細 ${stats.completeCount || 0} 檔，最新基準日 ${latestDate || "—"}。每次可分析 1～${MAX_POSITIONS} 檔。`;

  const genAt = snap.generatedAt ? snap.generatedAt.replace("T", " ").slice(0, 16) : "";
  $("universeMeta").textContent =
    `規模排名日 ${snap.rankingDate || "—"} · 收盤行情日 ${(snap.quotes && snap.quotes.date) || "—"} · 快照產出 ${genAt}`;
}

function renderChoices() {
  const container = $("etfChoices");
  const q = normalizeText(state.searchQuery);
  const selectedCodes = new Set(state.positions.map((p) => p.code));
  const atLimit = state.positions.length >= MAX_POSITIONS;

  const matched = getSortedFundsList().filter((f) => {
    if (state.strategyFilter !== "all" && f.strategy !== state.strategyFilter) {
      return false;
    }
    if (!q) return true;
    const hay = normalizeText(`${f.code} ${f.name} ${f.fullName || ""} ${f.strategy} ${f.market}`);
    return hay.includes(q);
  });

  if (matched.length === 0) {
    container.innerHTML = `<span class="muted" style="font-size:0.9rem;">沒有符合條件的台股 ETF，可試試切換「反查個股」搜尋公司名稱。</span>`;
    return;
  }

  const visible =
    state.showAllChoices || q
      ? matched
      : matched.slice(0, INITIAL_CHOICES_LIMIT);

  const html = visible
    .map((f) => {
      const isAdded = selectedCodes.has(f.code);
      const noHoldings = !(f.stocks && f.stocks.length > 0);
      const disabled = isAdded || noHoldings || atLimit;
      const suffix = isAdded ? "（已加入）" : noHoldings ? "（持股待補）" : "";
      const aumTag = f.aumYi > 0 ? `<span class="chip-aum">${Math.round(f.aumYi).toLocaleString()}億</span>` : `<span class="chip-aum">自訂</span>`;
      return `<button type="button" class="chip" data-add-code="${escapeHtml(f.code)}" ${disabled ? "disabled" : ""}>
        <span>${escapeHtml(f.code)} ${escapeHtml(f.name)}${suffix}</span>
        ${isAdded ? "" : aumTag}
      </button>`;
    })
    .join("");

  const toggleBtn =
    !q && matched.length > INITIAL_CHOICES_LIMIT
      ? `<button type="button" class="chip chip-toggle" id="toggleChoicesBtn">${
          state.showAllChoices ? "收合清單" : `顯示全部 ${matched.length} 檔`
        }</button>`
      : "";

  container.innerHTML = html + toggleBtn;
}

function renderPositions() {
  const container = $("positionsContainer");
  if (state.positions.length === 0) {
    container.innerHTML = `<div class="empty-state">尚未加入任何 ETF。請點選上方標籤或「載入示範」開始透視你的實際持股。</div>`;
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
      return `<div class="position-row" data-pos-code="${escapeHtml(pos.code)}">
        <div class="position-info">
          <div class="position-code">
            <span>${escapeHtml(f.code)}</span>
            <span class="${badgeClass}">${escapeHtml(f.strategy)}</span>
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
    state.snapshot ? state.snapshot.quotes : null
  );
  state.lastAnalysis = analysis;

  if (!analysis) {
    resultsEl.classList.add("hidden");
    renderSources();
    return;
  }

  resultsEl.classList.remove("hidden");

  // 1. Summary KPI cards
  $("summaryTotalText").textContent = `組合總市值 NT$${fmtCurrency(analysis.totalAmount)} · 共 ${analysis.holdings.length} 家公司`;

  const top1Text = analysis.top1 ? fmtPct(analysis.top1.weight) : "—";
  const top1Sub = analysis.top1
    ? `${analysis.top1.name} (${analysis.top1.ticker}) · NT$${fmtCurrency(analysis.top1.value)}`
    : "—";

  const sharedSub =
    analysis.positions.length >= 2
      ? `至少兩檔同時持有（共 ${analysis.holdings.length} 家）`
      : "加入兩檔以上 ETF 即可檢視重疊";

  $("summaryStats").innerHTML = `
    <div class="stat-card">
      <div class="stat-label">最大單一公司曝險</div>
      <div class="stat-value num">${escapeHtml(top1Text)}</div>
      <div class="stat-note">${escapeHtml(top1Sub)}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">前五大公司合計曝險</div>
      <div class="stat-value num">${escapeHtml(fmtPct(analysis.top5Weight))}</div>
      <div class="stat-note">股票部位合計 ${escapeHtml(fmtPct(analysis.totalEquityWeight))}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">共同持有公司數</div>
      <div class="stat-value num">${analysis.positions.length >= 2 ? `${analysis.sharedCount} 家` : "—"}</div>
      <div class="stat-note">${escapeHtml(sharedSub)}</div>
    </div>
  `;

  // Contextual notices
  const notices = [];
  if (analysis.hasDifferentDates) {
    notices.push(
      `各檔 ETF 持股基準日不同（${analysis.holdingDates[0]} ～ ${analysis.holdingDates[analysis.holdingDates.length - 1]}），因各投信公告時間略有差異，試算以最新可得快照為準。`
    );
  }
  if (analysis.totalDerivativesWeight >= 1.0) {
    notices.push(
      `所選組合含約 ${analysis.totalDerivativesWeight.toFixed(2)}% 期貨／衍生性商品部位（未拆入單一公司曝險）。`
    );
  }
  if (analysis.hasIncomplete) {
    notices.push("部分自訂 ETF 為不完整持股，個股曝險與排名僅供估算。");
  }
  $("summaryNotices").innerHTML = notices
    .map((msg) => `<div class="notice">${escapeHtml(msg)}</div>`)
    .join("");

  // 2. Top 10 horizontal exposure bar chart
  const top10 = analysis.holdings.slice(0, 10);
  const maxW = top10.length > 0 ? Math.max(top10[0].weight, 1) : 1;
  $("topBarsChart").innerHTML =
    `<div class="bar-chart-title">前 ${top10.length} 大公司實際曝險佔比</div>` +
    top10
      .map((h) => {
        const pctWidth = Math.max(2, (h.weight / maxW) * 100);
        return `<div class="bar-row">
          <div class="bar-label" title="${escapeHtml(h.name)} (${escapeHtml(h.ticker)})">${escapeHtml(h.name)} <span class="muted">${escapeHtml(h.ticker)}</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${pctWidth.toFixed(1)}%"></div></div>
          <div class="bar-val num">${fmtPct(h.weight)}</div>
        </div>`;
      })
      .join("");

  // 3. Holdings table header metadata & body
  const quoteDate = (state.snapshot && state.snapshot.quotes && state.snapshot.quotes.date) || "";
  const impactHtml =
    analysis.totalReturnImpact !== null
      ? `單日股票價格貢獻估算 <span class="${signClass(analysis.totalReturnImpact)}">${fmtSignedPct(
          analysis.totalReturnImpact,
          2,
          " 個百分點"
        )}</span> · 涵蓋組合市值 ${fmtPct(analysis.quotedWeightSum)}`
      : "暫無收盤行情資料";
  $("holdingsMeta").innerHTML = `${impactHtml}${quoteDate ? ` · 收盤行情 ${escapeHtml(quoteDate)}` : ""}`;

  renderHoldingsTable(analysis);
  renderOverlapTable(analysis);
  renderSources();
}

function renderHoldingsTable(analysis) {
  const filterQ = normalizeText(state.holdingFilter);
  let rows = analysis.holdings.filter((h) => {
    if (!filterQ) return true;
    return normalizeText(`${h.ticker} ${h.name}`).includes(filterQ);
  });

  // Sort
  const dir = state.sortDir === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    const va = a[state.sortKey];
    const vb = b[state.sortKey];
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    return (va - vb) * dir;
  });

  // Update sort buttons state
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
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">找不到符合「${escapeHtml(state.holdingFilter)}」的成分股。</td></tr>`;
    $("holdingsMoreWrap").innerHTML = "";
    return;
  }

  tbody.innerHTML = visible
    .map((h) => {
      const isExpanded = state.expandedStocks.has(h.ticker);
      const contribLines = h.breakdown
        .filter((b) => b.fundWeight > 0)
        .map((b) => `<span>${escapeHtml(b.code)} ${b.portfolioWeight.toFixed(2)}%</span>`)
        .join("");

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
              <div>${b.complete ? "當日無此股票" : "未列於已匯入明細"}</div>
            </div>`;
          })
          .join("");
        detailRow = `<tr class="detail-row"><td colspan="6"><div class="detail-grid">${cards}</div></td></tr>`;
      }

      return `<tr>
        <td>
          <button type="button" class="row-btn" data-toggle-stock="${escapeHtml(h.ticker)}" aria-expanded="${isExpanded}">
            ${escapeHtml(h.name)}
          </button>
          <span class="ticker-sub num">${escapeHtml(h.ticker)}${h.price ? ` · 收盤 ${h.price}` : ""}</span>
        </td>
        <td class="num"><strong>${fmtPct(h.weight)}</strong></td>
        <td class="num">${fmtCurrency(h.value)}</td>
        <td class="num ${signClass(h.returnPct)}">${fmtSignedPct(h.returnPct)}</td>
        <td class="num ${signClass(h.impact)}">${fmtSignedPct(h.impact, 2, " pp")}</td>
        <td><div class="etf-contrib-list num">${contribLines}</div></td>
      </tr>${detailRow}`;
    })
    .join("");

  if (!filterQ && rows.length > INITIAL_HOLDINGS_LIMIT) {
    $("holdingsMoreWrap").innerHTML = `<button type="button" class="btn btn-soft btn-sm" id="toggleMoreHoldingsBtn">${
      state.showAllHoldings ? "收合至前 30 大公司" : `展開全部 ${rows.length} 家公司`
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
      : ["0050", "0056", "00878"].filter((c) => state.funds[c]);

  $("sourcesSub").textContent =
    selectedCodes.length > 0
      ? `顯示目前已選 ${selectedCodes.length} 檔 ETF 的持股基準日、規模與來源連結。`
      : "尚未選擇 ETF，以下先以熱門示範標的（0050、0056、00878）為例。";

  $("sourcesGrid").innerHTML = listCodes
    .map((code) => {
      const f = state.funds[code];
      const derivText = f.derivativesSum > 0 ? `${f.derivativesSum.toFixed(2)}%` : "0%";
      const links = [
        f.url ? `<a href="${escapeHtml(f.url)}" target="_blank" rel="noopener">全部持股明細 ↗</a>` : "",
        f.issuerUrl ? `<a href="${escapeHtml(f.issuerUrl)}" target="_blank" rel="noopener">投信官網專區 ↗</a>` : "",
      ]
        .filter(Boolean)
        .join(" · ");

      return `<div class="source-card">
        <h3>
          <span>${escapeHtml(f.code)} ${escapeHtml(f.name)}</span>
          <span class="badge ${f.strategy === "主動式" ? "badge-active" : ""}">${escapeHtml(f.strategy)}</span>
        </h3>
        <div class="source-meta num">
          <span>規模：${escapeHtml(fmtAum(f.aumYi))}</span>
          <span>基準日：${escapeHtml(f.date || "—")}</span>
          <span>成分股：${(f.stocks || []).length} 檔（${fmtPct(f.stockWeightSum)}）</span>
          <span>期貨：${derivText}</span>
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
    resultsEl.innerHTML = `<section class="panel"><div class="empty-state">輸入股票代號（如 <code>2330</code>）或點選上方熱門公司，即可反查前 30 大台股 ETF 誰買最多。</div></section>`;
    return;
  }

  const matches = reverseLookupStock(q, state.funds);
  if (matches.length === 0) {
    resultsEl.innerHTML = `<section class="panel"><div class="empty-state">在前 30 大台股 ETF 成分股中找不到符合「${escapeHtml(q)}」的公司。</div></section>`;
    return;
  }

  const selectedCodes = new Set(state.positions.map((p) => p.code));
  resultsEl.innerHTML = matches
    .slice(0, 10)
    .map((m) => {
      const ret = state.snapshot?.quotes?.returns?.[m.ticker];
      const price = state.snapshot?.quotes?.prices?.[m.ticker];
      const rows = m.holders
        .map((h) => {
          const isAdded = selectedCodes.has(h.code);
          return `<tr>
            <td><strong>${escapeHtml(h.code)}</strong> ${escapeHtml(h.fundName)}</td>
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

      return `<section class="panel">
        <div class="lookup-head">
          <h3>${escapeHtml(m.name)} <span class="muted num">${escapeHtml(m.ticker)}</span></h3>
          <span class="muted num" style="font-size:0.88rem;">
            共 ${m.holders.length} 檔 ETF 持有${price ? ` · 收盤 ${price}` : ""}${
              Number.isFinite(ret) ? ` (<span class="${signClass(ret)}">${fmtSignedPct(ret)}</span>)` : ""
            }
          </span>
        </div>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>ETF</th>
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

/* ==================== VIEW 3: UNIVERSE TABLE ==================== */

function renderUniverseView() {
  const selectedCodes = new Set(state.positions.map((p) => p.code));
  const list = getSortedFundsList();

  $("universeBody").innerHTML = list
    .map((f) => {
      const isAdded = selectedCodes.has(f.code);
      const badgeClass = f.isCustom
        ? "badge badge-custom"
        : f.strategy === "主動式"
        ? "badge badge-active"
        : "badge";
      return `<tr>
        <td class="num muted">${f.aumRank && f.aumRank <= 30 ? f.aumRank : "自訂"}</td>
        <td>
          <strong>${escapeHtml(f.code)}</strong> ${escapeHtml(f.name)}
          ${f.url ? `<a href="${escapeHtml(f.url)}" target="_blank" rel="noopener" style="font-size:0.78rem; margin-left:0.3rem;">明細↗</a>` : ""}
        </td>
        <td><span class="${badgeClass}">${escapeHtml(f.strategy)}</span></td>
        <td class="num">${escapeHtml(fmtAum(f.aumYi))}</td>
        <td class="num">${(f.stocks || []).length} 檔</td>
        <td class="num">${fmtPct(f.stockWeightSum)}</td>
        <td class="num muted">${escapeHtml(f.date || "—")}</td>
        <td class="num">
          <button type="button" class="btn btn-soft btn-sm" data-add-and-jump="${escapeHtml(f.code)}" ${isAdded ? "disabled" : ""}>
            ${isAdded ? "已加入" : "+ 加入"}
          </button>
        </td>
      </tr>`;
    })
    .join("");
}

function renderAll() {
  renderHeaderAndCoverage();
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
    "股票代號",
    "公司名稱",
    "組合權重(%)",
    "等值金額(NT$)",
    "個股漲跌(%)",
    "報酬貢獻(百分點)",
    ...analysis.positions.map((p) => `${p.code}貢獻(%)`),
  ];

  const lines = [headers.join(",")];
  for (const h of analysis.holdings) {
    const row = [
      h.ticker,
      `"${String(h.name).replace(/"/g, '""')}"`,
      h.weight.toFixed(4),
      Math.round(h.value),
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
  a.download = `etf-holdings-xray-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("已匯出持股透視 CSV");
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

  $("clearAllBtn").addEventListener("click", () => {
    state.positions = [];
    state.expandedStocks.clear();
    state.expandedPairs.clear();
    savePositions();
    renderAll();
  });

  $("shareUrlBtn").addEventListener("click", copyShareUrl);
  $("exportCsvBtn").addEventListener("click", exportAnalysisCsv);

  // Search & strategy filter
  $("etfSearch").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderChoices();
  });

  document.querySelectorAll(".pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.strategyFilter = btn.dataset.strategy;
      document.querySelectorAll(".pill-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderChoices();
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
    const ticker = btn.dataset.toggleStock;
    if (state.expandedStocks.has(ticker)) state.expandedStocks.delete(ticker);
    else state.expandedStocks.add(ticker);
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

  // Global add-and-jump buttons (from Lookup & Universe views)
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
      await fetchSnapshot(true);
      renderAll();
      showToast("已重新讀取最新 snapshot.json");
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
    await fetchSnapshot(false);
    loadInitialPositions();
    renderAll();
  } catch (err) {
    $("coverageText").textContent = `載入資料快照失敗：${err.message}（若以 file:// 直接開啟，請改用本機伺服器預覽）`;
    $("headerDateBadge").textContent = "載入失敗";
  }
}

init();
