// Publication at two decimal places does not establish absence.
function disclosedQty(qty) {
  return qty != null && String(qty).trim() && Number.isFinite(Number(qty)) ? Number(qty) : null;
}

export function isHeld(weight, qty) {
  if (qty != null && String(qty).trim() && Number.isFinite(Number(qty))) return Number(qty) !== 0;
  return Number.isFinite(Number(weight)) && Math.abs(Number(weight)) > 0;
}

function validDate(value) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
  const stamp=Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10)===value;
}

export function assessFund(f, day) {
  const exact = validDate(day) && f.aumDate === day && f.aumSource && f.aumYi > 0;
  const aligned = validDate(day) && f.unitsDate === day && f.navDate === day && f.units > 0 && f.nav > 0 && f.navKind !== "previous";
  const aum = exact ? f.aumYi : aligned ? Math.round(f.units * f.nav / 1e6) / 100 : null;
  const trusted = exact || aligned;
  return {...f, complete: f.holdingsCoverage === 'verified' && validDate(f.date),
    referenceAumYi: f.referenceAumYi ?? f.aumYi,
    aumYi: aum, aumDate: trusted ? day : null,
    aumBasis: exact ? f.aumSource + " " + day : aligned ? "同日單位數 × 淨值估算" :
      (f.unitsDate && f.navDate && f.unitsDate !== f.navDate ? "單位與淨值不同日" : "單位日期或淨值日期待核"),
    aumDayDeltaYi: aligned && f.previousAumVerified === true ? f.aumDayDeltaYi : null,
    netFlowYi: aligned && f.unitChangeDate === day && Number.isFinite(f.unitChange)
      ? Number((f.unitChange * f.nav / 1e8).toFixed(8)) : null};
}

export function normalizeSnapshot(snapshot, research) {
  const day = snapshot.rankingDate;
  const observations = new Map();
  for (const row of research?.facts || []) {
    if (row.date !== day || row.calc) continue;
    observations.set(row.code,observations.has(row.code) ? null : row);
  }
  const funds = Object.fromEntries(Object.entries(snapshot.funds).map(([k,f]) => {
    const r = observations.get(k);
    if (!r || k!==f.code || !/^https:\/\//.test(r.source) ||
        !Number.isSafeInteger(r.units) || r.units<=0 || !Number.isFinite(r.aum) || r.aum<=0 ||
        !Number.isFinite(r.nav) || r.nav<=0 || Math.abs(r.aum/r.units-r.nav)>.005001)
      return [k,assessFund(f,day)];
    const change=Number.isSafeInteger(r.change) && r.units-r.change>0 ? r.change : null;
    return [k,assessFund({...f,referenceAumYi:f.aumYi,aumYi:r.aum/1e8,
      aumSource:"投信公告",aumDate:day,aumSourceUrl:r.source,units:r.units,unitsDate:day,
      nav:r.nav,navDate:day,navKind:"official",unitChange:change,unitChangeDate:change==null ? null : day,
      previousAumVerified:false,aumPrevYi:null,navPrev:null},day)];
  }));
  const rows = Object.values(funds);
  const quotes=snapshot.quotes ?? {};
  for (const f of rows) {
    if(!f.date || f.priceDate===f.date && f.prices) continue;
    const prices={};
    for(const [ticker] of f.stocks || []) {
      const market=quotes.markets?.[ticker];
      const equityDate=market==="TWSE" ? quotes.twseDate : market==="TPEx" ? quotes.tpexDate :
        quotes.twseDate===quotes.tpexDate ? quotes.twseDate || quotes.date : null;
      if(equityDate===f.date && quotes.prices?.[ticker]>0) prices[ticker]=quotes.prices[ticker];
    }
    f.prices=prices;
    f.priceDate=f.date;
  }
  const verified = rows.filter(f=>f.aumYi > 0);
  const ranking = verified.length === rows.length;
  for (const f of rows) f.aumRank=null;
  if (ranking) verified.sort((a,b)=>b.aumYi-a.aumYi).forEach((f,i)=>{f.aumRank=i+1});
  // Keep the original observations separate from dates and values supplied by issuer disclosures.
  const sessions = research?.dates || [];
  const covered = sessions.includes(day) && day >= research?.from && day <= research?.through;
  const history = {};
  for(const f of research?.facts || []){
    if(f.calc || !funds[f.code] || !validDate(f.date) || f.date>day || !(f.aum>0 && f.units>0 && f.nav>0))continue;
    if(!history[f.code])history[f.code]={latest:"",count:0};
    const item=history[f.code];
    if(item.latest<f.date)item.latest=f.date;
    item.count++;
  }
  const issuerContext = {sessions, history, feeds:research?.issuerFeeds||{},
    records:research?.facts||[], calendar:research?.issuerCalendar?.dates||[],
    scopes:research?.eventScope||{}, through:research?.through, from:research?.from,
    splitScope: covered ? research.eventScope?.[day] ?? null : []};
  return {...snapshot, rawFunds:snapshot.funds, issuerContext, funds,
    stats: {...snapshot.stats, verifiedAum:verified.length, completeCount:rows.filter(f=>f.complete).length}};
}

