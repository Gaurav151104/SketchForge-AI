// Run with the local Studio server on 4173. No model or backend required.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ?
    { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto('http://127.0.0.1:4173/material-mapping.html');
    await page.waitForFunction(() => document.querySelectorAll('#swatches button').length === 16);
    for (const width of [320, 768, 1366]) {
      await page.setViewportSize({width, height: 880});
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    for (const button of await page.locator('#swatches button').all()) {
      await button.click();
      await page.waitForSelector('#export:enabled');
      assert.match(await page.textContent('#status'), /1200 × 800.*Worker/);
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
    }
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
    const bytes = await readFile(await download.path());
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200,800]);
    assert.deepEqual(errors, []);
    console.log('OK 16 material worker renders, responsive widths and full PNG');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
