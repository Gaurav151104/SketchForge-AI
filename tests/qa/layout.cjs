const assert = require('node:assert/strict');

require('./browser.cjs')(async (page, visit) => {
  const problems = new Set();
  async function scan(label) {
    for (const [width,height] of [[320,568],[390,844],[844,390],[768,1024],[1366,768]]) {
      await page.setViewportSize({width,height});
      const issues = await page.evaluate(() => {
        const failures = [];
        const dialog = document.querySelector('dialog[open]');
        if (document.documentElement.scrollWidth > innerWidth+1) failures.push('page overflow '+document.documentElement.scrollWidth);
        if (dialog && dialog.scrollWidth > dialog.clientWidth+1) failures.push('dialog overflow');
        const root = dialog || document;
        for (const control of root.querySelectorAll('button,input,select,textarea')) {
          if (!control.checkVisibility()) continue;
          if (!(control.labels?.length || control.innerText?.trim() || control.title ||
            control.getAttribute('aria-label') || control.getAttribute('aria-labelledby'))) {
            failures.push('unnamed ' + (control.id || control.outerHTML.slice(0,60)));
          }
        }
        return failures;
      });
      for (const issue of issues) problems.add(label+' '+width+' '+issue);
    }
  }
  await visit('index.html');
  await scan('Home');
  await visit('sketch-inspector.html');
  await page.waitForSelector('#accept:enabled');
  await scan('Inspector');
  await visit('studio.html?new');
  await page.waitForSelector('#examples button');
  await scan('Editor');
  await page.setViewportSize({width:390,height:844});
  await page.tap('#sample');
  await page.tap('#generate');
  await scan('Generate');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#gen-dialog',{state:'hidden'});
  await page.click('[data-panel=finish]');
  await page.click('#open-lab');
  await page.waitForSelector('[data-apply]:enabled');
  await scan('Material Lab');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#material-lab',{state:'hidden'});
  await page.click('#recent');
  await scan('Projects');
  await page.keyboard.press('Escape');
  for (const [button,id] of [['keys','shortcuts'],['versions','timeline']]) {
    await page.click('#'+button);
    const dialog = page.locator('#'+id+'[open]');
    await dialog.waitFor();
    if (!await page.getByRole('dialog',{name:/\S/}).count()) problems.add(id+' dialog has no accessible name');
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
  }
  console.log([...problems]);
  assert.equal(problems.size,0);
});