/**
 * Institutional-grade portfolio analytics & competitor intelligence engine
 * for Taiwan ETF Holdings Lens.
 */

export function normalizeText(str) {
  return String(str || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/臺/g, "台")
    .replace(/\s+/g, "");
}

export function normalizeDerivativeName(name) {
  return String(name || "")
    .trim()
    .replace(/^臺股期貨/, "台指期貨")
    .replace(/\s+/g, " ");
}

function getFundFutures(fund) {
  if (Array.isArray(fund.futures)) return fund.futures;
  if (Array.isArray(fund.derivatives)) return fund.derivatives;
  return [];
}

function getFundOptions(fund) {
  return Array.isArray(fund.options) ? fund.options : [];
}

/**
 * Analyze selected ETF positions against portfolio funds map & quotes snapshot.
 * Properly separates equities, futures (long/short), options (long/short), disclosed cash,
 * per-market quote dates, and top excluded return holdings (e.g. ex-dividend stocks).
 */
export function analyzePortfolio(positions, funds, quotes, options = {}) {
  const includeDerivatives = options.includeDerivatives !== false;
  const valid = positions.filter(
    (p) => p && funds[p.id] && Number.isFinite(p.amount) && p.amount > 0
  );
  if (valid.length === 0) return null;

  const totalAmount = valid.reduce((sum, p) => sum + p.amount, 0);
  const posMeta = valid.map((p) => {
    const fund = funds[p.id];
    const ratio = p.amount / totalAmount;

    const stockMap = new Map();
    for (const row of fund.stocks || []) {
      const [ticker, name, weight, qty = null] = row;
      if (!isHeld(weight, qty)) continue;
      stockMap.set(ticker, {
        ticker,
        name,
        weight: Number(weight) || 0,
        qty: disclosedQty(qty),
      });
    }

    const derivMap = new Map();
    for (const row of getFundFutures(fund)) {
      const [ticker, name, weight, qty = null] = row;
      const w = Number(weight) || 0;
      if (!isHeld(w, qty)) continue;
      const key = `F:${ticker}`;
      const existing = derivMap.get(key);
      if (existing) {
        existing.weight += w;
      } else {
        derivMap.set(key, {
          key,
          ticker,
          name: normalizeDerivativeName(name),
          assetType: "future",
          weight: w,
          qty: disclosedQty(qty),
        });
      }
    }

    for (const row of getFundOptions(fund)) {
      const [ticker, name, weight, qty = null] = row;
      const w = Number(weight) || 0;
      if (!isHeld(w, qty)) continue;
      const key = `O:${ticker}`;
      const existing = derivMap.get(key);
      if (existing) {
        existing.weight += w;
      } else {
        derivMap.set(key, {
          key,
          ticker,
          name: String(name || "").trim(),
          assetType: "option",
          weight: w,
          qty: disclosedQty(qty),
        });
      }
    }

    return {
      id: p.id,
      code: fund.code || p.id,
      amount: p.amount,
      ratio,
      fund,
      stockMap,
      derivMap,
    };
  });

  const returnsMap = (quotes && quotes.returns) || {};
  const pricesMap = (quotes && quotes.prices) || {};
  const marketsMap = (quotes && quotes.markets) || {};
  const excludedReasonsMap = (quotes && quotes.excludedReasons) || {};
  const twseDate = (quotes && quotes.twseDate) || "";
  const tpexDate = (quotes && quotes.tpexDate) || "";

  // 1. Aggregate equities
  const stockAgg = new Map();
  for (const pm of posMeta) {
    for (const [ticker, info] of pm.stockMap.entries()) {
      if (!stockAgg.has(ticker)) {
        stockAgg.set(ticker, {
          key: `S:${ticker}`,
          ticker,
          name: info.name,
          assetType: "stock",
          isDerivative: false,
          weight: 0,
          value: 0,
          etfCount: 0,
          holdingDates: new Set(),
        });
      }
      const entry = stockAgg.get(ticker);
      entry.holdingDates.add(pm.fund.date || "");
      entry.weight += pm.ratio * info.weight;
      entry.value += pm.amount * (info.weight / 100);
      if (isHeld(info.weight, info.qty)) entry.etfCount += 1;
    }
  }

  let quotedWeightSum = 0;
  let totalReturnImpact = 0;
  let hasAnyQuote = false;
  const usedMarkets = new Set();

  const stockHoldings = [];
  const excludedHoldings = [];

  for (const entry of stockAgg.values()) {
    // Preserve individual quotes for inspection, even when a contribution cannot be calculated.
    const ret = Number.isFinite(returnsMap[entry.ticker]) ? returnsMap[entry.ticker] : null;
    const price = Number.isFinite(pricesMap[entry.ticker]) && pricesMap[entry.ticker] > 0 ? pricesMap[entry.ticker] : null;
    const market = marketsMap[entry.ticker] || "";
    const referenceMarket = options.marketReference?.markets?.[entry.ticker];
    // During a TPEx outage the last close is shown under its own date and never enters a calculation.
    const [carriedPrice, carriedDate] = (!price && quotes?.carried?.[entry.ticker]) || [null, ""];
    const displayMarket = market || (carriedDate ? "TPEx" : referenceMarket) || "";
    const marketLabel = displayMarket === "TWSE" ? "上市" : displayMarket === "TPEx" ? "上櫃" : "市場待核";
    const marketReferenceDate = !market && !carriedDate && referenceMarket ? options.marketReference.date : "";
    const quoteDate =
      market === "TWSE"
        ? twseDate
        : market === "TPEx"
        ? tpexDate
        : "";
    const holdingDates = [...entry.holdingDates];
    const quoteGap = excludedReasonsMap[entry.ticker] ||
      (carriedDate ? `缺當日行情，沿用 ${carriedDate} 收盤價 ${carriedPrice}`
        : !validDate(quoteDate) ? "缺當日行情或市場日期"
        : quotes?.date && quotes.date !== quoteDate ? "行情非本快照日"
        : !price ? "缺收盤價" : ret === null ? "無比價／除權息" : "");
    const excludeReason = quoteGap || (holdingDates.some(d=>d!==quoteDate) ? "持股日與行情日不符" : "");
    const impact = !excludeReason ? (entry.weight * ret) / 100 : null;

    if (impact !== null) {
      hasAnyQuote = true;
      quotedWeightSum += entry.weight;
      totalReturnImpact += impact;
      if (market) usedMarkets.add(market);
    } else {
      excludedHoldings.push({
        ticker: entry.ticker,
        name: entry.name,
        weight: entry.weight,
        reason: excludeReason,
        marketLabel, marketReferenceDate, carriedDate, holdingDates, quoteGap:Boolean(quoteGap),
      });
    }

    const breakdown = posMeta.map((pm) => {
      const s = pm.stockMap.get(entry.ticker);
      const fundWeight = s ? s.weight : 0;
      return {
        id: pm.id,
        code: pm.code,
        name: pm.fund.name,
        complete: Boolean(pm.fund.complete),
        holdingDate: pm.fund.date,
        fundWeight,
        qty: s ? s.qty : null,
        portfolioWeight: pm.ratio * fundWeight,
        value: pm.amount * (fundWeight / 100),
      };
    });

    stockHoldings.push({
      key: entry.key,
      ticker: entry.ticker,
      name: entry.name,
      assetType: "stock",
      isDerivative: false,
      weight: entry.weight,
      value: entry.value,
      etfCount: entry.etfCount,
      returnPct: ret,
      excludeReason,
      price,
      carriedPrice, carriedDate,
      market,
      marketLabel, marketReferenceDate, holdingDates,
      quoteDate,
      impact,
      breakdown,
    });
  }
  stockHoldings.sort((a, b) => b.weight - a.weight);
  excludedHoldings.sort((a, b) => b.weight - a.weight);

  // 2. Aggregate futures & options (preserving sign for long/short!)
  const derivAgg = new Map();
  for (const pm of posMeta) {
    for (const [key, info] of pm.derivMap.entries()) {
      if (!derivAgg.has(key)) {
        derivAgg.set(key, {
          key,
          ticker: info.ticker,
          name: info.name,
          assetType: info.assetType,
          isDerivative: true,
          weight: 0,
          value: 0,
          etfCount: 0,
        });
      }
      const entry = derivAgg.get(key);
      entry.weight += pm.ratio * info.weight;
      entry.value += pm.amount * (info.weight / 100);
      if (isHeld(info.weight, info.qty)) entry.etfCount += 1;
    }
  }

  const derivativeHoldings = [];
  for (const entry of derivAgg.values()) {
    const breakdown = posMeta.map((pm) => {
      const d = pm.derivMap.get(entry.key);
      const fundWeight = d ? d.weight : 0;
      return {
        id: pm.id,
        code: pm.code,
        name: pm.fund.name,
        complete: Boolean(pm.fund.complete),
        fundWeight,
        qty: d ? d.qty : null,
        portfolioWeight: pm.ratio * fundWeight,
        value: pm.amount * (fundWeight / 100),
      };
    });
    derivativeHoldings.push({
      key: entry.key,
      ticker: entry.ticker,
      name: entry.name,
      assetType: entry.assetType,
      isDerivative: true,
      weight: entry.weight,
      value: entry.value,
      etfCount: entry.etfCount,
      returnPct: null,
      excludeReason: entry.assetType === "option" ? "選擇權部位" : "期貨合約",
      price: null,
      market: "TAIFEX",
      quoteDate: "",
      impact: null,
      breakdown,
    });
  }
  derivativeHoldings.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));

  const futuresHoldings = derivativeHoldings.filter((d) => d.assetType === "future");
  const optionsHoldings = derivativeHoldings.filter((d) => d.assetType === "option");

  const holdings = includeDerivatives
    ? [...stockHoldings, ...derivativeHoldings].sort(
        (a, b) => Math.abs(b.weight) - Math.abs(a.weight)
      )
    : [...stockHoldings];

  const top1 = holdings[0] || null;
  const top5Weight = stockHoldings.slice(0, 5).reduce((s, h) => s + h.weight, 0);
  const sharedCount = stockHoldings.filter((h) => h.etfCount >= 2).length;

  const totalEquityWeight = stockHoldings.reduce((s, h) => s + h.weight, 0);
  const totalFuturesLong = futuresHoldings
    .filter((d) => d.weight > 0)
    .reduce((s, d) => s + d.weight, 0);
  const totalFuturesShort = futuresHoldings
    .filter((d) => d.weight < 0)
    .reduce((s, d) => s + d.weight, 0);
  const totalFuturesNet = totalFuturesLong + totalFuturesShort;
  const totalOptionsNet = optionsHoldings.reduce((s, d) => s + d.weight, 0);
  const totalRecordedNet = totalEquityWeight + totalFuturesNet + totalOptionsNet;
  const totalFuturesValue = futuresHoldings.reduce((s, d) => s + d.value, 0);
  const totalOptionsValue = optionsHoldings.reduce((s, d) => s + d.value, 0);

  // Estimate TAIEX index-futures 1-day return contribution separately (when taiexReturn is available)
  const taiexReturn =
    quotes && quotes.taiexReturn !== null && quotes.taiexReturn !== undefined && Number.isFinite(Number(quotes.taiexReturn))
      ? Number(quotes.taiexReturn)
      : null;
  const taiexFuturesWeight = futuresHoldings
    .filter((d) => /FITX|臺股期貨|台指期貨/i.test(`${d.ticker} ${d.name}`))
    .reduce((s, d) => s + d.weight, 0);
  const futuresEstImpact =
    taiexReturn !== null && Math.abs(taiexFuturesWeight) >= 0.01
      ? (taiexFuturesWeight * taiexReturn) / 100
      : null;

  // Disclosed cash (only sum when every selected ETF has official disclosed cashPct)
  const allDiscloseCash = posMeta.every(
    (pm) => pm.fund.cashPct !== null && pm.fund.cashPct !== undefined && Number.isFinite(Number(pm.fund.cashPct))
  );
  const totalDisclosedCashWeight = allDiscloseCash
    ? posMeta.reduce((s, pm) => s + pm.ratio * Number(pm.fund.cashPct), 0)
    : null;

  // Pairwise stock overlaps
  const pairs = [];
  for (let i = 0; i < posMeta.length; i++) {
    for (let j = i + 1; j < posMeta.length; j++) {
      const a = posMeta[i];
      const b = posMeta[j];
      const common = [];
      let overlapWeight = 0;

      for (const [ticker, infoA] of a.stockMap.entries()) {
        const infoB = b.stockMap.get(ticker);
        if (!infoB) continue;
        const minW = Math.min(infoA.weight, infoB.weight);
        if (minW < 0) continue;
        overlapWeight += minW;
        common.push({
          ticker,
          name: infoA.name,
          weightA: infoA.weight,
          weightB: infoB.weight,
          minWeight: minW,
        });
      }
      common.sort((x, y) => y.minWeight - x.minWeight);

      const sameDate = Boolean(a.fund.date && a.fund.date === b.fund.date);
      const bothComplete = Boolean(a.fund.complete && b.fund.complete);

      pairs.push({
        id: `${a.id}__${b.id}`,
        codeA: a.code,
        nameA: a.fund.name,
        dateA: a.fund.date || "",
        codeB: b.code,
        nameB: b.fund.name,
        dateB: b.fund.date || "",
        sameDate,
        bothComplete,
        sharedCount: common.length,
        overlapWeight,
        common,
      });
    }
  }
  pairs.sort((x, y) => y.overlapWeight - x.overlapWeight);

  const holdingDates = [...new Set(posMeta.map((p) => p.fund.date).filter(Boolean))].sort();
  const hasIncomplete = posMeta.some((p) => !p.fund.complete);
  const hasDifferentDates = holdingDates.length > 1;
  const quoteDatesDiffer = Boolean(twseDate && tpexDate && twseDate !== tpexDate);

  return {
    positions: posMeta,
    totalAmount,
    includeDerivatives,
    holdings,
    stockHoldings,
    derivativeHoldings,
    futuresHoldings,
    optionsHoldings,
    excludedHoldings,
    top1,
    top5Weight,
    sharedCount,
    totalEquityWeight,
    totalFuturesLong,
    totalFuturesShort,
    totalFuturesNet,
    totalOptionsNet,
    totalRecordedNet,
    totalFuturesValue,
    totalOptionsValue,
    taiexReturn,
    taiexFuturesWeight,
    futuresEstImpact,
    totalDisclosedCashWeight,
    quotedWeightSum,
    excludedWeightSum: excludedHoldings.reduce((sum,h)=>sum+h.weight,0),
    quoteGapCount: excludedHoldings.filter(h=>h.quoteGap).length,
    quoteGapWeight: excludedHoldings.reduce((sum,h)=>sum+(h.quoteGap?h.weight:0),0),
    totalReturnImpact: hasAnyQuote && !hasIncomplete && !hasDifferentDates && !excludedHoldings.length
      ? totalReturnImpact : null,
    pairs,
    holdingDates,
    hasIncomplete,
    hasDifferentDates,
    twseDate,
    tpexDate,
    quoteDatesDiffer,
    usedBothMarkets: usedMarkets.has("TWSE") && usedMarkets.has("TPEx"),
  };
}

