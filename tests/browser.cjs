'use strict';
const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');
const index = require('../data/history/index.json');
const report = require('../data/snapshot.json');
const base = process.env.SITE_URL || 'http://127.0.0.1:8765/';
(async()=>{
 const browser = await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true});
 try {
  for (const width of [1280,390]) {
   const page = await browser.newPage({viewport:{width,height:850}});
   const errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   page.on('response',r=>{if(r.url().startsWith(base)&&r.status()>=400&&!r.url().includes('favicon'))errors.push([r.status(),r.url()])});
   page.setDefaultTimeout(15000);
   try {
    await page.goto(base,{waitUntil:'domcontentloaded'});
    await page.locator('#fr-panel').waitFor({state:'visible'});
    const text = await page.innerText('#fr-asof');
    assert(text.includes(index.latest),text);
    if (report.quality.status==='partial') assert(await page.locator('#fr-asof.fr-stale').count(),text);
    const verified=await page.innerText('#fr-fraction');
    await page.locator('#fr-mode').selectOption('snapshot');
    const estimates=await page.innerText('#fr-fraction');
    console.log('ETF LENS',width,text,verified,estimates);
    await page.locator('#fr-complete').uncheck();
    await page.fill('#fr-q','00919');
    await page.locator('#fr-table [data-code="00919"]').click();
    assert((await page.innerText('#fr-detail')).includes('00919'));
    for(const view of ['payout','portfolio','lookup','universe','flows']){
     await page.locator('button[data-view="'+view+'"]').click();
     await page.locator('#view-'+view).waitFor({state:'visible'});
     if(view==='payout')assert((await page.innerText('#fr-payouts')).length>40);
     if(view==='universe' && index.latest==='2026-12-23'){
      const note=await page.innerText('#universeMeta');
      assert(/規模日期已核 [1-9]/.test(note),note);
      console.log('Issuer evidence on comparison page',note);
     }
    }
    assert.deepEqual(errors,[]);
    console.log('Five views, fund search and detail OK',width);
   } catch(e) {
    console.error('Loading:',await page.locator('#fr-loading').textContent({timeout:1500}).catch(()=>''),errors);
    throw e;
   } finally { await page.close(); }
  }
 } finally {await browser.close()}
})().catch(err=>{ console.error(err); process.exitCode=1 });
