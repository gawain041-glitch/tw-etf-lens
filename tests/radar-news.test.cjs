'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = import('../scripts/radar-news.mjs');
const now = Date.parse('2026-12-31T01:00:00Z');
const codes = new Set(['0050','00961','00905','00982A']);
const article = (id,title,date='Wed, 30 Dec 2026 16:05:00 GMT',url='https://news.google.com/rss/articles/'+id+'?oc=5')=>
  '<item><title><![CDATA['+title+' - 甲報]]></title><source url="https://udn.com">甲報</source><link>'+url+'</link><pubDate>'+date+'</pubDate></item>';
const rss = (...rows)=>'<rss version="2.0"><channel>'+rows.join('')+'</channel></rss>';
const post = (n,title)=>'<entry><title>'+title+'</title><link rel="alternate" href="https://www.ptt.cc/bbs/Stock/M.'+n+'.ABF.html"/><published>2026-12-30T22:00:00+08:00</published></entry>';
const atom = (...rows)=>'<feed>'+rows.join('')+'</feed>';
const prior = {title:'00905 受益人變化',date:'2026-12-30',source:'甲報',channel:'news',url:'https://udn.com/news/story/1/2'};

test('標題辨認台股、去除媒體尾碼，日期採台北且排除未來',async()=>{
  const {parseFeed,subscriptions}=await lib;
  const rows = parseFeed(rss(article('a','00961 與 0050'),article('b','美股 ETF 漲幅'),
    article('c','00679B 美債 ETF'),article('d','台股ETF 早報','Thu, 31 Dec 2026 01:01:00 GMT'),
    article('e','無代號台股 ETF'),article('f','主動式 00982A 選股'),article('g','ETF 100500 元')),
    subscriptions[0],now,codes);
  assert.deepEqual(rows.map(x=>x.title),['00961 與 0050','無代號台股 ETF','主動式 00982A 選股']);
  assert.deepEqual(rows[0],{title:'00961 與 0050',date:'2026-12-31',url:'https://news.google.com/rss/articles/a',source:'甲報',channel:'news'});
});

test('拒絕非白名單、危險連結和站外導向，Bing 還原媒體網址',async()=>{
  const {articleUrl,parseFeed,subscriptions}=await lib;
  for (const href of ['http://udn.com/test','file:///1','javascript:alert(1)','https://www.ptt.cc/bbs/Stock/M.35.html',
    'https://udn.com.evil.invalid/story','https://a@udn.com/test','https://udn.com/redirect',
    'https://udn.com:8000/test','https://127.0.0.1/','https://news.google.com/url?url=https://other.invalid','https://udn.com/a?next=https://evil.invalid']) {
    assert.equal(articleUrl(href,'news'),'',href);
  }
  const bing='https://www.bing.com/news/apiclick.aspx?url='+encodeURIComponent(prior.url+'?utm_source=bing#abc');
  const [row]=parseFeed(rss(article('x','00961 公告',undefined,bing).replaceAll('source','News:Source')),
    subscriptions[2],now,codes);
  assert.equal(row.url,prior.url);
  assert.equal(articleUrl('https://www.ptt.cc/bbs/Other/M.20.html','social'),'');
});

test('PTT 僅採原發討論，連結和社群原始來源均留存',async()=>{
  const {parseFeed,subscriptions}=await lib;
  const rows=parseFeed(atom(post(1,'[請益] 0050、00961'),post(2,'Re: 0050'),post(3,'[新聞] 台股 ETF'),
    post(4,'Fw: 00905'),post(5,'[公告] 0050'),post(6,'[情報] 台股ETF')),subscriptions.at(-1),now,codes);
  assert.deepEqual(rows,[{title:'[請益] 0050、00961',date:'2026-12-30',url:'https://www.ptt.cc/bbs/Stock/M.1.ABF.html',source:'PTT Stock 板',channel:'social'}]);
});

test('同一標題三日內或同網址只計一次，未成功來源不阻礙其他來源',async()=>{
  const {collect}=await lib;
  const items = [prior,{...prior,title:'00961 比較',date:'2026-12-28',url:prior.url+'a'},
    {...prior,title:'00961 比較',date:'2026-12-27',url:prior.url+'b'}];
  const feed=rss(article('f','00961 比較'),article('g','00905 受益人變化'),
    article('a','00905 新標題',undefined,prior.url+'?utm_source=home'));
  const result=await collect({items},codes,now,async url=>new Response(url.includes('google')?feed:'bad xml'));
  assert.deepEqual(result.items.map(x=>x.date),['2026-12-31','2026-12-30','2026-12-27']);
  assert.equal(result.items[1].url,prior.url);
  assert.deepEqual(result.feeds.map(x=>[x.ok,x.count]),[[true,3],[true,3],[false,0],[false,0]]);
  assert.equal(result.asOf,'2026-12-31');
  assert.equal(result.generatedAt,new Date(now).toISOString());
});

test('全數中斷保留 90 個日曆日內資料，不將舊資料日期標成今日',async()=>{
  const {collect}=await lib;
  const previous={asOf:'2026-12-30',items:[prior,{...prior,date:'2026-10-03',url:prior.url+'a'},
    {...prior,date:'2026-10-02',url:prior.url+'b'},{...prior,date:'2027-01-01',url:prior.url+'c'},
    {...prior,title:'<script>0050',url:prior.url+'d'},{...prior,url:'javascript:alert(1)'}]};
  const result=await collect(previous,codes,now,async()=>{throw Error('offline')});
  assert.equal(result.asOf,previous.asOf);
  assert.deepEqual(result.items.map(r=>r.date),['2026-12-30','2026-10-03']);
  assert(result.feeds.every(f=>!f.ok&&f.count===0));
});