/**
 * Aggregate strictly sample ETF universe by Issuer (投信公司).
 * Never affected by user custom CSV imports!
 */
export function aggregateByIssuer(officialFunds, prevOfficialFunds = null) {
  const list = Object.values(officialFunds || {});
  const totalTopAum = list.reduce((s, f) => s + (Number(f.aumYi) || 0), 0);

  const missingAum = list.filter(f => !(f.aumYi > 0)).length;
  const prevFundsCount = prevOfficialFunds ? Object.keys(prevOfficialFunds).length : 0;
  const addedFunds = prevOfficialFunds ? list.map(f=>f.code).filter(k=>!prevOfficialFunds[k]) : [];
  const droppedFunds = prevOfficialFunds ? Object.keys(prevOfficialFunds).filter(k=>!officialFunds[k]) : [];
  const universeSizeChanged = !!(addedFunds.length || droppedFunds.length);

  const map = new Map();
  for (const f of list) {
    const iss = f.issuer || "其他投信";
    if (!map.has(iss)) {
      map.set(iss, {
        issuer: iss,
        fundCount: 0,
        activeCount: 0,
        passiveCount: 0,
        totalAumYi: 0,
        sameSourceDayDeltaYi: 0,
        hasSameSourceDelta: false,
        totalNetFlowYi: 0,
        hasNetFlow: false,
        funds: [],
      });
    }
    const g = map.get(iss);
    g.fundCount += 1;
    if (f.strategy === "主動式") g.activeCount += 1;
    else g.passiveCount += 1;
    g.totalAumYi += Number(f.aumYi) || 0;
    if (f.aumDayDeltaYi !== null && f.aumDayDeltaYi !== undefined && Number.isFinite(Number(f.aumDayDeltaYi))) {
      g.sameSourceDayDeltaYi += Number(f.aumDayDeltaYi);
      g.hasSameSourceDelta = true;
    }
    if (f.netFlowYi !== null && f.netFlowYi !== undefined && Number.isFinite(Number(f.netFlowYi))) {
      g.totalNetFlowYi += Number(f.netFlowYi);
      g.hasNetFlow = true;
    }
    g.funds.push(f);
  }

  const rows = Array.from(map.values()).map((g) => {
    g.funds.sort((a, b) => (b.aumYi || 0) - (a.aumYi || 0));
    const aumDeltaYi = g.funds.every(f=>Number.isFinite(f.aumDayDeltaYi))
      ? Number(g.sameSourceDayDeltaYi.toFixed(2)) : null;
    const comparable = g.funds.every(f=>f.aumYi>0);

    return {
      issuer: g.issuer,
      fundCount: g.fundCount,
      activeCount: g.activeCount,
      passiveCount: g.passiveCount,
      totalAumYi: comparable ? Number(g.totalAumYi.toFixed(2)) : null,
      aumDeltaYi,
      netFlowYi: g.funds.every(f=>Number.isFinite(f.netFlowYi)) ? Number(g.totalNetFlowYi.toFixed(2)) : null,
      marketSharePct: !missingAum && totalTopAum > 0 ? (g.totalAumYi / totalTopAum) * 100 : null,
      topFunds: g.funds.map((x) => x.code),
    };
  });

  rows.sort((a, b) => b.totalAumYi - a.totalAumYi);
  return {
    totalTopAum: missingAum ? null : Number(totalTopAum.toFixed(2)),
    missingAum, addedFunds, droppedFunds,
    totalFundsCount: list.length,
    prevFundsCount,
    universeSizeChanged,
    issuers: rows,
  };
}

