/**
 * Pure portfolio analytics engine for Taiwan ETF Holdings Lens.
 */

export function normalizeText(str) {
  return String(str || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/臺/g, "台")
    .replace(/\s+/g, "");
}

/**
 * Analyze selected ETF positions against funds & quotes snapshot.
 * @param {Array<{code: string, amount: number}>} positions
 * @param {Record<string, any>} funds
 * @param {{date?: string, returns?: Record<string, number>, prices?: Record<string, number>}} quotes
 */
export function analyzePortfolio(positions, funds, quotes) {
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
    return {
      code: p.code,
      amount: p.amount,
      ratio,
      fund,
      stockMap,
    };
  });

  const returnsMap = (quotes && quotes.returns) || {};
  const pricesMap = (quotes && quotes.prices) || {};

  // Aggregate unique stocks across selected ETFs
  const stockAgg = new Map();
  for (const pm of posMeta) {
    for (const [ticker, info] of pm.stockMap.entries()) {
      if (!stockAgg.has(ticker)) {
        stockAgg.set(ticker, {
          ticker,
          name: info.name,
          weight: 0,
          value: 0,
          etfCount: 0,
          breakdown: [],
        });
      }
      const entry = stockAgg.get(ticker);
      const contribWeight = pm.ratio * info.weight;
      const contribValue = pm.amount * (info.weight / 100);
      entry.weight += contribWeight;
      entry.value += contribValue;
      if (info.weight > 0) entry.etfCount += 1;
    }
  }

  // Build complete per-ETF breakdown for every stock (including ETFs that do not hold it)
  let quotedWeightSum = 0;
  let totalReturnImpact = 0;
  let hasAnyQuote = false;

  const holdings = [];
  for (const entry of stockAgg.values()) {
    const ret =
      Object.prototype.hasOwnProperty.call(returnsMap, entry.ticker)
        ? Number(returnsMap[entry.ticker])
        : null;
    const price =
      Object.prototype.hasOwnProperty.call(pricesMap, entry.ticker)
        ? Number(pricesMap[entry.ticker])
        : null;
    const impact = ret !== null ? (entry.weight * ret) / 100 : null;

    if (ret !== null) {
      hasAnyQuote = true;
      quotedWeightSum += entry.weight;
      totalReturnImpact += impact;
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

    holdings.push({
      ticker: entry.ticker,
      name: entry.name,
      weight: entry.weight,
      value: entry.value,
      etfCount: entry.etfCount,
      returnPct: ret,
      price,
      impact,
      breakdown,
    });
  }

  holdings.sort((a, b) => b.weight - a.weight);

  const top1 = holdings[0] || null;
  const top5Weight = holdings.slice(0, 5).reduce((s, h) => s + h.weight, 0);
  const sharedCount = holdings.filter((h) => h.etfCount >= 2).length;
  const totalEquityWeight = holdings.reduce((s, h) => s + h.weight, 0);
  const totalDerivativesWeight = posMeta.reduce(
    (s, pm) => s + pm.ratio * (Number(pm.fund.derivativesSum) || 0),
    0
  );

  // Pairwise overlaps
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

  return {
    positions: posMeta,
    totalAmount,
    holdings,
    top1,
    top5Weight,
    sharedCount,
    totalEquityWeight,
    totalDerivativesWeight,
    quotedWeightSum,
    totalReturnImpact: hasAnyQuote ? totalReturnImpact : null,
    pairs,
    holdingDates,
    hasIncomplete,
    hasDifferentDates,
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
 * Get the most frequently held stocks across the universe (for quick reverse-search chips).
 */
export function getPopularStocks(funds, limit = 10) {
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
export function parseCustomEtfCsv({ code, name, date, csvText }) {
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
