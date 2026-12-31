// Public RSS/Atom subscriptions shared with ETF 議題觀測站. Store references only.
import { readFile, writeFile, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const DAY = 86_400_000;
const taipei = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const query = q => 'https://news.google.com/rss/search?' + new URLSearchParams({
  q, hl: 'zh-TW', gl: 'TW', ceid: 'TW:zh-Hant'
});
export const subscriptions = [
  { name: 'Google 新聞台灣版', channel: 'news', url: query('ETF OR 0050 OR 0056 OR 00878 OR 00919 OR 00918 when:30d') },
  { name: 'Google 新聞台股 ETF', channel: 'news', url: query('台股ETF OR 高股息ETF OR 006208 OR 00935 OR 00961 OR 00905 when:30d') },
  { name: 'Bing 新聞台灣版', channel: 'news', url: 'https://www.bing.com/news/search?q=ETF&format=rss&setlang=zh-tw&cc=tw&mkt=zh-TW' },
  { name: 'PTT Stock 板', channel: 'social', url: 'https://www.ptt.cc/atom/Stock.xml' }
];

// Links are never fetched by the collector. Keep only article hosts, no open redirects.
const publishers = new Set(('money.udn.com udn.com www.ctee.com.tw ctee.com.tw www.chinatimes.com ' +
  'tw.stock.yahoo.com tw.news.yahoo.com news.cnyes.com ec.ltn.com.tw www.moneydj.com ' +
  'www.cna.com.tw www.businesstoday.com.tw www.businessweekly.com.tw www.gvm.com.tw ' +
  'www.mirrormedia.mg www.wealth.com.tw www.smartmonthly.com.tw smart.businessweekly.com.tw ' +
  'www.nownews.com www.setn.com finance.ettoday.net www.ettoday.net news.tvbs.com.tw ' +
  'finance.technews.tw technews.tw www.taiwannews.com.tw www.storm.mg www.cmmedia.com.tw').split(' '));
export function articleUrl(href, channel) {
  try {
    if (typeof href !== 'string' || href.length > 4096 || /[\x00-\x1f\\]/.test(href)) return '';
    const u = new URL(href);
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return '';
    if (channel === 'social') {
      if (u.hostname !== 'www.ptt.cc' || !/^\/bbs\/Stock\/M\.[\w.-]+\.html$/.test(u.pathname)) return '';
      u.search = '';
    } else if (channel === 'news') {
      if (u.hostname === 'news.google.com') {
        if (!/^\/(?:rss\/)?articles\/[\w-]+={0,2}$/.test(u.pathname)) return '';
        u.search = '';
      } else if (!publishers.has(u.hostname) || u.pathname === '/' ||
          /\/(redirect|out|link|url|login)([./]|$)/i.test(u.pathname)) return '';
      for (const key of [...u.searchParams.keys()]) {
        if (/^(utm_.+|fbclid|gclid|from|ref|guccounter|guce_referrer.*)$/i.test(key)) u.searchParams.delete(key);
        else if (/^(url|redirect|returnurl|next|target|dest|destination|goto|continue)$/i.test(key)) return '';
      }
    } else return '';
    u.hash = '';
    return u.href;
  } catch { return ''; }
}

function text(value) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|gt|lt|nbsp);/gi, (_, entity) => {
      const s = entity.toLowerCase();
      if (s[0] !== '#') return {amp:'&',quot:'"',apos:"'",gt:'>',lt:'<',nbsp:' '}[s];
      const n = s[1] === 'x' ? parseInt(s.slice(2),16) : Number(s.slice(1));
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    }).replace(/\s+/g, ' ').trim();
}
function field(block, tag) {
  return text(block.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'))?.[1] || '');
}
function link(block, social) {
  if (social) {
    const tag = (block.match(/<link\b[^>]*>/gi) || []).find(x =>
      !/\brel\s*=/i.test(x) || /\brel\s*=\s*["']alternate["']/i.test(x));
    return text(tag?.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] || '');
  }
  const href = field(block, 'link');
  if (/^https:\/\/www\.bing\.com\/news\/apiclick\.aspx\?/i.test(href)) {
    return new URL(href).searchParams.get('url');
  }
  return href;
}
function eligible(title, channel, codes) {
  const s = title.normalize('NFKC').toUpperCase();
  if (channel === 'social' && (/^\s*(RE|FWD?|轉錄)\s*:/.test(s) ||
      /\[\s*(新聞|公告|情報|轉錄|轉貼|快訊|記者會)\s*\]/.test(s))) return false;
  const matches = [...s.matchAll(/(?<![A-Z0-9])(00\d{2,4}[A-Z]?)(?![A-Z0-9])/g)];
  if (matches.some(m => codes.has(m[1]))) return true;
  if (!/(ETF|指數股票型基金)/.test(s)) return false;
  if (/(台股|臺股|[臺台]灣50|[臺台]灣大盤|[臺台]灣加權)/.test(s)) return true;
  if (matches.length || /海外|美股|日股|港股|陸股|日本|歐洲|印度|中國股|A股|比特幣|以太幣|虛擬幣|美債|公債|債券|投等債|正二|反向|黃金|原油|那斯達克|S&P|標普|費半|道瓊|槓桿/.test(s)) return false;
  return /台積電|聯發科|鴻海|國泰永續高股息|元大高股息|[臺台]灣高息|[臺台]灣科技|台灣半導體/.test(s);
}

export function parseFeed(xml, feed, now, codes) {
  const social = feed.channel === 'social';
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || !(social ? /<feed\b[\s\S]*<\/feed\s*>/i : /<rss\b[\s\S]*<\/rss\s*>/i).test(xml))
    throw Error('無法辨識來源格式');
  const pattern = social ? /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi : /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let usable = 0;
  const out = [];
  for (const [, body] of xml.matchAll(pattern)) {
    let title = field(body, 'title');
    const source = social ? feed.name : field(body, 'source') || field(body, 'News:Source');
    const raw = field(body, social ? 'published' : 'pubDate');
    if (!/(?:GMT|UTC|Z|[+-]\d\d:?\d\d)$/i.test(raw)) continue;
    const stamp = Date.parse(raw);
    if (!Number.isFinite(stamp) || stamp > now || !title || !source) continue;
    const href = link(body, social);
    if (!href) continue;
    usable++;
    if (!social && title.endsWith(' - ' + source)) title = title.slice(0, -source.length-3).trim();
    const url = articleUrl(href, feed.channel);
    if (url && eligible(title, feed.channel, codes)) out.push({title, url, date:taipei(stamp), source, channel:feed.channel});
  }
  if (!usable) throw Error('沒有可解析的日期與原文連結');
  return out;
}

// Deduplicate within each channel so a social discussion is never counted as reporting.
function combine(items, now) {
  const today = taipei(now), first = taipei(now - 89*DAY);
  const rows = [];
  for (const r of items) {
    if (!r || typeof r.title !== 'string' || !r.title.trim() || r.title.length > 320 ||
        typeof r.source !== 'string' || !r.source.trim() || r.source.length > 100 ||
        /[<>\x00-\x1f\u202a-\u202e]/.test(r.title+r.source) || !/^\d{4}-\d\d-\d\d$/.test(r.date) ||
        r.date < first || r.date > today || !Number.isFinite(Date.parse(r.date)) ||
        new Date(r.date).toISOString().slice(0,10) !== r.date) continue;
    const url = articleUrl(r.url, r.channel);
    if (url) rows.push({title:r.title.trim(),url,date:r.date,source:r.source.trim(),channel:r.channel});
  }
  rows.sort((a,b)=>a.date.localeCompare(b.date) || Number(a.url.startsWith('https://news.google.com/'))-Number(b.url.startsWith('https://news.google.com/')));
  const urls = new Set(), titles = new Map(), result = [];
  for (const r of rows) {
    if (urls.has(r.url)) continue;
    urls.add(r.url);
    const key = r.channel + ':' + r.title.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
    const time = Date.parse(r.date);
    if (time - (titles.get(key) ?? -Infinity) <= 3*DAY) continue;
    titles.set(key,time);
    result.push(r);
  }
  return result.reverse();
}

async function download(feed, request) {
  const res = await request(feed.url, {redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{Accept:'application/rss+xml, application/atom+xml, application/xml, text/xml', 'User-Agent':'ETF-Issue-Radar/1.0 (public feed reader)'}});
  const max = 2_500_000;
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > max) throw Error('來源讀取失敗');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw Error('來源過大');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}

