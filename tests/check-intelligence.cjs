// Optional browser regression suite using the same local Chrome setup as check-studio.cjs.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');

(async () => {
  const browser = await chromium.launch({ channel:'chrome', args:['--disable-gpu'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error));
    page.setDefaultTimeout(8000);
    const origin = 'http://127.0.0.1:4865';
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const file = path.join(__dirname,'../dist',url.pathname);
      return route.fulfill({ path:file, contentType:file.endsWith('.mjs') ? 'text/javascript' : undefined });
    });
    await page.goto(origin+'/sketch-inspector.html');
    const ready = () => page.waitForSelector('#accept:enabled');
    await ready();
    const count = async id => Number(await page.innerText(id));
    const closed = await count('#closed');
    console.log('Lamp sample', closed, await count('#tips'), await count('#pairs'));
    assert.equal(await count('#pairs'),1);
    assert.ok(await page.isDisabled('#save'));
    for (const width of [320,450,820,1024,1366]) {
      await page.setViewportSize({ width, height:768 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    const snapshot = () => page.locator('#view').evaluate(c => c.toDataURL());
    await page.fill('#split','100');
    const original = await snapshot();
    await page.check('#repair');
    await ready();
    assert.equal(await count('#closed'),closed+1);
    assert.equal(await snapshot(),original);
    await page.fill('#split','0');
    await page.click('#accept');
    await page.check('#crop');
    assert.ok(await page.isDisabled('#save'));
    await page.click('#accept');
    const download = page.waitForEvent('download');
    await page.click('#save');
    const png = await fs.readFile(await (await download).path());
    assert.equal(png.readUInt32BE(16),1200);
    assert.equal(png.readUInt32BE(20),800);
    for (const id of ['ends','regions','gaps']) await page.uncheck('#'+id);
    assert.ok(png.equals(Buffer.from((await snapshot()).split(',')[1],'base64')));
    await page.setInputFiles('#file',{ name:'test.png', mimeType:'image/png', buffer:png });
    await ready();
    assert.ok(await page.isDisabled('#save'));
    assert.ok(!await page.isChecked('#repair'));
    assert.deepEqual(errors,[]);
    console.log('Passed worker, layout, repair, comparison, acceptance, clean PNG and import checks');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
