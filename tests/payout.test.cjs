// Synthetic records only. Run with node --test tests/payout.test.cjs.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {validateEvents, eventMetrics, periodMetrics, render} = require('../js/payout.js');
const start = '2026-01-09', middle = '2026-01-12', end = '2026-01-13';
const base = {code:'00999A', name:'甲基金', source:'https://example.org/report'};
const event = {...base, date:middle, payDate:'2026-02-03', amount:2, amountStatus:'確定',
  partsStatus:'預估', parts:{'股利所得':25, '已實現資本利得':75},
  prevClose:100, close:98, sourceName:'甲公告'};
const days = [
  {...base, date:start, close:100, dividend:1, split:null},
  {...base, date:middle, prevDate:start, close:98, dividend:2, split:false},
  {...base, date:end, prevDate:middle, close:103, dividend:0, split:false}
];
const change = (i, patch) => days.map((d, j) => i === j ? {...d, ...patch} : d);

test('independent amount and composition statuses, rounded percentages, missing composition', () => {
  const list = [event, {...event, date:end, parts:null, partsStatus:'未知', payDate:null, close:null}];
  assert.equal(validateEvents(list), list);
  validateEvents([{...event, parts:{股利所得:33.33, 利息所得:33.33, 收益平準金:33.33}}]);
  assert.deepEqual(eventMetrics(event), {yieldPct:2, pricePct:-2, incomePct:0, issue:''});
  assert.equal(eventMetrics({...event, amountStatus:'預估'}).incomePct, null);
  assert.equal(eventMetrics({...event, amountStatus:'預估'}).yieldPct, 2);
  assert.equal(eventMetrics({...event, prevClose:null}).yieldPct, null);
  assert.equal(eventMetrics({...event, close:null}).incomePct, null);
  assert.equal(eventMetrics(event, {...days[1], split:true}).yieldPct, null);
  assert.equal(eventMetrics(event, {...days[1], dividend:0}).incomePct, null);
});

test('reject ambiguous dates, duplicates, malformed amounts, composition and sources', () => {
  assert.throws(() => validateEvents(null));
  assert.throws(() => validateEvents([event, {...event, amountStatus:'預估'}]), /重複/);
  assert.throws(() => validateEvents(Array(1)));
  for (const patch of [
    {code:999}, {code:'<img>'}, {date:'2026-02-29'}, {payDate:start}, {payDate:''},
    {amount:0}, {amount:NaN}, {amount:-1}, {amount:'2'}, {amountStatus:'未知'},
    {partsStatus:'未知'}, {partsStatus:'估算'}, {parts:{}}, {parts:null},
    {parts:{股利所得:98}}, {parts:{股利所得:101, 利息所得:-1}}, {parts:{股利所得:NaN}},
    {parts:{股利所得:'100'}}, {parts:{任意名稱:100}}, {prevClose:0}, {close:Infinity},
    {source:'javascript:alert(1)'}, {source:'https://name:pw@example.org'}, {source:'//example.org'}
  ]) assert.throws(() => validateEvents([{...event,...patch}]));
});

test('cash held separately, exclude first day and include last ex-date even when paid later', () => {
  const reversed = [...days].reverse();
  const result = periodMetrics(reversed,start,end,[event]);
  assert.equal(reversed[0].date,end);
  assert.deepEqual(result, {pricePct:3, incomePct:5, cash:2, issue:''});
  assert.equal(periodMetrics(days,start,middle,[event]).incomePct,0);
  assert.equal(periodMetrics(days,middle,end,[event]).cash,0);
  assert.equal(periodMetrics(change(2,{dividend:1}),start,end).incomePct,6);
  assert.equal(periodMetrics(change(1,{dividend:0}),start,end).incomePct,3);
});

test('no implicit trading calendar, missing dividends, unknown splits or source conflicts', () => {
  for (const [rows, events] of [
    [days.slice(1)], [days.slice(0,2)], [[days[0],days[2]]], [[...days,days[1]]],
    [change(1,{prevDate:undefined})], [change(1,{code:'00001A'})], [change(1,{split:true})],
    [change(1,{split:null})], [change(2,{dividend:null})], [change(2,{dividend:-1})],
    [change(1,{close:0})], [change(2,{close:NaN})], [change(0,{close:null})],
    [days,[{...event,amount:1}]], [days,[{...event,amountStatus:'預估'}]],
    [days,[{...event,prevClose:90}]], [days,[{...event,close:87}]],
    [days,[{...event,date:'2026-01-11'}]]
  ]) {
    const m = periodMetrics(rows,start,end,events);
    assert.equal(m.incomePct,null);
    assert.equal(m.pricePct,null);
    assert.equal(m.cash,null);
    assert.ok(m.issue);
  }
  assert.equal(periodMetrics(days,start,start).incomePct,null);
});

// Minimal DOM stub to check generated markup and filter callbacks without a browser.
function mount(data) {
  const fields = {};
  const root = {querySelector(selector) {
    const key = selector.split('"')[1];
    return fields[key] ??= {value:key === 'start' ? start : '', addEventListener(type,fn){this[type]=fn;}};
  }};
  render(root,data);
  return {fields,root};
}
test('html escaping, status filters and price comparison are independent', () => {
  const {fields,root} = mount({rows:days, events:[{...event,sourceName:'<script>test</script>'}]});
  assert.match(root.innerHTML,/含息未再投入|含息報酬/);
  assert.match(fields.history.innerHTML,/&lt;script&gt;/);
  assert.match(fields.history.innerHTML,/已實現資本利得 75.00%/);
  assert.match(fields.period.innerHTML,/5.00%/);
  fields.parts.value='確定';
  fields.parts.change();
  assert.match(fields.history.innerHTML,/沒有符合/);
  assert.match(fields.period.innerHTML,/5.00%/);
  fields.parts.value='';
  fields.search.value='ZZZ';
  fields.search.input();
  assert.doesNotMatch(fields.history.innerHTML,/00999A/);
  assert.doesNotMatch(fields.period.innerHTML,/00999A/);
  fields.search.value='甲';
  fields.search.input();
  assert.match(fields.history.innerHTML,/00999A/);
});
test('empty and malformed imports show gaps without reporting zero yield', () => {
  const empty = mount({rows:[],events:[]}).fields;
  assert.match(empty.history.innerHTML,/無法證明零配息/);
  assert.match(empty.period.innerHTML,/沒有逐日收盤資料/);
  const rejected = mount({rows:days,events:[{...event,source:'data:text/plain,test'}]}).fields;
  assert.match(rejected.history.innerHTML,/暫停試算/);
  assert.doesNotMatch(rejected.period.innerHTML,/5.00%/);
});