/**
 * Compare a single OFFICIAL ETF between two snapshots using its TRUE holding as-of dates.
 * Only labels actual share/contract additions/reductions as 增持/減持 when share counts exist;
 * otherwise honestly labels 權重上升/權重下降.
 */
export function compareFundSnapshots(code, currFunds, prevFunds) {
  const curr = currFunds && currFunds[code];
  const prev = prevFunds && prevFunds[code];
  if (!curr || !prev) return null;

  const buildMap = (fund) => {
    const m = new Map();
    for (const row of fund.stocks || []) {
      const [ticker, name, weight, qty = null] = row;
      m.set(`S:${ticker}`, {
        ticker,
        name,
        assetType: "stock",
        isDerivative: false,
        weight: Number(weight) || 0,
        qty: disclosedQty(qty),
      });
    }
    for (const row of getFundFutures(fund)) {
      const [ticker, name, weight, qty = null] = row;
      const key = `F:${ticker}`;
      const existing = m.get(key);
      if (existing) {
        existing.weight += Number(weight) || 0;
        existing.qty = existing.qty != null && disclosedQty(qty) != null ? existing.qty + Number(qty) : null;
      } else {
        m.set(key, {
          ticker,
          name: normalizeDerivativeName(name),
          assetType: "future",
          isDerivative: true,
          weight: Number(weight) || 0,
          qty: disclosedQty(qty),
        });
      }
    }
    for (const row of getFundOptions(fund)) {
      const [ticker, name, weight, qty = null] = row;
      const key = `O:${ticker}`;
      const existing = m.get(key);
      if (existing) {
        existing.weight += Number(weight) || 0;
        existing.qty = existing.qty != null && disclosedQty(qty) != null ? existing.qty + Number(qty) : null;
      } else {
        m.set(key, {
          ticker,
          name: String(name || "").trim(),
          assetType: "option",
          isDerivative: true,
          weight: Number(weight) || 0,
          qty: disclosedQty(qty),
        });
      }
    }
    return m;
  };

  const currMap = buildMap(curr);
  const prevMap = buildMap(prev);
  const allKeys = new Set([...currMap.keys(), ...prevMap.keys()]);

  const changes = [];
  let addedCount = 0;
  let removedCount = 0;
  let weightUpCount = 0;
  let weightDownCount = 0;
  let hasShareComparison = false;

  for (const key of allKeys) {
    const c = currMap.get(key);
    const p = prevMap.get(key);
    const currW = c ? c.weight : null;
    const prevW = p ? p.weight : null;
    const currQty = c && Number.isFinite(c.qty) ? c.qty : null;
    const prevQty = p && Number.isFinite(p.qty) ? p.qty : null;
    const dated = validDate(prev.date) && validDate(curr.date) && prev.date < curr.date;
    const delta = c && p && dated ? Number((currW - prevW).toFixed(4)) : null;
    const qtyDelta = dated && currQty !== null && prevQty !== null ? currQty-prevQty : null;
    if (qtyDelta !== null) hasShareComparison = true;
    let status = "flat";
    if (!c || !p || !dated || qtyDelta === null) {
      status = "unknown";
    } else if (prevQty === 0 && currQty !== 0) {
      status = "new";
      addedCount += 1;
    } else if (currQty === 0 && prevQty !== 0) {
      status = "removed";
      removedCount += 1;
    } else if (delta >= 0.01) {
      status = "up";
      weightUpCount += 1;
    } else if (delta <= -0.01) {
      status = "down";
      weightDownCount += 1;
    }

    changes.push({
      ticker: (c || p).ticker,
      name: (c || p).name,
      assetType: (c || p).assetType,
      isDerivative: (c || p).isDerivative,
      currWeight: currW,
      prevWeight: prevW,
      deltaWeight: delta,
      currQty,
      prevQty,
      qtyDelta,
      status,
    });
  }

  changes.sort(
    (a, b) =>
      Math.abs(b.deltaWeight) - Math.abs(a.deltaWeight) ||
      Math.abs(b.currWeight) - Math.abs(a.currWeight)
  );

  const unknownCount = changes.filter(x=>x.status==="unknown").length;
  const aumComparable = !!(validDate(curr.aumDate) && validDate(prev.aumDate) && curr.aumDate > prev.aumDate &&
      curr.aumYi > 0 && prev.aumYi > 0 && curr.aumDate === curr.date && prev.aumDate === prev.date);
  const compareDerivatives = !!(validDate(curr.date) && validDate(prev.date) && prev.date < curr.date &&
    !curr.derivativesUnverified && !prev.derivativesUnverified);
  const currFut = Number(curr.futuresNetSum ?? curr.derivativesSum) || 0;
  const prevFut = Number(prev.futuresNetSum ?? prev.derivativesSum) || 0;
  const currOpt = Number(curr.optionsNetSum) || 0;
  const prevOpt = Number(prev.optionsNetSum) || 0;

  return {
    code,
    name: curr.name,
    issuer: curr.issuer || "",
    currHoldingDate: curr.date || "",
    prevHoldingDate: prev.date || "",
    sameHoldingDate: Boolean(curr.date && curr.date === prev.date),
    hasShareComparison,
    unknownCount,
    aumCurr: curr.aumYi ?? null, aumPrev: prev.aumYi ?? null,
    aumDelta: aumComparable ? Number((curr.aumYi-prev.aumYi).toFixed(2)) : null,
    netFlowYi: null,  // a single day's flow is not an interval flow
    futCurr: curr.derivativesUnverified ? null : currFut,
    futDelta: compareDerivatives ? Number((currFut - prevFut).toFixed(2)) : null,
    optCurr: curr.derivativesUnverified ? null : currOpt,
    optDelta: compareDerivatives ? Number((currOpt - prevOpt).toFixed(2)) : null,
    addedCount,
    removedCount,
    weightUpCount,
    weightDownCount,
    changes,
  };
}

