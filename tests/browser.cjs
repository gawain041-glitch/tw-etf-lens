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
    await page.locator('button[data-view="radar"]').click();
    await page.locator('#rd-group').waitFor();
    const mentionButton=page.locator('[data-act="mentioned"]');
    if(await mentionButton.count()){
     await mentionButton.click();
     assert.equal(await page.inputValue('#rd-group'),'custom');
    }
    await page.locator('[data-period="custom"]').click();
    await page.locator('[data-period="7"]').click();
    await page.locator('[data-topic="yield"]').click();
    await page.selectOption('#rd-focus','00961');
    await page.selectOption('#rd-vs','0056');
    await page.locator('#rd-x-table').waitFor();
    await page.locator('[data-xsort="duration"]').click();
    if(index.latest==='2026-12-31'){
      await page.selectOption('#rd-x-base','2026-12-15');
      const metrics=page.locator('[data-perf="00961"] [data-metric] strong');
      assert.deepEqual(await metrics.allTextContents(),['+9.93%','+10.50%','0.06 元','0.53%']);
      for(const metric of ['total','price','yieldPct','cash']){
        await page.locator('[data-perfsort="'+metric+'"]').click();
        assert.equal(await page.locator('#rd-perf-table th[aria-sort="descending"]').count(),1);
      }
      console.log('Performance',width,(await metrics.allTextContents()).join(' '));
      assert.match(await page.innerText('[data-cross="00961"]'),/第 1 日/);
      assert.match(await page.innerText('[data-cross="00961"]'),/10\.46%/);
      await page.locator('[data-xspan="5"]').click();
      assert.match(await page.innerText('#rd-x-period'),/2026-12-23/);
    }
    await page.locator('[data-xspan="10"]').click();
    console.log('Radar high dividend',width,await page.innerText('#rd-editor'));
    assert((await page.innerText('#rd-editor')).includes('00961'));
    if(index.latest==='2026-12-30')assert((await page.innerText('#rd-editor')).includes('30.40%'));
    await page.selectOption('#rd-stock','2330');
    await page.locator('[data-sort="exposure"]').click();
    await page.locator('[data-act="edit"]').click();
    await page.fill('#rd-ids','00905, 00912,00938,009803');
    await page.locator('[data-act="save"]').click();
    await page.fill('#rd-ids','0050,0056');
    await page.locator('[data-act="recall"]').click();
    assert((await page.inputValue('#rd-ids')).includes('009803'));
    await page.locator('[data-act="clear"]').click();
    await page.locator('[data-act="apply"]').click();
    await page.selectOption('#rd-focus','00905');
    await page.selectOption('#rd-vs','00912');
    assert((await page.innerText('#rd-editor')).includes('00912'));
    for(const act of ['csv','brief']){
      const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#rd-tools [data-act="'+act+'"]').click()]);
      const body=require('node:fs').readFileSync(await download.path(),'utf8');
      assert(body.includes('00905')&&body.includes('00912')&&body.includes('data/history/'));
      for(const label of ['含息報酬','受益人','peer-prices.json'])assert(body.includes(label),act+' 缺少 '+label);
      if(index.latest==='2026-12-31')assert(body.includes('-96')&&body.includes('2026-12-24'));
    }
    await page.locator('[data-period="30"]').click();
    await page.selectOption('#rd-channel','social');
    await page.fill('#rd-word','不存在的新聞標題');
    assert((await page.innerText('#rd-theme')).includes('沒有符合'));
    await page.goto(base+'?view=radar&topic=factor&focus=00905&vs=00912#rd-cross');
    await page.locator('#rd-editor').waitFor();
    assert.equal(await page.inputValue('#rd-focus'),'00905');
    assert.equal(await page.inputValue('#rd-vs'),'00912');
    await page.locator('#rd-x-table').waitFor();
    if(index.latest==='2026-12-31'){
      assert.match(await page.innerText('[data-cross="00905"]'),/4\.40%/);
      assert.match(await page.innerText('[data-cross="00912"]'),/\+8 人/);
      console.log('Cross comparison',width,await page.innerText('#rd-x-period'),await page.innerText('.xc-diff'));
      await page.selectOption('#rd-day','2026-12-24');
      assert(!(await page.innerText('#rd-x-period')).includes('2026-12-31'));
    }
    console.log('Radar factor',width,await page.innerText('#rd-editor'));
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert(overflow<=1,'Unexpected page overflow '+overflow);
    await page.goto(base+'?view=universe&d='+index.dates[1].date+'#issuerShareHeading');
    await page.locator('#issuerSummaryBody tr').first().waitFor();
    assert((await page.innerText('#issuerShareMeta')).includes(index.dates[1].date));
    await page.click('#reloadSnapshotBtn');
    await page.waitForFunction(d=>document.getElementById('issuerShareMeta').textContent.includes(d),index.latest);
    const observed=await page.innerText('#issuerShareMeta');
    assert(observed.includes('快照估算'));
    await page.click('#issuerOfficialMode');
    const announced=await page.innerText('#issuerShareMeta');
    assert(announced.includes('投信公告'));
    if(index.latest==='2026-12-31'){
      assert(observed.includes('可用 89 檔')&&announced.includes('可用 23 檔'));
      assert.equal(await page.locator('#issuerSummaryBody tr').count(),22);
      await page.click('#issuerEvidence summary');
      const ft=page.locator('[data-issuer-code="00961"]');
      assert.match(await ft.innerText(),/-1,500,000/);
      assert.match(await ft.innerText(),/-4,500,000/);
      assert.match(await ft.locator('a').getAttribute('href'),/shares\/162\?date=20261231/);
      await page.click('#issuerEvidence summary');
      for(const [n,first] of [[7,'2026-12-24'],[30,'2026-12-01'],[90,'2026-10-02']]){
        await page.click('#issuerDays'+n);
        const label=await page.innerText('#issuerRangeLabel');
        assert(label.includes(first)&&label.includes('2026-12-31'),label);
        const row=await page.innerText('[data-select-issuer="富蘭克林華美投信"]');
        assert.match(row,/區間可比 2 檔/);
        console.log('Issuer period',width,label,row.split('\n').join(' '));
      }
      await page.click('#issuerSnapshotMode');
      assert.match(await page.innerText('#issuerRangeLabel'),/未滿 90 天/);
      await page.click('#issuerFullPeriod');
      assert.match(await page.innerText('#issuerRangeLabel'),/2026-10-02/);
      await page.click('#issuerDays1');
    }
    await page.click('#issuerSnapshotMode');
    if(index.latest==='2026-12-31')assert((await page.innerText('#issuerSummaryBody')).includes('0.233%'));
    assert.equal(await page.innerText('#issuerShareMeta'),observed);
    console.log('Issuer modes',width,observed,announced);
    await page.goto(base+'?view=universe&mode=official&days=90#issuerShareHeading');
    await page.locator('#issuerSummaryBody tr').first().waitFor();
    assert.equal(await page.locator('#issuerOfficialMode').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#issuerDays90').getAttribute('aria-pressed'),'true');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth<=1),'issuer page overflow');
    assert.deepEqual(errors,[]);
    console.log('Six views, fund search, radar controls and exports OK',width);
   } catch(e) {
    console.error('Loading:',await page.locator('#fr-loading').textContent({timeout:1500}).catch(()=>''),errors);
    throw e;
   } finally { await page.close(); }
  }
 } finally {await browser.close()}
})().catch(err=>{ console.error(err); process.exitCode=1 });
