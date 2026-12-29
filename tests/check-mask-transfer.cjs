// Run against the local guest server. Exercise actual user downloads, not internal state.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');

async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  return { name: file.suggestedFilename(), mimeType: 'image/png', buffer: await readFile(await file.path()) };
}

async function upload(page, button, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(button)]);
  await chooser.setFiles(file);
}

async function verifyPixels(page, files) {
  return page.evaluate(async encoded => {
    const [source, mask, mapped, result] = await Promise.all(encoded.map(async data => {
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      const img = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
      if (img.width !== 1200 || img.height !== 800) throw Error('Unexpected PNG dimensions');
      const ctx = new OffscreenCanvas(1200, 800).getContext('2d');
      ctx.drawImage(img, 0, 0);
      img.close();
      return ctx.getImageData(0, 0, 1200, 800).data;
    }));
    let selected = 0, changed = 0;
    for (let i = 0; i < source.length; i += 4) {
      if (mask[i]) selected++;
      let different = false;
      for (let j = i; j < i+4; j++) {
        if (mapped[j] !== result[j]) throw Error('Studio mismatch at byte ' + j);
        if (source[j] !== result[j]) different = true;
      }
      if (different && !mask[i]) throw Error('Protected pixel changed at ' + i/4);
      if (different) changed++;
    }
    return {selected, changed, protected: 960000 - selected};
  }, files.map(file => file.buffer.toString('base64')));
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ?
    { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  try {
    const context = await browser.newContext({ viewport: {width:1366, height:920} });
    context.setDefaultTimeout(15000);
    const errors = [];
    context.on('page', page => page.on('pageerror', err => errors.push(err.message)));
    const studio = await context.newPage();
    await studio.goto('http://127.0.0.1:4173/studio.html?study=0');
    await studio.waitForFunction(() => document.querySelector('#name').textContent === 'Aero Runner');
    const exchange = () => studio.click('[data-panel=exchange]');
    const count = async () => Number((await studio.textContent('#coverage-selected')).replace(/,/g,''));
    const open = async path => {
      const [tab] = await Promise.all([context.waitForEvent('page'), studio.click('#exchange a[href="'+path+'"]')]);
      await tab.waitForURL('**/' + path);
      return tab;
    };
    await exchange();
    const source = await download(studio, '#base-png');
    const magic = await open('smart-selection.html');
    await magic.waitForFunction(() => document.querySelector('#name').textContent === 'Aero Runner');
    await magic.setInputFiles('#file', source);
    await magic.waitForFunction(name => document.querySelector('#name').textContent === name, source.name);
    assert.equal(await magic.inputValue('#candidate'), 'classic');
    await magic.check('[value="paint"]');
    await magic.locator('#view').click();
    const mask = await download(magic, '#export');
    await magic.close();

    const mapping = await open('material-mapping.html');
    await mapping.waitForSelector('#export:enabled');
    await upload(mapping, '#open', source);
    await mapping.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Brush over'));
    await upload(mapping, '#mask', mask);
    await mapping.waitForFunction(() => document.querySelector('#status').textContent.includes('1200 × 800'));
    const mapped = await download(mapping, '#export');
    await mapping.close();

    await upload(studio, '#import-mask', mask);
    await studio.waitForFunction(() => document.querySelector('#hint').textContent.startsWith('Mask imported'));
    const selected = await count();
    assert.ok(selected > 0 && selected < 960000);
    await studio.click('#undo');
    assert.equal(await count(), 0);
    await studio.click('#redo');
    assert.equal(await count(), selected);
    await exchange();
    await upload(studio, '#import-mask', source);
    await studio.waitForFunction(() => document.querySelector('#hint').textContent.includes('opaque black and white'));
    assert.equal(await count(), selected);
    await upload(studio, '#import-result', mapped);
    await studio.waitForFunction(() => document.querySelector('#hint').textContent.startsWith('Applied inside'));
    const result = await download(studio, '#export');
    const report = await verifyPixels(studio, [source, mask, mapped, result]);
    assert.equal(report.selected, selected);
    assert.ok(report.changed > 0);
    assert.deepEqual(errors, []);
    console.log('OK local mask round trip, no outside changes', report);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