/**
 * Reverse lookup strictly against sample ETFs.
 * Computes both concentration (weight %) AND estimated NTD holding value (億元),
 * plus issuer-level total holding value aggregation!
 */
export function reverseLookupStock(query, officialFunds, sortBy = "weight") {
  const q = normalizeText(query);
  if (!q) return [];

  const stockMap = new Map();
  for (const fund of Object.values(officialFunds || {})) {
    const aumYi = Number(fund.aumYi) || 0;
    for (const row of fund.stocks || []) {
      const [ticker, name, weight, qty = null] = row;
      if (!isHeld(weight, qty)) continue;
      const matchTicker = normalizeText(ticker).includes(q);
      const matchName = normalizeText(name).includes(q);
      if (!matchTicker && !matchName) continue;

      if (!stockMap.has(ticker)) {
        stockMap.set(ticker, { ticker, name, holders: [] });
      }
      const wt = Number(weight) || 0;
      const price = fund.prices?.[ticker];
      const holdingValueYi = qty > 0 && price > 0 && validDate(fund.date) && fund.priceDate === fund.date
        ? qty * price / 1e8
        : aumYi > 0 && wt > 0 && fund.aumDate && fund.aumDate === fund.date ? aumYi * wt / 100 : null;
      stockMap.get(ticker).holders.push({
        code: fund.code,
        fundName: fund.name,
        issuer: fund.issuer || "其他投信",
        strategy: fund.strategy,
        aumYi: aumYi || null,
        aumRank: fund.aumRank,
        weight: wt,
        holdingValueYi,
        qty: disclosedQty(qty),
        date: fund.date || "",
      });
    }
  }

  const results = Array.from(stockMap.values());
  for (const item of results) {
    if (sortBy === "value") {
      item.holders.sort((a, b) => b.holdingValueYi - a.holdingValueYi || b.weight - a.weight);
    } else {
      item.holders.sort((a, b) => b.weight - a.weight || b.holdingValueYi - a.holdingValueYi);
    }

    // Aggregate total holding value by issuer
    const issMap = new Map();
    let totalHoldingValueYi = 0;
    for (const h of item.holders) {
      if (h.holdingValueYi != null) totalHoldingValueYi += h.holdingValueYi;
      if (!issMap.has(h.issuer)) {
        issMap.set(h.issuer, { issuer: h.issuer, totalValueYi: 0, fundCount: 0, codes: [] });
      }
      const g = issMap.get(h.issuer);
      g.totalValueYi += h.holdingValueYi;
      g.fundCount += 1;
      g.codes.push(h.code);
    }
    const sameDay = new Set(item.holders.map(h=>h.date)).size===1;
    const valued = sameDay && item.holders.every(h=>h.holdingValueYi!=null);
    item.totalHoldingValueYi = valued ? totalHoldingValueYi : null;
    item.issuerBreakdown = Array.from(issMap.values())
      .map((g) => ({
        ...g,
        totalValueYi: !sameDay || item.holders.some(h=>h.issuer===g.issuer && h.holdingValueYi==null) ? null : g.totalValueYi,
        sharePct: valued && totalHoldingValueYi > 0 ? (g.totalValueYi / totalHoldingValueYi) * 100 : null,
      }))
      .sort((a, b) => b.totalValueYi - a.totalValueYi);
  }

  results.sort((a, b) => {
    const exactA = normalizeText(a.ticker) === q || normalizeText(a.name) === q ? 1 : 0;
    const exactB = normalizeText(b.ticker) === q || normalizeText(b.name) === q ? 1 : 0;
    if (exactA !== exactB) return exactB - exactA;
    return b.totalHoldingValueYi - a.totalHoldingValueYi;
  });
  return results;
}

