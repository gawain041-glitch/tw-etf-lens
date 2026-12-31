(function (root) {
  "use strict";

  const dayOK = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d;
  const positive = x => Number.isFinite(x) && x > 0;

  // A gap in the archive alone is not evidence of a market holiday.
  function adjacent(day, prev, sessions) {
    if (!dayOK(day) || !dayOK(prev) || prev >= day) return false;
    const i = sessions.indexOf(day);
    if (i > 0) return sessions[i - 1] === prev;
    const d = new Date(day);
    if ([0, 6].includes(d.getUTCDay())) return false;
    do { d.setUTCDate(d.getUTCDate() - 1); } while ([0, 6].includes(d.getUTCDay()));
    return d.toISOString().slice(0, 10) === prev;
  }

  function exclude(f, code, day, official) {
    if (!dayOK(day) || code !== f.code || !f.issuer) return "代號、日期或投信待核";
    if (official) {
      if (f.aumDate !== day || f.aumSource !== "投信公告" || !positive(f.aumYi))
        return "尚無可核對的同日投信公告";
    } else {
      // Older files label the unit count in the snapshot's calculation basis.
      const sameDay = f.unitsDate != null ? f.unitsDate === day :
        f.rankingDate === day && f.aumBasis === "當日單位數×預估淨值 (" + day + ")";
      if (!sameDay || !Number.isSafeInteger(f.units) || f.units <= 0) return "當日單位數待核";
      if (f.navDate !== day || !positive(f.nav) || f.navKind === "previous") return "當日淨值待核";
    }
    return "";
  }

  function collect(snapshot, official) {
    const day = snapshot?.rankingDate;
    const funds = (official ? snapshot?.funds : snapshot?.rawFunds) || {};
    const groups = new Map(), excluded = new Map();
    let total = 0, usable = 0;
    for (const [code, f] of Object.entries(funds)) {
      const name = f.issuer || "投信待核";
      if (!groups.has(name)) groups.set(name, {count: 0, included: new Map()});
      const group = groups.get(name);
      group.count++;
      const reason = exclude(f, code, day, official);
      if (reason) {
        if (!excluded.has(reason)) excluded.set(reason, []);
        excluded.get(reason).push(code);
        continue;
      }
      const aum = official ? f.aumYi : f.units * f.nav / 1e8;
      group.included.set(code, {f, aum});
      usable++;
      total += aum;
    }
    return {groups, excluded, total, usable, count: Object.keys(funds).length};
  }

  function summarize(snapshot, previous, mode = "snapshot") {
    const official = mode === "official";
    const today = collect(snapshot, official), prior = collect(previous, official);
    const day = snapshot.rankingDate, prev = previous?.rankingDate;
    const {sessions = [], splitScope = []} = snapshot.issuerContext || {};
    const comparableDay = adjacent(day, prev, sessions);
    const issuers = [], mismatches = [], splits = [], changed = [];
    let unchecked = 0;
    for (const [issuer, group] of today.groups) {
      const before = prior.groups.get(issuer)?.included;
      const rows = Array.from(group.included.values()).sort((a,b) => b.aum - a.aum);
      const same = rows.length > 0 && comparableDay && before?.size === rows.length &&
        rows.every(({f}) => before.has(f.code));
      if (comparableDay && rows.length && !same) changed.push(issuer);
      let total = 0, priorTotal = 0, flow = 0, flowOK = same;
      for (const {f, aum} of rows) {
        total += aum;
        if (!same) continue;
        const old = before.get(f.code);
        priorTotal += old.aum;
        if (f.split === true) {
          splits.push(f.code);
          flowOK = false;
          continue;
        }
        if (f.split !== false && (f.market !== "上市" || (splitScope !== null && !splitScope.includes(f.code)))) unchecked++;
        if (![f.units, old.f.units].every(v => Number.isSafeInteger(v) && v > 0) ||
            !positive(f.nav) || (official && (f.unitsDate !== day || old.f.unitsDate !== prev || f.navDate !== day))) {
          flowOK = false;
          continue;
        }
        const delta = f.units - old.f.units;
        if (Number.isSafeInteger(f.unitChange) && f.unitChange !== delta) mismatches.push(f.code);
        flow += delta * f.nav / 1e8;
      }
      const active = rows.filter(({f}) => f.strategy === "主動式").length;
      issuers.push({
        issuer, fundCount: rows.length, collectedCount: group.count,
        activeCount: active, passiveCount: rows.length - active,
        totalAumYi: total || null, aumDeltaYi: same ? total - priorTotal : null,
        netFlowYi: flowOK ? flow : null, marketSharePct: total ? 100 * total / today.total : null,
        topFunds: rows.map(({f}) => f.code)
      });
    }
    issuers.sort((a,b) => (b.totalAumYi || 0) - (a.totalAumYi || 0));
    return {issuers, total: today.total, usable: today.usable, count: today.count, excluded: today.excluded,
      comparableDay, prev, changed, mismatches, unchecked, splits};
  }

  if (typeof module !== "undefined" && module.exports) module.exports = {summarize};
  else root.ETFIssuer = {summarize};
})(globalThis);
