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
      stockMap.set(ticker, {
        ticker,
        name,
        weight: Number(weight) || 0,
        qty: qty !== undefined && qty !== null ? Number(qty) : null,
      });
    }

    const derivMap = new Map();
    for (const row of getFundFutures(fund)) {
      const [ticker, name, weight, qty = null] = row;
      const w = Number(weight) || 0;
      if (Math.abs(w) < 1e-9) continue;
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
          qty: qty !== undefined && qty !== null ? Number(qty) : null,
        });
      }
    }

    for (const row of getFundOptions(fund)) {
      const [ticker, name, weight, qty = null] = row;
      const w = Number(weight) || 0;
      if (Math.abs(w) < 1e-9) continue;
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
          qty: qty !== undefined && qty !== null ? Number(qty) : null,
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
        });
      }
      const entry = stockAgg.get(ticker);
      entry.weight += pm.ratio * info.weight;
      entry.value += pm.amount * (info.weight / 100);
      if (info.weight > 0) entry.etfCount += 1;
    }
  }

  let quotedWeightSum = 0;
  let totalReturnImpact = 0;
  let hasAnyQuote = false;
  const usedMarkets = new Set();

  const stockHoldings = [];
  const excludedHoldings = [];

  for (const entry of stockAgg.values()) {
    const ret = Object.prototype.hasOwnProperty.call(returnsMap, entry.ticker)
      ? Number(returnsMap[entry.ticker])
      : null;
    const price = Object.prototype.hasOwnProperty.call(pricesMap, entry.ticker)
      ? Number(pricesMap[entry.ticker])
      : null;
    const market = marketsMap[entry.ticker] || "";
    const quoteDate =
      market === "TWSE"
        ? twseDate
        : market === "TPEx"
        ? tpexDate
        : twseDate && twseDate === tpexDate
        ? twseDate
        : "";
    const excludeReason =
      ret === null ? excludedReasonsMap[entry.ticker] || (price ? "無比價／除權息" : "無當日行情") : "";
    const impact = ret !== null ? (entry.weight * ret) / 100 : null;

    if (ret !== null) {
      hasAnyQuote = true;
      quotedWeightSum += entry.weight;
      totalReturnImpact += impact;
      if (market) usedMarkets.add(market);
    } else if (entry.weight > 0) {
      excludedHoldings.push({
        ticker: entry.ticker,
        name: entry.name,
        weight: entry.weight,
        reason: excludeReason,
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
      market,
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
      if (Math.abs(info.weight) > 0) entry.etfCount += 1;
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
        if (minW <= 0) continue;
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
    totalReturnImpact: hasAnyQuote ? totalReturnImpact : null,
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
 * Aggregate strictly OFFICIAL Top 30 ETF universe by Issuer (投信公司).
 * Never affected by user custom CSV imports!
 */
export function aggregateByIssuer(officialFunds, prevOfficialFunds = null) {
  const list = Object.values(officialFunds || {});
  const totalTopAum = list.reduce((s, f) => s + (Number(f.aumYi) || 0), 0);

  const prevFundsCount = prevOfficialFunds ? Object.keys(prevOfficialFunds).length : 0;
  const universeSizeChanged = Boolean(prevOfficialFunds && prevFundsCount !== list.length);

  const prevByIssuer = new Map();
  if (prevOfficialFunds && !universeSizeChanged) {
    for (const f of Object.values(prevOfficialFunds)) {
      const iss = f.issuer || "其他投信";
      prevByIssuer.set(iss, (prevByIssuer.get(iss) || 0) + (Number(f.aumYi) || 0));
    }
  }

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
    const prevAum = prevByIssuer.has(g.issuer) ? prevByIssuer.get(g.issuer) : null;
    const aumDeltaYi = g.hasSameSourceDelta
      ? Number(g.sameSourceDayDeltaYi.toFixed(2))
      : prevAum !== null
      ? Number((g.totalAumYi - prevAum).toFixed(2))
      : null;

    return {
      issuer: g.issuer,
      fundCount: g.fundCount,
      activeCount: g.activeCount,
      passiveCount: g.passiveCount,
      totalAumYi: Number(g.totalAumYi.toFixed(2)),
      aumDeltaYi,
      netFlowYi: g.hasNetFlow ? Number(g.totalNetFlowYi.toFixed(2)) : null,
      marketSharePct: totalTopAum > 0 ? (g.totalAumYi / totalTopAum) * 100 : 0,
      topFunds: g.funds.slice(0, 3).map((x) => x.code),
    };
  });

  rows.sort((a, b) => b.totalAumYi - a.totalAumYi);
  return {
    totalTopAum: Number(totalTopAum.toFixed(2)),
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
        qty: qty !== undefined && qty !== null ? Number(qty) : null,
      });
    }
    for (const row of getFundFutures(fund)) {
      const [ticker, name, weight, qty = null] = row;
      const key = `F:${ticker}`;
      const existing = m.get(key);
      if (existing) {
        existing.weight += Number(weight) || 0;
        if (existing.qty !== null && qty !== null) existing.qty += Number(qty);
      } else {
        m.set(key, {
          ticker,
          name: normalizeDerivativeName(name),
          assetType: "future",
          isDerivative: true,
          weight: Number(weight) || 0,
          qty: qty !== undefined && qty !== null ? Number(qty) : null,
        });
      }
    }
    for (const row of getFundOptions(fund)) {
      const [ticker, name, weight, qty = null] = row;
      const key = `O:${ticker}`;
      const existing = m.get(key);
      if (existing) {
        existing.weight += Number(weight) || 0;
        if (existing.qty !== null && qty !== null) existing.qty += Number(qty);
      } else {
        m.set(key, {
          ticker,
          name: String(name || "").trim(),
          assetType: "option",
          isDerivative: true,
          weight: Number(weight) || 0,
          qty: qty !== undefined && qty !== null ? Number(qty) : null,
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
    const currW = c ? c.weight : 0;
    const prevW = p ? p.weight : 0;
    const currQty = c ? c.qty : null;
    const prevQty = p ? p.qty : null;
    const delta = Number((currW - prevW).toFixed(4));
    const qtyDelta =
      currQty !== null && prevQty !== null ? currQty - prevQty : null;
    if (qtyDelta !== null) hasShareComparison = true;

    let status = "flat";
    if (!p && Math.abs(currW) > 0) {
      status = "new";
      addedCount += 1;
    } else if (!c && Math.abs(prevW) > 0) {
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
    aumCurr: Number(curr.aumYi) || 0,
    aumPrev: Number(prev.aumYi) || 0,
    aumDelta:
      curr.aumDayDeltaYi !== null && curr.aumDayDeltaYi !== undefined
        ? Number(curr.aumDayDeltaYi)
        : Number(((Number(curr.aumYi) || 0) - (Number(prev.aumYi) || 0)).toFixed(2)),
    netFlowYi:
      curr.netFlowYi !== null && curr.netFlowYi !== undefined
        ? Number(curr.netFlowYi)
        : null,
    futCurr: currFut,
    futDelta: Number((currFut - prevFut).toFixed(2)),
    optCurr: currOpt,
    optDelta: Number((currOpt - prevOpt).toFixed(2)),
    addedCount,
    removedCount,
    weightUpCount,
    weightDownCount,
    changes,
  };
}

/**
 * Reverse lookup strictly against OFFICIAL Top 30 ETFs.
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
      const matchTicker = normalizeText(ticker).includes(q);
      const matchName = normalizeText(name).includes(q);
      if (!matchTicker && !matchName) continue;

      if (!stockMap.has(ticker)) {
        stockMap.set(ticker, { ticker, name, holders: [] });
      }
      const wt = Number(weight) || 0;
      const holdingValueYi = Number(((aumYi * wt) / 100).toFixed(2));
      stockMap.get(ticker).holders.push({
        code: fund.code,
        fundName: fund.name,
        issuer: fund.issuer || "其他投信",
        strategy: fund.strategy,
        aumYi,
        aumRank: fund.aumRank,
        weight: wt,
        holdingValueYi,
        qty: qty !== undefined && qty !== null ? Number(qty) : null,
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
      totalHoldingValueYi += h.holdingValueYi;
      if (!issMap.has(h.issuer)) {
        issMap.set(h.issuer, { issuer: h.issuer, totalValueYi: 0, fundCount: 0, codes: [] });
      }
      const g = issMap.get(h.issuer);
      g.totalValueYi += h.holdingValueYi;
      g.fundCount += 1;
      g.codes.push(h.code);
    }
    item.totalHoldingValueYi = Number(totalHoldingValueYi.toFixed(2));
    item.issuerBreakdown = Array.from(issMap.values())
      .map((g) => ({
        ...g,
        totalValueYi: Number(g.totalValueYi.toFixed(2)),
        sharePct: totalHoldingValueYi > 0 ? (g.totalValueYi / totalHoldingValueYi) * 100 : 0,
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
 * Get the most frequently held stocks across official Top 30 ETFs.
 */
export function getPopularStocks(officialFunds, limit = 12) {
  const counts = new Map();
  for (const fund of Object.values(officialFunds || {})) {
    const aumYi = Number(fund.aumYi) || 0;
    for (const row of fund.stocks || []) {
      const [ticker, name, weight] = row;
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
 * Uses dedicated ID `custom:<CODE>` so it NEVER overwrites or pollutes official Top 30 funds!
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
    if (!ticker || !secName || !Number.isFinite(wt) || wt <= 0) continue;
    if (ticker === "代號" || ticker === "CODE" || ticker === "TICKER") continue;
    if (seen.has(ticker)) continue;
    seen.add(ticker);
    stocks.push([ticker, secName, Number(wt.toFixed(4)), null]);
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
    complete: stockWeightSum >= 65,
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
