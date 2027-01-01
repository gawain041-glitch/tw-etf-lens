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

  function disclosures(snapshot,previous) {
    const day=snapshot.rankingDate, earlier=previous?.rankingDate;
    const {history={},feeds={},sessions=[],splitScope=[]}=snapshot.issuerContext||{};
    const canCompare=adjacent(day,earlier,sessions);
    const rows=[], pending=new Set();
    for(const [code,f] of Object.entries(snapshot.funds)){
      const valid=!exclude(f,code,day,true);
      if(!valid && feeds[code]!==f.issuer){pending.add(f.issuer);continue}
      const a=previous?.funds?.[code], b=snapshot.rawFunds?.[code], p=previous?.rawFunds?.[code];
      const pair=valid && canCompare && a && a.issuer===f.issuer && !exclude(a,code,earlier,true);
      const noSplit=f.split!==true && (f.split===false || (f.market==='上市' && (splitScope===null || splitScope.includes(code))));
      const units=pair && noSplit && f.unitsDate===day && a.unitsDate===earlier ? f.units-a.units : null;
      const conflict=units!=null && f.unitChangeDate===day && Number.isSafeInteger(f.unitChange) && units!==f.unitChange;
      const rawDelta=canCompare && b && p && !exclude(b,code,day,false) && !exclude(p,code,earlier,false) ? b.units-p.units : null;
      rows.push({code,issuer:f.issuer,name:f.name,valid,latest:history[code]?.latest,count:history[code]?.count||0,
        source:valid?f.aumSourceUrl:null,aum:valid?f.aumYi:null,nav:valid?f.nav:null,units:valid?f.units:null,
        delta:pair?f.aumYi-a.aumYi:null,flow:units!=null&&!conflict&&positive(f.nav)?units*f.nav/1e8:null,
        change:units,rawDelta,conflict});
    }
    const valid=rows.filter(r=>r.valid);
    return {rows,pending:[...pending],usable:valid.length,issuers:new Set(valid.map(r=>r.issuer)).size,
      tracked:new Set(rows.map(r=>r.issuer)).size,comparable:valid.filter(r=>r.flow!=null).length};
  }
  // Calendar-day window (cutoff, end], valued at the close on or before the cutoff.
  // End-of-window weights always retain their own denominator. Change and flow
  // include only funds with an unbroken series across every required session.
  function period(snapshot, snapshots, mode, span, issuers) {
    const end=snapshot.rankingDate, official=mode==="official";
    if(!dayOK(end)||![7,30,90].includes(span))throw Error("統計期間錯誤");
    const cutoff=new Date(Date.parse(end)-span*86400000).toISOString().slice(0,10);
    const ctx=snapshot.issuerContext||{};
    const sessions=[...new Set([...(ctx.calendar||[]),...(ctx.sessions||[])])].filter(d=>dayOK(d)&&d<=end).sort();
    const base=sessions.findLast(d=>d<=cutoff);
    const requested=sessions.filter(d=>d>cutoff);
    const missing=()=>({end,span,cutoff,complete:false,days:[],count:0,conflicts:[],unchecked:[],items:new Map(),
      issuers:issuers.map(r=>({...r,aumDeltaYi:null,netFlowYi:null,paired:0}))});
    if(!base||requested.at(-1)!==end||!requested.length)return missing();
    let days=[base,...requested];
    const evidence=new Map();
    const key=(c,d)=>c+"/"+d;
    if(official){
      for(const f of ctx.records||[]){
        if(f.date<base||f.date>end||f.calc)continue;
        const id=key(f.code,f.date);
        evidence.set(id,evidence.has(id)?null:f);
      }
    }
    function value(code,day) {
      const issuer=snapshot.funds[code]?.issuer;
      if(official){
        const f=evidence.get(key(code,day));
        if(!f||!Number.isSafeInteger(f.units)||!positive(f.units)||!positive(f.nav)||!positive(f.aum)||
           !/^https:\/\//.test(f.source)||Math.abs(f.aum/f.units-f.nav)>.005001||
           (ctx.feeds?.[code]&&ctx.feeds[code]!==issuer))return null;
        return {aum:f.aum/1e8,units:f.units,nav:f.nav,change:f.change,split:f.split};
      }
      const s=day===end?snapshot:snapshots?.[day];
      const f=(s?.rawFunds||s?.funds)?.[code];
      if(!f||s.rankingDate!==day||f.issuer!==issuer||exclude(f,code,day,false))return null;
      return {aum:f.units*f.nav/1e8,units:f.units,nav:f.nav,change:f.unitChange,split:f.split};
    }
    const codes=issuers.flatMap(r=>r.topFunds);
    if(!official){
      const first=days.findIndex(d=>codes.some(c=>value(c,d)));
      if(first<0||first>=days.length-1)return missing();
      days=days.slice(first);
    }
    const items=new Map(),conflicts=[],unchecked=[];
    for(const code of codes){
      const series=days.map(d=>value(code,d));
      if(series.some(v=>!v))continue;
      let flow=0,ok=true,conflict=false,unknown=false;
      for(let i=1;i<days.length;i++){
        const curr=series[i],prior=series[i-1],d=days[i],diff=curr.units-prior.units;
        if(curr.split===true || snapshot.funds[code].market!=="上市" ||
           (ctx.scopes?.[d]&&!ctx.scopes[d].includes(code)))ok=false;
        if(!ctx.from||d<ctx.from||!ctx.through||d>ctx.through){
          unknown=true;
          // Unusual jumps require a verified corporate-action calendar.
          if(Math.abs(diff/prior.units)>.25||Math.abs(curr.nav/prior.nav-1)>.25)ok=false;
        }
        if(Number.isSafeInteger(curr.change)&&curr.change!==diff){
          conflict=true;
          if(official)ok=false;
        }
        flow+=diff*curr.nav/1e8;
      }
      if(unknown)unchecked.push(code);
      if(conflict)conflicts.push(code);
      items.set(code,{delta:series.at(-1).aum-series[0].aum,flow:ok?flow:null,open:series[0].aum,close:series.at(-1).aum});
    }
    const rows=issuers.map(r=>{
      const paired=r.topFunds.filter(c=>items.has(c)), match=paired.map(c=>items.get(c));
      const sum=k=>match.length&&match.every(x=>Number.isFinite(x[k]))?match.reduce((sum,x)=>sum+x[k],0):null;
      return {...r,paired:match.length,pairedCodes:paired,aumDeltaYi:sum("delta"),netFlowYi:sum("flow")};
    });
    rows.sort((a,b)=>Number(b.paired>0)-Number(a.paired>0)||(b.totalAumYi||0)-(a.totalAumYi||0));
    return {end,span,cutoff,complete:days[0]===base,days,count:items.size,items,conflicts,unchecked,
      flowCount:[...items.values()].filter(x=>Number.isFinite(x.flow)).length,issuers:rows};
  }
  const api={summarize,disclosures,period};
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ETFIssuer = api;
})(globalThis);
