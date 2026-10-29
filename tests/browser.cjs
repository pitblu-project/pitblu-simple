// Development check only; supply PLAYWRIGHT_MODULE if Playwright is installed elsewhere.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || '@playwright/test');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const child = spawn(process.env.PYTHON || 'python', ['tests/preview.py']);
let browser;
(async () => {
  const port = await new Promise((resolve, reject) => {
    child.stdout.once('data', chunk => resolve(Number(chunk.toString().trim())));
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`fixture exited ${code}`)));
  });
  browser = await chromium.launch({headless:true, channel:process.env.BROWSER_CHANNEL || 'msedge'});
  fs.mkdirSync('artifacts', {recursive:true});
  const page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  for (const [name, width, height] of [['desktop',1440,900],['tablet',1024,768],['portrait-tablet',768,1024],['mobile',390,844],['small-mobile',320,640]]) {
    await page.setViewportSize({width,height});
    await page.goto(`http://127.0.0.1:${port}`);
    await page.waitForFunction(() => document.querySelector('output').textContent !== '--.-°C');
    assert.equal(await page.locator('section').count(), 4);
    const result = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > innerWidth,
      scroll: document.documentElement.scrollHeight > innerHeight,
      panels:[...document.querySelectorAll('section')].map(s => {const r=s.getBoundingClientRect();const o=s.querySelector('output');const c=s.querySelector('canvas').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,clipped:o.scrollWidth>o.clientWidth,canvasHeight:c.height}})
    }));
    assert.equal(result.overflow, false, `${name}: horizontal overflow`);
    assert.ok(result.panels.every(p=>!p.clipped && p.canvasHeight>70), `${name}: clipping`);
    if(width>600){assert.equal(result.scroll,false);assert.equal(result.panels[0].y,result.panels[1].y)}
    else assert.ok(result.panels.every(p=>p.x===0));
    await page.screenshot({path:`artifacts/${name}.png`,fullPage:true});
    console.log(name, 'PASS');
  }
  await page.route('**/api/state', route => route.fulfill({json:{status:'LIVE',now:Date.now()/1000,probes:[1,2,3,4].map(probe=>({probe,temperatureC:probe===1?-123.45:probe===2?null:probe*10,history:[]}))}}));
  await page.waitForFunction(()=>document.querySelector('output').textContent==='-123.5°C');
  assert.equal(await page.locator('output').nth(1).textContent(),'--.-°C');
  await page.route('**/api/state', route => route.abort());
  await page.waitForFunction(()=>document.querySelector('#connection').textContent==='OFFLINE' && document.querySelector('output').textContent==='--.-°C');
  await page.unroute('**/api/state');
  await page.waitForFunction(()=>document.querySelector('#connection').textContent==='LIVE');
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('output').textContent!=='--.-°C');
  assert.deepEqual(errors,[]);
  console.log('formatting, missing data, automatic updates, network loss/recovery, reload: PASS');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{if(browser)await browser.close();child.kill()});
