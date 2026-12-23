// Uses the same playwright-core installation and Chrome as scripts/check-studio.cjs.
const { chromium } = require('playwright-core');
const path = require('node:path');
const assert = require('node:assert/strict');

async function run(check) {
  const browser = await chromium.launch({ channel:'chrome', args:['--disable-gpu'] });
  try {
    const origin = 'http://127.0.0.1:4173';
    const page = await browser.newPage({ hasTouch:true, viewport:{ width:1366, height:768 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        errors.push('Unexpected request to ' + url.origin);
        return route.abort();
      }
      return route.fulfill({
        path:path.join(__dirname,'../../dist',url.pathname),
        contentType:url.pathname.endsWith('.mjs') ? 'text/javascript' : undefined
      });
    });
    console.log('Chrome', browser.version());
    await check(page, async file => {
      await page.goto(origin + '/' + file);
      await page.evaluate(() => document.fonts.ready);
    });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}

module.exports = check => run(check).catch(e => { console.error(e); process.exitCode = 1; });
