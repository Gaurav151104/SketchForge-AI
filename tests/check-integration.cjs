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
    // Selection coverage follows the binary mask through every kind of change.
    const total=1200*800;
    const coverage=async()=>{
      const num=async id=>Number((await page.textContent(id)).replace(/,/g,''));
      return {label:await page.textContent('#coverage-percent'),selected:await num('#coverage-selected'),protected:await num('#coverage-protected')};
    };
    await page.click('[data-panel="selection"]');
    assert.ok(await page.locator('#coverage .coverage-bar').isVisible());
    if (await page.isEnabled('#clear')) await page.click('#clear');
    assert.deepEqual(await coverage(),{label:'0%',selected:0,protected:total});
    await draw('mask');
    const drawn=await coverage();
    assert.ok(drawn.selected>0 && drawn.selected+drawn.protected===total);
    assert.equal(drawn.label,(100*drawn.selected/total).toFixed(1)+'%');
    const bar=await page.locator('#coverage-fill').evaluate(e=>e.getBoundingClientRect().width/e.parentElement.getBoundingClientRect().width);
    assert.ok(Math.abs(bar-drawn.selected/total)<0.01,'bar width matches coverage');
    await page.click('#invert');
    const inverted=await coverage();
    assert.deepEqual([inverted.selected,inverted.protected],[drawn.protected,drawn.selected]);
    await page.click('#undo');
    assert.deepEqual(await coverage(),drawn);
    await page.click('#redo');
    assert.deepEqual(await coverage(),inverted);
    await page.click('#undo');
    await page.click('#save-part');
    await page.click('#naming button[type=submit], #naming form button:not(#cancel-name)');
    await page.click('#clear');
    assert.equal((await coverage()).selected,0);
    await page.locator('#parts button').first().click();
    assert.deepEqual(await coverage(),drawn,'a saved mask restores its coverage');
    await page.setViewportSize({width:320,height:640});
    const overflow=await page.locator('#coverage').evaluate(e=>e.scrollWidth-e.clientWidth);
    assert.ok(overflow<=0,'coverage fits at 320 px');
    assert.deepEqual(errors,[]);
    console.log('Cleanup, history, generation, discard, masked acceptance and selection coverage passed.');
  } catch (e) {
    console.error(errors, await page.locator('#gen-state,#clean-status,#hint').allTextContents());
    throw e;
  } finally { await browser.close(); }
})();
