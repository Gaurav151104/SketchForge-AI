const assert = require('node:assert/strict');
const fs = require('node:fs/promises');

require('./browser.cjs')(async (page, visit) => {
  const click = selector => page.click(selector);
  const image = (selector='#canvas') => page.$eval(selector, c => c.toDataURL());
  const png = async (button, width, height) => {
    const next = page.waitForEvent('download');
    await click(button);
    const bytes = await fs.readFile(await (await next).path());
    assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)], [width,height]);
    return 'data:image/png;base64,' + bytes.toString('base64');
  };
  const same = async expected => assert.ok(await image() === expected, 'Unexpected canvas mutation');
  const time = async (label, action) => {
    const start = performance.now();
    await action();
    console.log(label, Math.round(performance.now()-start), 'ms');
  };
  await visit('studio.html?new');
  await page.waitForSelector('#examples button');
  assert.ok(await page.isDisabled('#generate'));
  await click('#sample');
  await page.waitForSelector('#generate:enabled');
  const original = await image();
  await click('#generate');
  assert.match(await page.innerText('#gen-source'), /no AI/i);
  const demo = async () => {
    await click('#gen-start');
    await page.waitForSelector('#gen-accept:visible');
  };
  await time('Lamp demo', demo);
  const preview = await image('#gen-image');
  assert.ok(preview !== original);
  await same(original);
  await click('#gen-before');
  assert.ok(await image('#gen-image') === original);
  await click('#gen-discard');
  await same(original);
  await demo();
  await click('#gen-accept');
  await page.waitForSelector('#gen-dialog',{state:'hidden'});
  await same(preview);
  await click('#undo');
  await same(original);
  await click('#redo');
  await same(preview);
  await click('#undo');
  await click('[data-panel=finish]');
  await time('Material Lab', async () => {
    await click('#open-lab');
    await page.waitForSelector('[data-apply]:enabled');
  });
  assert.equal(await page.locator('[data-key]').count(),10);
  await page.locator('[data-key]').last().click();
  await page.waitForSelector('[data-apply]:enabled');
  await click('[data-before]');
  assert.equal(await page.getAttribute('[data-before]','aria-pressed'),'true');
  await click('[data-before]');
  const finish = await png('[data-export]',1200,800);
  assert.ok(finish !== original);
  await click('#material-lab summary');
  await page.evaluate(() => {
    window.sheetTasks = [];
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.sheetTasks.push(entry.duration);
    }).observe({type:'longtask'});
  });
  await time('Sheet download', () => png('[data-sheet]',2000,1414));
  console.log('Longest main thread task during sheet export (ms)',
    await page.evaluate(() => Math.max(0,...window.sheetTasks)));
  await same(original);
  await click('[data-apply]');
  await page.waitForSelector('#material-lab',{state:'hidden'});
  await same(finish);
  await click('#undo');
  await same(original);
  await visit('studio.html?study=0');
  await page.waitForSelector('#generate:enabled');
  const box = await page.locator('#canvas').boundingBox();
  await page.mouse.click(box.x+box.width*0.794,box.y+box.height*0.44);
  assert.ok(await page.isEnabled('#mask-png'));
  await click('#generate');
  await page.selectOption('#gen-mode','server');
  await page.fill('#gen-prompt','   ');
  await click('#gen-start');
  assert.match(await page.innerText('#gen-state'),/prompt/i);
  await page.selectOption('#gen-mode','demo');
  await demo();
  const counts = await page.evaluate(() => {
    function pixels(id) {
      return document.getElementById(id).getContext('2d').getImageData(0,0,1200,800).data;
    }
    const a = pixels('canvas'), b = pixels('gen-image'), mask = pixels('mask');
    let edited = 0, leaked = 0;
    for (let i=0; i<a.length; i+=4) {
      if (a[i]!==b[i] || a[i+1]!==b[i+1] || a[i+2]!==b[i+2] || a[i+3]!==b[i+3]) {
        if (mask[i+3]) edited++;
        else leaked++;
      }
    }
    return {edited,leaked};
  });
  console.log('Aero Runner preview',counts);
  assert.ok(counts.edited>0);
  assert.equal(counts.leaked,0);
  await time('Inspector sample', async () => {
    await visit('sketch-inspector.html');
    await page.waitForSelector('#accept:enabled');
  });
  await page.setInputFiles('#file',{ name:'bad.png', mimeType:'image/png', buffer:Buffer.from('bad') });
  await page.getByText(/Cannot open/).waitFor();
  assert.ok(await page.isDisabled('#save'));
  console.log('Passed demo, material export, apply, history and invalid import');
});
