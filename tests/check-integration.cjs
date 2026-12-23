// Run with both local servers started and the backend in mock mode.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ?
    { executablePath:process.env.CHROME_PATH } : {channel:'chrome'});
  const page = await browser.newPage();
  const errors = [], jobs = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    if (req.url().endsWith('/api/jobs') && req.method() === 'POST') jobs.push(req.postDataJSON());
  });
  page.setDefaultTimeout(8000);
  try {
    const status = await page.request.get('http://127.0.0.1:8787/api/status');
    assert.equal((await status.json()).provider.name, 'mock');
    await page.goto('http://127.0.0.1:4173/studio.html?new');
    const frame = () => page.locator('#canvas').evaluate(c => c.toDataURL());
    const draw = async tool => {
      await page.click('[data-tool="'+tool+'"]');
      const {x,y,width,height} = await page.locator('#canvas').boundingBox();
      await page.mouse.move(x+width*.32,y+height*.35);
      await page.mouse.down();
      await page.mouse.move(x+width*.63,y+height*.65,{steps:16});
      await page.mouse.up();
    };
    await draw('box');
    const original = await frame();
    await page.click('#inspect');
    await page.waitForSelector('#clean-apply:enabled');
    await page.keyboard.press('Escape');
    assert.equal(await frame(),original);
    await page.click('#inspect');
    await page.click('#clean-apply');
    await page.waitForSelector('#inspect:enabled');
    const cleaned = await frame();
    assert.notEqual(cleaned,original);
    await page.click('#undo');
    assert.equal(await frame(),original);
    await page.click('#redo');
    assert.equal(await frame(),cleaned);
    for (const type of ['generate','edit']) {
      if (type === 'edit') await draw('mask');
      await page.click('#generate');
      await page.selectOption('#gen-mode','server');
      await page.locator('#gen-prompt-wrap details').evaluate(d => d.open = true);
      await page.fill('#gen-seed','0');
      await page.fill('#gen-steps','12');
      assert.equal(await page.getAttribute('#gen-strength','placeholder'), type === 'edit' ? '1.0' : '0.75');
      await page.fill('#gen-strength','0.6');
      await page.click('#gen-start');
      await page.waitForSelector('#gen-accept:visible');
      assert.equal(jobs.at(-1).type,type);
      assert.deepEqual(jobs.at(-1).params,{seed:0,steps:12,strength:0.6});
      assert.equal(await frame(),cleaned);
      if (type === 'generate') {
        await page.click('#gen-discard');
        await page.click('#gen-close');
        assert.equal(await frame(),cleaned);
      } else {
        await page.click('#gen-accept');
        await page.waitForSelector('#gen-dialog',{state:'hidden'});
        assert.notEqual(await frame(),cleaned);
      }
    }
    assert.deepEqual(errors,[]);
    console.log('Cleanup, history, generation, discard and masked acceptance passed.');
  } catch (e) {
    console.error(errors, await page.locator('#gen-state,#clean-status,#hint').allTextContents());
    throw e;
  } finally { await browser.close(); }
})();
