const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
// Fulfill static assets directly from this checkout. No server or provider is needed.
const port = 4865;
const url = 'http://127.0.0.1:' + port + '/studio.html';

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-gpu'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', (e) => {
      console.log(e);
      errors.push(e);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text());
    });
    page.setDefaultTimeout(10000);
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== new URL(url).origin) return route.abort();
      const path = require('node:path').join(__dirname, '..', 'dist', u.pathname);
      return route.fulfill({ path, ...(path.endsWith('.mjs') ? { contentType: 'text/javascript' } : {}) });
    });
    await page.goto(url + '?study=0');
    await page.waitForSelector('#examples button');
    await page.waitForFunction(() => !document.querySelector('main').inert);
    await page.setViewportSize({ width: 375, height: 812 });
    const click = (selector) => page.locator(selector).click();
    const wait = () => page.waitForFunction(() => !document.querySelector('main').inert);
    const pixels = (selector) =>
      page.evaluate((s) => {
        const c = document.querySelector(s);
        return Array.from(c.getContext('2d').getImageData(600, 400, 1, 1).data);
      }, selector);
    const name = async (value) => {
      await page.fill('#part-name', value);
      await page.locator('#part-name').press('Enter');
      await wait();
    };
    const getPNG = async (selector) => {
      const down = page.waitForEvent('download');
      await click(selector);
      const d = await down;
      const bytes = await require('node:fs/promises').readFile(await d.path());
      return bytes;
    };
    const runImage = async (s, buffer) => {
      await page.setInputFiles(s, { name: 'concept.png', mimeType: 'image/png', buffer });
      await wait();
    };
    const png = async (w, h, fill) =>
      Buffer.from(
        await page.evaluate(
          ({ w, h, fill }) => {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            ctx.fillStyle = fill;
            ctx.fillRect(0, 0, w, h);
            return c.toDataURL().split(',')[1];
          },
          { w, h, fill },
        ),
        'base64',
      );
    const drag = async (...path) => {
      const { x, y, width, height } = await page.locator('#canvas').boundingBox();
      for (const [i, [a, b]] of path.entries()) {
        await page.mouse.move(x + a * width, y + b * height, { steps: i ? 4 : 1 });
        if (!i) await page.mouse.down();
      }
      await page.mouse.up();
    };
    for (const width of [320, 360, 375, 420, 600, 791, 820, 990, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      const sizes = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.equal(...sizes);
    }
    // Exercise an actual gallery selection and tint before switching projects.
    const box = await page.locator('#canvas').boundingBox();
    await page.mouse.click(box.x + box.width * 0.794, box.y + box.height * 0.44);
    assert.equal(await page.isEnabled('#mask-png'), true);
    await click('[data-panel=finish]');
    await click('#apply');
    await wait();
    assert.match(await page.innerText('#hint'), /Finish applied/);
    const source = await png(400, 300, '#112233');
    await runImage('#image', source);
    assert.deepEqual(await pixels('#canvas'), [17, 34, 51, 255]);
    await click('[data-panel=exchange]');
    assert.deepEqual(await getPNG('#upload-file'), source);
    const original = await getPNG('#original-png');
    assert.equal(original.readUInt32BE(16), 1200);
    assert.equal(original.readUInt32BE(20), 800);
    console.log('OK responsive widths, original upload, canvas dimensions');
    await page.keyboard.press('l');
    await drag([0.3, 0.3], [0.7, 0.3], [0.7, 0.7], [0.3, 0.7]);
    assert.equal((await pixels('#mask'))[3], 255);
    await click('#brush');
    await click('[data-mode=subtract]');
    await drag([0.49, 0.5], [0.51, 0.5]);
    assert.equal((await pixels('#mask'))[3], 0);
    await click('[data-mode=add]');
    await drag([0.48, 0.5], [0.52, 0.5]);
    assert.equal((await pixels('#mask'))[3], 255);
    await click('#invert');
    assert.equal((await pixels('#mask'))[3], 0);
    await click('#undo');
    assert.equal((await pixels('#mask'))[3], 255);
    await page.locator('#feather').press('ArrowRight');
    await click('#save-part');
    await name('Midsole');
    await click('#parts div button:last-child');
    await name('Gum sole');
    await click('#clear');
    await click('#parts div button:first-child');
    assert.equal(await page.locator('#radius').innerText(), '1 px');
    const mask = await getPNG('#mask-png');
    const assertDownloaded = async (raw, base, matte) =>
      page.evaluate(
        async (input) => {
          const [output, src, mask] = await Promise.all(
            input.map(async (b64) => {
              const img = new Image();
              img.src = 'data:image/png;base64,' + b64;
              await img.decode();
              if (img.width !== 1200 || img.height !== 800) throw Error('Bad exported size');
              const c = document.createElement('canvas');
              c.width = 1200;
              c.height = 800;
              const g = c.getContext('2d');
              g.drawImage(img, 0, 0);
              return g.getImageData(0, 0, 1200, 800).data;
            }),
          );
          let changed = 0;
          for (let i = 0; i < mask.length; i += 4) {
            if (
              mask[i] !== mask[i + 1] ||
              mask[i] !== mask[i + 2] ||
              mask[i + 3] !== 255 ||
              ![0, 255].includes(mask[i])
            )
              throw Error('Nonbinary mask');
            for (let c = i; c < i + 4; c++) {
              if (src[c] !== output[c]) {
                if (!mask[i]) throw Error('Spill at ' + c);
                changed++;
              }
            }
          }
          return changed;
        },
        [raw, base, matte].map((b) => b.toString('base64')),
      );
    console.log('OK lasso, additive and subtractive brushes, inversion, feather, save and rename');
    await click('[data-panel=exchange]');
    await runImage('#result', source);
    assert.match(await page.innerText('#hint'), /1200/);
    assert.deepEqual(await pixels('#canvas'), [17, 34, 51, 255]);
    await runImage('#result', await png(1200, 800, '#ef1000'));
    assert.deepEqual(await pixels('#canvas'), [239, 16, 0, 255]);
    const output = await getPNG('#export');
    assert.ok((await assertDownloaded(output, original, mask)) > 1000);
    assert.deepEqual(await getPNG('#original-png'), original);
    await click('#undo');
    assert.deepEqual(await pixels('#canvas'), [17, 34, 51, 255]);
    await click('#redo');
    assert.deepEqual(await pixels('#canvas'), [239, 16, 0, 255]);
    console.log('OK mismatched size rejected, all 960,000 decoded pixels checked, undo/redo');
    await click('#versions');
    await click('#snapshot');
    await name('Amber');
    await page.waitForFunction(() => document.querySelector('#saved').textContent.includes('Saved'));
    await page.reload();
    await wait();
    await page.waitForSelector('#parts button', { state: 'attached' });
    assert.match(await page.textContent('#parts'), /Gum sole/);
    await click('#versions');
    await page.selectOption('#left', { index: 1 });
    await page.selectOption('#right', { index: 3 });
    await click('#compare-pair');
    await wait();
    assert.deepEqual(await pixels('#before'), [17, 34, 51, 255]);
    assert.deepEqual(await pixels('#after'), [239, 16, 0, 255]);
    await page.keyboard.press('Escape');
    await click('#versions');
    await click('#version-list div:first-child button');
    await wait();
    assert.deepEqual(await pixels('#canvas'), [17, 34, 51, 255]);
    await click('#versions');
    assert.match(await page.innerText('#version-list'), /Amber/);
    await page.keyboard.press('Escape');
    console.log('OK reload, naming, any-pair comparison, restore and preservation of branches');
    const transform = () => page.locator('#board').evaluate((el) => el.style.transform);
    const fit = await transform();
    await page.mouse.move(450, 400);
    await page.mouse.wheel(0, -200);
    await page.waitForFunction((old) => document.querySelector('#board').style.transform !== old, fit);
    const zoomed = await transform();
    await page.keyboard.down('Space');
    await drag([0.4, 0.5], [0.6, 0.5]);
    await page.keyboard.up('Space');
    assert.notEqual(await transform(), zoomed);
    await click('#fit');
    assert.equal(await transform(), fit);
    await click('#zoom');
    assert.equal(await page.innerText('#zoom'), '100%');
    await click('#fit');
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, points) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const beforeTouch = await getPNG('#export');
    await touch('touchStart', [
      [400, 360],
      [500, 360],
    ]);
    await touch('touchMove', [
      [310, 360],
      [590, 360],
    ]);
    await touch('touchEnd', []);
    assert.notEqual(await transform(), fit);
    assert.deepEqual(await getPNG('#export'), beforeTouch);
    await click('#fit');
    await touch('touchStart', [[400, 360]]);
    await touch('touchMove', [[420, 390]]);
    await touch('touchEnd', []);
    assert.notDeepEqual(await getPNG('#export'), beforeTouch);
    console.log('OK zoom, space pan, fit, 100%, two-finger navigation without stray strokes, touch pen');
    await click('#new');
    await click('#sample');
    await click('#apply');
    await wait();
    assert.match(await page.innerText('#hint'), /Finish applied/);
    await click('#toggle');
    await click('#toggle');
    await click('#recent');
    await click('#list button:first-child');
    console.log('OK local worker, comparison and recent drafts');

    assert.equal(errors.length, 0);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