export async function collect(previous, codes, now=Date.now(), request=fetch) {
  if (!Array.isArray(previous.items) || !codes.size) throw Error('缺少既有索引或 ETF 清單');
  const results = await Promise.all(subscriptions.map(async feed=>{
    try {
      const items = combine(parseFeed(await download(feed,request),feed,now,codes),now);
      return {items, status:{name:feed.name,ok:true,count:items.length}};
    } catch {
      return {items:[],status:{name:feed.name,ok:false,count:0}};
    }
  }));
  const items = combine([...previous.items,...results.flatMap(r=>r.items)],now);
  const feeds = results.map(r=>r.status);
  const asOf = feeds.some(f=>f.ok) ? taipei(now) : previous.asOf || taipei(now);
  return {asOf,generatedAt:new Date(now).toISOString(),items,feeds};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = new URL('../data/radar.json',import.meta.url);
  const tmp = new URL('../data/radar.json.tmp',import.meta.url);
  const snapshot = JSON.parse(await readFile(new URL('../data/snapshot.json',import.meta.url),'utf8'));
  let previous = {items:[]};
  try { previous = JSON.parse(await readFile(path,'utf8')); }
  catch(e) { if (e.code !== 'ENOENT') throw e; }
  const result = await collect(previous, new Set(Object.keys(snapshot.funds)));
  await writeFile(tmp, JSON.stringify(result,null,2)+'\n');
  await rename(tmp,path);
  console.log('ETF radar', result.asOf, result.items.length, 'items', JSON.stringify(result.feeds));
  if (!result.items.length || result.feeds.some(f=>!f.ok)) console.warn('::warning::議題樣本來源不全，請核對來源狀態及原文日期');
}