/**
 * Get the most frequently held stocks across sample ETFs.
 */
export function getPopularStocks(officialFunds, limit = 12) {
  const counts = new Map();
  for (const fund of Object.values(officialFunds || {})) {
    const aumYi = Number(fund.aumYi) || 0;
    for (const row of fund.stocks || []) {
      const [ticker, name, weight, qty] = row;
      if (!isHeld(weight, qty)) continue;
      if (!counts.has(ticker)) {
        counts.set(ticker, { ticker, name, etfCount: 0, totalValueYi: 0 });
      }
      const c = counts.get(ticker);
      c.etfCount += 1;
      c.totalValueYi += (aumYi * (Number(weight) || 0)) / 100;
    }
  }
  return Array.from(counts.values())
    .sort((a, b) => b.etfCount - a.etfCount || b.totalValueYi - a.totalValueYi)
    .slice(0, limit);
}

/**
 * Parse custom CSV text (`代號,名稱,權重`) into an isolated custom fund object.
 * Uses dedicated ID `custom:<CODE>` so it NEVER overwrites or pollutes sample funds!
 */
export function parseCustomEtfCsv({ code, name, issuer, date, csvText }) {
  const cleanCode = String(code || "").trim().toUpperCase();
  const cleanName = String(name || "").trim();
  if (!cleanCode || !cleanName) {
    throw new Error("請填寫 ETF 代號與名稱。");
  }

  const lines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const stocks = [];
  const seen = new Set();
  for (const line of lines) {
    const parts = line.split(/[,\t]/).map((s) => s.trim());
    if (parts.length < 3) continue;
    const ticker = parts[0].toUpperCase();
    const secName = parts[1];
    const wt = Number(parts[2].replace(/%/g, "").replace(/,/g, ""));
    const qty = disclosedQty(parts[3]);
    if (!ticker || !secName || !parts[2] || !Number.isFinite(wt) || wt < 0 || !isHeld(wt,qty) || (qty != null && qty<0)) continue;
    if (ticker === "代號" || ticker === "CODE" || ticker === "TICKER") continue;
    if (seen.has(ticker)) continue;
    seen.add(ticker);
    stocks.push([ticker, secName, Number(wt.toFixed(4)), qty]);
  }

  if (stocks.length === 0) {
    throw new Error("無法解析任何有效持股，請確認格式為「股票代號,公司名稱,權重(%)」。");
  }
  stocks.sort((a, b) => b[2] - a[2]);
  const stockWeightSum = Number(stocks.reduce((s, x) => s + x[2], 0).toFixed(2));

  return {
    id: `custom:${cleanCode}`,
    code: cleanCode,
    name: `${cleanName}`,
    fullName: cleanName,
    issuer: String(issuer || "").trim() || "自訂匯入",
    strategy: "自訂匯入",
    market: "自訂",
    aumYi: 0,
    aumRank: 999,
    date: date || new Date().toISOString().slice(0, 10),
    complete: false,
    stocks,
    stockWeightSum,
    futures: [],
    futuresLongSum: 0,
    futuresShortSum: 0,
    futuresNetSum: 0,
    options: [],
    optionsNetSum: 0,
    derivatives: [],
    derivativesSum: 0,
    cashPct: null,
    cashSource: "",
    source: "使用者本機自訂籃子（不影響官方競品榜單）",
    url: "",
    issuerUrl: "",
    isCustom: true,
  };
}
