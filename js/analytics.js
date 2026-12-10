/**
 * Pure portfolio analytics & competitor intelligence engine for Taiwan ETF Holdings Lens.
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

/**
 * Analyze selected ETF positions against funds & quotes snapshot.
 * Includes full futures/derivatives exposure support and per-market quote dates.
 */
export function analyzePortfolio(positions, funds, quotes, options = {}) {
  const includeDerivatives = options.includeDerivatives !== false;
  const valid = positions.filter(
    (p) => p && funds[p.code] && Number.isFinite(p.amount) && p.amount > 0
  );
  if (valid.length === 0) return null;

  const totalAmount = valid.reduce((sum, p) => sum + p.amount, 0);
  const posMeta = valid.map((p) => {
    const fund = funds[p.code];
    const ratio = p.amount / totalAmount;
    const stockMap = new Map();
    for (const [ticker, name, weight] of fund.stocks || []) {
      stockMap.set(ticker, { ticker, name, weight: Number(weight) || 0 });
    }
    const derivMap = new Map();
    for (const [ticker, name, weight] of fund.derivatives || []) {
      const w = Number(weight) || 0;
      if (w <= 0) continue;
      const existing = derivMap.get(ticker);
      if (existing) {
        existing.weight += w;
      } else {
        derivMap.set(ticker, {
          ticker,
          name: normalizeDerivativeName(name),
          weight: w,
        });
      }
    }
    return {
      code: p.code,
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
  const twseDate = (quotes && quotes.twseDate) || "";
  const tpexDate = (quotes && quotes.tpexDate) || "";

  // 1. Aggregate equities
  const stockAgg = new Map();
  for (const pm of posMeta) {
    for (const [ticker, info] of pm.stockMap.entries()) {
      if (!stockAgg.has(ticker)) {
        stockAgg.set(ticker, {
          ticker,
          name: info.name,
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
    const impact = ret !== null ? (entry.weight * ret) / 100 : null;

    if (ret !== null) {
      hasAnyQuote = true;
      quotedWeightSum += entry.weight;
      totalReturnImpact += impact;
      if (market) usedMarkets.add(market);
    }

    const breakdown = posMeta.map((pm) => {
      const s = pm.stockMap.get(entry.ticker);
      const fundWeight = s ? s.weight : 0;
      return {
        code: pm.code,
        name: pm.fund.name,
        complete: Boolean(pm.fund.complete),
        fundWeight,
        portfolioWeight: pm.ratio * fundWeight,
        value: pm.amount * (fundWeight / 100),
      };
    });

    stockHoldings.push({
      ticker: entry.ticker,
      name: entry.name,
      isDerivative: false,
      weight: entry.weight,
      value: entry.value,
      etfCount: entry.etfCount,
      returnPct: ret,
      price,
      market,
      quoteDate,
      impact,
      breakdown,
    });
  }
  stockHoldings.sort((a, b) => b.weight - a.weight);

  // 2. Aggregate futures / derivatives
  const derivAgg = new Map();
  for (const pm of posMeta) {
    for (const [ticker, info] of pm.derivMap.entries()) {
      if (!derivAgg.has(ticker)) {
        derivAgg.set(ticker, {
          ticker,
          name: info.name,
          isDerivative: true,
          weight: 0,
          value: 0,
          etfCount: 0,
        });
      }
      const entry = derivAgg.get(ticker);
      entry.weight += pm.ratio * info.weight;
      entry.value += pm.amount * (info.weight / 100);
      if (info.weight > 0) entry.etfCount += 1;
    }
  }

  const derivativeHoldings = [];
  for (const entry of derivAgg.values()) {
    const breakdown = posMeta.map((pm) => {
      const d = pm.derivMap.get(entry.ticker);
      const fundWeight = d ? d.weight : 0;
      return {
        code: pm.code,
        name: pm.fund.name,
        complete: Boolean(pm.fund.complete),
        fundWeight,
        portfolioWeight: pm.ratio * fundWeight,
        value: pm.amount * (fundWeight / 100),
      };
    });
    derivativeHoldings.push({
      ticker: entry.ticker,
      name: entry.name,
      isDerivative: true,
      weight: entry.weight,
      value: entry.value,
      etfCount: entry.etfCount,
      returnPct: null,
      price: null,
      market: "TAIFEX",
      quoteDate: "",
      impact: null,
      breakdown,
    });
  }
  derivativeHoldings.sort((a, b) => b.weight - a.weight);

  const holdings = includeDerivatives
    ? [...stockHoldings, ...derivativeHoldings].sort((a, b) => b.weight - a.weight)
    : [...stockHoldings];

  const top1 = holdings[0] || null;
  const top5Weight = holdings.slice(0, 5).reduce((s, h) => s + h.weight, 0);
  const sharedCount = stockHoldings.filter((h) => h.etfCount >= 2).length;
  const totalEquityWeight = stockHoldings.reduce((s, h) => s + h.weight, 0);
  const totalDerivativesWeight = derivativeHoldings.reduce((s, h) => s + h.weight, 0);
  const totalGrossExposure = totalEquityWeight + totalDerivativesWeight;
  const totalDerivativesValue = derivativeHoldings.reduce((s, h) => s + h.value, 0);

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
        id: `${a.code}__${b.code}`,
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
    top1,
    top5Weight,
    sharedCount,
    totalEquityWeight,
    totalDerivativesWeight,
    totalDerivativesValue,
    totalGrossExposure,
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
 * Aggregate Top 30 ETF universe by Issuer (投信公司) for competitor intelligence.
 */
export function aggregateByIssuer(funds, prevFunds = null) {
  const list = Object.values(funds || {}).filter((f) => !f.isCustom);
  const totalTopAum = list.reduce((s, f) => s + (Number(f.aumYi) || 0), 0);

  const prevByIssuer = new Map();
  if (prevFunds) {
    for (const f of Object.values(prevFunds)) {
      if (f.isCustom) continue;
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
        funds: [],
      });
    }
    const g = map.get(iss);
    g.fundCount += 1;
    if (f.strategy === "主動式") g.activeCount += 1;
    else g.passiveCount += 1;
    g.totalAumYi += Number(f.aumYi) || 0;
    g.funds.push(f);
  }

  const rows = Array.from(map.values()).map((g) => {
    g.funds.sort((a, b) => (b.aumYi || 0) - (a.aumYi || 0));
    const prevAum = prevByIssuer.has(g.issuer) ? prevByIssuer.get(g.issuer) : null;
    return {
      issuer: g.issuer,
      fundCount: g.fundCount,
      activeCount: g.activeCount,
      passiveCount: g.passiveCount,
      totalAumYi: Number(g.totalAumYi.toFixed(2)),
      aumDeltaYi: prevAum !== null ? Number((g.totalAumYi - prevAum).toFixed(2)) : null,
      marketSharePct: totalTopAum > 0 ? (g.totalAumYi / totalTopAum) * 100 : 0,
      topFunds: g.funds.slice(0, 3).map((x) => x.code),
    };
  });

  rows.sort((a, b) => b.totalAumYi - a.totalAumYi);
  return { totalTopAum: Number(totalTopAum.toFixed(2)), issuers: rows };
}

/**
 * Compare a single ETF between two snapshot dates (stocks + derivatives + AUM/rank).
 */
export function compareFundSnapshots(code, currFunds, prevFunds) {
  const curr = currFunds && currFunds[code];
  const prev = prevFunds && prevFunds[code];
  if (!curr || !prev) return null;

  const currMap = new Map();
  for (const [ticker, name, weight] of curr.stocks || []) {
    currMap.set(`S:${ticker}`, {
      ticker,
      name,
      isDerivative: false,
      weight: Number(weight) || 0,
    });
  }
  for (const [ticker, name, weight] of curr.derivatives || []) {
    const key = `D:${ticker}`;
    const existing = currMap.get(key);
    if (existing) existing.weight += Number(weight) || 0;
    else
      currMap.set(key, {
        ticker,
        name: normalizeDerivativeName(name),
        isDerivative: true,
        weight: Number(weight) || 0,
      });
  }

  const prevMap = new Map();
  for (const [ticker, name, weight] of prev.stocks || []) {
    prevMap.set(`S:${ticker}`, {
      ticker,
      name,
      isDerivative: false,
      weight: Number(weight) || 0,
    });
  }
  for (const [ticker, name, weight] of prev.derivatives || []) {
    const key = `D:${ticker}`;
    const existing = prevMap.get(key);
    if (existing) existing.weight += Number(weight) || 0;
    else
      prevMap.set(key, {
        ticker,
        name: normalizeDerivativeName(name),
        isDerivative: true,
        weight: Number(weight) || 0,
      });
  }

  const allKeys = new Set([...currMap.keys(), ...prevMap.keys()]);
  const changes = [];
  let addedCount = 0;
  let removedCount = 0;
  let increasedCount = 0;
  let decreasedCount = 0;

  for (const key of allKeys) {
    const c = currMap.get(key);
    const p = prevMap.get(key);
    const currW = c ? c.weight : 0;
    const prevW = p ? p.weight : 0;
    const delta = Number((currW - prevW).toFixed(4));
    let status = "flat";
    if (!p && currW > 0) {
      status = "new";
      addedCount += 1;
    } else if (!c && prevW > 0) {
      status = "removed";
      removedCount += 1;
    } else if (delta >= 0.01) {
      status = "up";
      increasedCount += 1;
    } else if (delta <= -0.01) {
      status = "down";
      decreasedCount += 1;
    }

    changes.push({
      ticker: (c || p).ticker,
      name: (c || p).name,
      isDerivative: (c || p).isDerivative,
      currWeight: currW,
      prevWeight: prevW,
      deltaWeight: delta,
      status,
    });
  }

  changes.sort(
    (a, b) =>
      Math.abs(b.deltaWeight) - Math.abs(a.deltaWeight) ||
      b.currWeight - a.currWeight
  );

  return {
    code,
    name: curr.name,
    issuer: curr.issuer || "",
    currDate: curr.date || "",
    prevDate: prev.date || "",
    aumCurr: Number(curr.aumYi) || 0,
    aumPrev: Number(prev.aumYi) || 0,
    aumDelta: Number(((Number(curr.aumYi) || 0) - (Number(prev.aumYi) || 0)).toFixed(2)),
    rankCurr: curr.aumRank || null,
    rankPrev: prev.aumRank || null,
    rankDelta:
      curr.aumRank && prev.aumRank ? prev.aumRank - curr.aumRank : null, // positive = rose in rank
    stockSumDelta: Number(
      ((Number(curr.stockWeightSum) || 0) - (Number(prev.stockWeightSum) || 0)).toFixed(2)
    ),
    derivCurr: Number(curr.derivativesSum) || 0,
    derivPrev: Number(prev.derivativesSum) || 0,
    derivDelta: Number(
      ((Number(curr.derivativesSum) || 0) - (Number(prev.derivativesSum) || 0)).toFixed(2)
    ),
    addedCount,
    removedCount,
    increasedCount,
    decreasedCount,
    changes,
  };
}

/**
 * Reverse lookup: find all ETFs holding stocks matching query.
 */
export function reverseLookupStock(query, funds) {
  const q = normalizeText(query);
  if (!q) return [];

  const stockMap = new Map();
  for (const fund of Object.values(funds)) {
    for (const [ticker, name, weight] of fund.stocks || []) {
      const matchTicker = normalizeText(ticker).includes(q);
      const matchName = normalizeText(name).includes(q);
      if (!matchTicker && !matchName) continue;

      if (!stockMap.has(ticker)) {
        stockMap.set(ticker, { ticker, name, holders: [] });
      }
      stockMap.get(ticker).holders.push({
        code: fund.code,
        fundName: fund.name,
        issuer: fund.issuer || "",
        strategy: fund.strategy,
        aumYi: fund.aumYi,
        aumRank: fund.aumRank,
        weight: Number(weight) || 0,
        date: fund.date || "",
      });
    }
  }

  const results = Array.from(stockMap.values());
  for (const item of results) {
    item.holders.sort((a, b) => b.weight - a.weight);
  }
  results.sort((a, b) => {
    const exactA = normalizeText(a.ticker) === q || normalizeText(a.name) === q ? 1 : 0;
    const exactB = normalizeText(b.ticker) === q || normalizeText(b.name) === q ? 1 : 0;
    if (exactA !== exactB) return exactB - exactA;
    return b.holders.length - a.holders.length;
  });
  return results;
}

/**
 * Get the most frequently held stocks across the universe.
 */
export function getPopularStocks(funds, limit = 12) {
  const counts = new Map();
  for (const fund of Object.values(funds)) {
    for (const [ticker, name, weight] of fund.stocks || []) {
      if (!counts.has(ticker)) {
        counts.set(ticker, { ticker, name, etfCount: 0, maxWeight: 0 });
      }
      const c = counts.get(ticker);
      c.etfCount += 1;
      if (weight > c.maxWeight) c.maxWeight = weight;
    }
  }
  return Array.from(counts.values())
    .sort((a, b) => b.etfCount - a.etfCount || b.maxWeight - a.maxWeight)
    .slice(0, limit);
}

/**
 * Parse custom CSV text (`代號,名稱,權重`) into a valid fund object.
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
    stocks.push([ticker, secName, Number(wt.toFixed(4))]);
  }

  if (stocks.length === 0) {
    throw new Error("無法解析任何有效持股，請確認格式為「股票代號,公司名稱,權重(%)」。");
  }
  stocks.sort((a, b) => b[2] - a[2]);
  const stockWeightSum = Number(stocks.reduce((s, x) => s + x[2], 0).toFixed(2));

  return {
    code: cleanCode,
    name: cleanName,
    fullName: cleanName,
    issuer: String(issuer || "").trim() || "自訂匯入",
    strategy: cleanCode.endsWith("A") ? "主動式" : "自訂匯入",
    market: "自訂",
    aumYi: 0,
    aumRank: 999,
    date: date || new Date().toISOString().slice(0, 10),
    complete: stockWeightSum >= 65,
    stocks,
    stockWeightSum,
    derivatives: [],
    derivativesSum: 0,
    cashOrOther: Number(Math.max(0, 100 - stockWeightSum).toFixed(2)),
    source: "使用者本機匯入 (LocalStorage)",
    url: "",
    issuerUrl: "",
    isCustom: true,
  };
}
