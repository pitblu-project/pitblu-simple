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
    assert.equal(await page.title(), 'PITBLU SIMPLE DASHBOARD');
    assert.equal(await page.locator('h1').textContent(), 'PITBLU SIMPLE DASHBOARD');
    assert.equal(await page.getByAltText('Pitblu', {exact:true}).evaluate(image => image.complete && image.naturalWidth > 0), true);
    const header = await page.evaluate(() => {
      const logo = document.querySelector('.brand-logo').getBoundingClientRect();
      const title = document.querySelector('h1').getBoundingClientRect();
      const status = document.querySelector('#connection').getBoundingClientRect();
      return logo.right <= title.left && title.right <= status.left;
    });
    assert.equal(header, true, `${name}: header overlap`);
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
  const axes = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:600px;height:200px'; document.body.append(canvas);
    const context = canvas.getContext('2d');
    let labels = [];
    const fillText = context.fillText.bind(context);
    context.fillText = (text, ...args) => { labels.push(text); fillText(text, ...args); };
    const now = new Date(2026, 9, 30, 12, 7, 23).getTime() / 1000;
    const capture = (points, time = now) => { labels = []; chart(canvas, points, time); return [...labels]; };
    const result = {
      empty:capture([]),
      normal:capture([[now - 4, 25.4], [now, 26]]),
      later:capture([[now - 4, 25.4], [now, 26]], now + 60),
      zero:capture([[now, 0]]),
      negative:capture([[now, -5]]),
      hot:capture([[now, 300]])
    };
    canvas.remove(); return result;
  });
  for (const labels of Object.values(axes)) {
    assert.equal(labels[0], '0.0', 'Temperature axis starts at zero');
    assert.ok(labels.slice(0,3).every(text=>Number(text)>=0), 'No negative temperature ticks');
    assert.ok(labels.slice(3).every(text=>['00','15','30','45'].includes(text.split(':')[1])), 'Clock ticks on quarter hours');
  }
  assert.deepEqual(axes.normal.slice(3), ['11:15','11:30','11:45','12:00']);
  assert.deepEqual(axes.later.slice(3), axes.normal.slice(3), 'Clock tick values stay fixed as the window rolls');
  assert.ok(Number(axes.normal[2]) > 26 && Number(axes.hot[2]) > 300, 'Auto range retains headroom');
  console.log('zero baseline, nonnegative axes, padded upper range, fixed clock intervals: PASS');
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
  const other = await browser.newPage();
  await other.goto(`http://127.0.0.1:${port}`);
  await page.getByRole('button',{name:'Rename probe 01',exact:true}).click();
  const editor = page.getByRole('textbox',{name:'Probe 01 name',exact:true});
  await editor.fill('Brisket <test>'); await editor.press('Enter');
  await other.waitForFunction(()=>document.querySelector('.probe-name').textContent==='Brisket <test>');
  assert.equal(await other.locator('h2 test').count(),0);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('.probe-name').textContent==='Brisket <test>');
  await page.getByRole('button',{name:'Rename probe 01',exact:true}).click();
  await editor.fill('Cancelled'); await editor.press('Escape');
  assert.equal(await page.locator('.probe-name').first().textContent(),'Brisket <test>');
  await page.getByRole('button',{name:'Rename probe 01',exact:true}).click();
  await editor.fill('X'.repeat(40)); await editor.press('Tab');
  await other.waitForFunction(()=>document.querySelector('.probe-name').textContent==='X'.repeat(40));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.getByRole('button',{name:'Rename probe 01',exact:true}).click();
  await page.route('**/api/probes/1/name',route=>route.fulfill({status:503,json:{error:'Could not save'}}));
  await editor.fill('Failed save'); await editor.press('Enter');
  await page.waitForFunction(()=>document.querySelector('.name-error').textContent==='Could not save');
  assert.equal(await editor.isVisible(),true);
  await page.unroute('**/api/probes/1/name');
  await editor.fill(''); await editor.press('Enter');
  await other.waitForFunction(()=>document.querySelector('.probe-name').textContent==='PROBE 01');
  await other.close();
  assert.deepEqual(errors,[]);
  console.log('shared names, reload, cancel, blur save, long name, failed save, reset: PASS');
  console.log('formatting, missing data, automatic updates, network loss/recovery, reload: PASS');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{if(browser)await browser.close();child.kill()});
