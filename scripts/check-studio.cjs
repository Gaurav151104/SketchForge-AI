const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
// Use a dedicated local server with accounts disabled. No external providers are needed.
const port = 4865;
const url = 'http://127.0.0.1:' + port + '/studio.html';

(async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true, args: ['--disable-gpu'],
  });
  const server = spawn(process.execPath, [require.resolve('./start.mjs')], {
    env: { ...process.env, PORT: String(port), SUPABASE_URL: '', SUPABASE_PUBLISHABLE_KEY: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const ready = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
    assert.match(String(ready[0]), /SketchForge running/);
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
    const sdkRequests = [];
    const serveStudio = async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== new URL(url).origin) return route.abort();
      if (u.pathname.startsWith('/vendor/supabase-js-')) sdkRequests.push(u.pathname);
      return route.continue();
    };
    await page.route('**/*', serveStudio);
    const guestConfig = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/auth/config');
    await page.goto(url + '?study=0');
    assert.equal((await guestConfig).status(), 200);
    assert.equal(await page.isVisible('#sign-in'), false);
    assert.equal(await page.isVisible('#account'), false);
    await page.waitForSelector('#examples button', { state: 'attached' });
    await page.waitForFunction(() => document.querySelector('#name').textContent === 'Aero Runner');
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
    const [boardPage] = await Promise.all([
      page.context().waitForEvent('page', { timeout: 10000 }),
      click('#exchange a[href="presentation.html"]'),
    ]);
    try {
      boardPage.setDefaultTimeout(10000);
      boardPage.on('pageerror', e => errors.push(e));
      await boardPage.waitForURL(new URL('presentation.html', url).href);
      assert.equal(await boardPage.evaluate(() => window.opener), null);
      assert.ok(await boardPage.isDisabled('#export'));
      await boardPage.click('#example');
      await boardPage.waitForSelector('#export:enabled');
      assert.equal(await boardPage.inputValue('#title'), 'Aero Runner');
      assert.match(await boardPage.textContent('#palette'), /#[a-f0-9]{6}/i);
      for (const width of [320, 768, 1366]) {
        await boardPage.setViewportSize({ width, height: 800 });
        assert.ok(await boardPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      await boardPage.selectOption('#format', 'social');
      const download = boardPage.waitForEvent('download');
      await boardPage.click('#export');
      const pngBytes = await require('node:fs/promises').readFile(await (await download).path());
      assert.deepEqual([pngBytes.readUInt32BE(16), pngBytes.readUInt32BE(20)], [1080, 1350]);
    } finally {
      await boardPage.close();
    }
    assert.deepEqual(await pixels('#canvas'), [17, 34, 51, 255]);
    console.log('OK Studio to Presentation Board, local example, palette, responsive widths and social PNG');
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
    const coverage = () => page.locator('#coverage-selected').textContent();
    const beforeFeather = await coverage();
    assert.ok(Number(beforeFeather.replaceAll(',', '')) > 0);
    await page.locator('#feather').press('ArrowRight');
    assert.equal(await coverage(), beforeFeather);
    await click('#save-part');
    await name('Midsole');
    await page.locator('#parts').getByRole('button', { name: 'Rename' }).click();
    await name('Gum sole');
    await click('#clear');
    await click('#parts div button:first-child');
    assert.equal(await page.locator('#radius').innerText(), '1 px');
    assert.equal(await coverage(), beforeFeather);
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
    const originalSize = page.viewportSize();
    const exported = await getPNG('#export');
    await wait();
    const map = page.locator('#difference-map');
    assert.equal(await map.evaluate((canvas) => canvas.width), 0);
    const slider = page.locator('#compare input');
    await slider.fill('36');
    await click('#show-differences');
    assert.equal(await slider.isVisible(), false);
    assert.deepEqual(await pixels('#difference-map'), [250, 84, 31, 255]);
    assert.match(await page.textContent('#difference-stats'), /Total: 960,000/);
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.locator('#difference-stats').evaluate((stats) =>
        stats.scrollWidth <= stats.clientWidth && stats.getBoundingClientRect().right <= innerWidth));
    }
    await page.setViewportSize(originalSize);
    assert.deepEqual(await getPNG('#export'), exported);
    await wait();
    await click('#show-differences');
    assert.equal(await slider.inputValue(), '36');
    assert.equal(await slider.isVisible(), true);
    await click('#show-differences');
    console.log('OK pixel difference, slider restoration and clean PNG export');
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
    await page.locator('#list .project-open').first().click();
    console.log('OK local worker, comparison and recent drafts');

    // Regression: a recalled component remains useful after undoing the first drawing.
    await click('#new');
    await drag([0.2, 0.25], [0.75, 0.25]);
    await page.keyboard.press('b');
    await drag([0.45, 0.5], [0.55, 0.5]);
    await click('#save-part');
    await name('Saved on paper');
    await click('#undo');
    await click('#undo');
    assert.equal(await page.isDisabled('#export'), true);
    await click('#parts div button:first-child');
    await runImage('#result', await png(1200, 800, '#123456'));
    assert.deepEqual(await pixels('#canvas'), [18, 52, 86, 255]);
    assert.equal(await page.isEnabled('#export'), true, 'Changed pixels should enable PNG export');
    await click('#undo');
    assert.equal(await page.isDisabled('#export'), true);
    await click('#redo');
    assert.equal(await page.isEnabled('#export'), true);
    await click('#versions');
    await page.locator('#version-list div').filter({ hasText: 'Before import' }).locator('button').click();
    await wait();
    assert.equal(await page.isDisabled('#export'), true);
    await click('#versions');
    await page.locator('#version-list div').filter({ hasText: 'Imported result' }).locator('button').click();
    await wait();
    assert.deepEqual(await pixels('#canvas'), [18, 52, 86, 255]);
    assert.equal(await page.isEnabled('#export'), true, 'The imported checkpoint must be nonempty');
    console.log('OK recalled selection on blank paper, import, undo, redo and checkpoint restore');

    const idle = () => page.waitForFunction(() => !document.querySelector('#project-controls').inert);
    const library = async () => {
      await click('#recent');
      await idle();
    };
    const closeLibrary = () => click('#drafts form button');
    const project = (title) =>
      page.locator('#list article').filter({ has: page.getByText(title, { exact: true }) });
    const manage = (title, action) =>
      project(title).getByRole('button', { name: action, exact: true }).click();
    const openProject = async (title) => {
      await project(title).locator('.project-open').click();
      await page.waitForSelector('#drafts', { state: 'hidden' });
    };
    const saved = () =>
      page.waitForFunction(() => document.querySelector('#saved').textContent.includes('Saved'));
    const confirmOnce = (yes) => page.once('dialog', (dialog) => (yes ? dialog.accept() : dialog.dismiss()));

    await library();
    await manage('Imported design', 'Rename');
    await name('Trail prototype');
    await idle();
    await page.fill('#search-projects', ' TrAiL ');
    assert.equal(await page.locator('#list article').count(), 1);
    assert.match(await page.innerText('#list small'), /Edited/);
    await page.waitForFunction(() => document.querySelector('#list img')?.naturalWidth > 0);
    await manage('Trail prototype', 'Duplicate');
    await idle();
    await manage('Trail prototype', 'Duplicate');
    await idle();
    assert.ok((await page.locator('#list article').count()) >= 6, 'No silent five-document eviction');
    assert.equal(await project('Aero Runner').count(), 1);
    await page
      .locator('#list article')
      .filter({ hasText: 'Trail prototype copy' })
      .first()
      .getByText('Rename')
      .click();
    await name('Independent');
    await idle();
    await openProject('Independent');
    await click('[data-panel=selection]');
    confirmOnce(false);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    assert.match(await page.innerText('#parts'), /Gum sole/);
    confirmOnce(true);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await saved();
    await page.reload();
    await wait();
    assert.equal(await page.innerText('#name'), 'Independent');
    assert.equal(await page.locator('#parts button').count(), 0);
    await library();
    confirmOnce(false);
    await manage('Independent', 'Delete');
    assert.equal(await project('Independent').count(), 1);
    confirmOnce(true);
    await manage('Independent', 'Delete');
    await idle();
    assert.equal(await project('Independent').count(), 0);
    await openProject('Trail prototype');
    await click('[data-panel=selection]');
    assert.match(await page.innerText('#parts'), /Gum sole/);
    await click('#parts div button:first-child');
    await saved();
    const currentCanvas = await getPNG('#export');
    const currentMask = await getPNG('#mask-png');
    console.log(
      'OK project search, dates, previews, rename, independent duplicates, confirmed project and mask deletion',
    );
    await library();
    for (const width of [320, 375, 768, 1366]) {
      await page.setViewportSize({ width, height: 740 });
      assert.ok(
        await page
          .locator('#drafts')
          .evaluate((d) => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth),
        'Library overflow at ' + width,
      );
    }
    const portable = await getPNG('#backup');
    const loadFile = async (buffer) => {
      await page.setInputFiles('#project-file', {
        name: 'test.sketchforge',
        mimeType: 'application/octet-stream',
        buffer,
      });
      await idle();
    };
    await loadFile(portable.subarray(0, portable.length - 1));
    assert.match(await page.innerText('#project-status'), /Invalid/);
    await loadFile(portable);
    await page.waitForSelector('#drafts', { state: 'hidden' });
    await page.reload();
    await wait();
    assert.equal(await page.innerText('#name'), 'Trail prototype restored');
    assert.deepEqual(await getPNG('#export'), currentCanvas);
    await click('[data-panel=exchange]');
    assert.deepEqual(await getPNG('#exchange-mask'), currentMask);
    assert.deepEqual(await getPNG('#original-png'), original);
    assert.deepEqual(await getPNG('#upload-file'), source);
    await click('#versions');
    await page.locator('#version-list div').filter({ hasText: 'Amber' }).first().locator('button').click();
    await wait();
    assert.deepEqual(await pixels('#canvas'), [239, 16, 0, 255]);
    await library();
    assert.equal(await project('Trail prototype').count(), 1);
    await closeLibrary();
    console.log(
      'OK portable project round trip, rejected truncated file, intact original upload, mask, versions and project layouts',
    );

    // Simulate an IndexedDB write failure. The pending image must survive and be recoverable.
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'library') throw new DOMException('Storage full', 'QuotaExceededError');
        return put.apply(this, args);
      };
      window.allowWrites = () => {
        IDBObjectStore.prototype.put = put;
      };
    });
    await page.keyboard.press('p');
    await drag([0.1, 0.1], [0.7, 0.7]);
    await page.waitForSelector('#saved[data-error]', { state: 'attached' });
    const pending = await getPNG('#export');
    await library();
    assert.match(await page.innerText('#project-status'), /storage is full/i);
    assert.ok((await getPNG('#backup')).length > 0);
    await page.evaluate(() => window.allowWrites());
    await click('#retry');
    await idle();
    await saved();
    await closeLibrary();
    await page.reload();
    await wait();
    assert.deepEqual(await getPNG('#export'), pending);
    console.log('OK simulated quota error, backup while unsaved, retry and refresh');

    // Separate storage partition: open an existing v1 cache, then bring in a portable backup.
    const other = await browser.newPage();
    other.on('pageerror', (e) => errors.push(e));
    other.setDefaultTimeout(10000);
    await other.route('**/*', serveStudio);
    await other.route('**/legacy.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html></html>' }),
    );
    await other.goto(new URL('legacy.html', url).href);
    await other.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open('sketchforge', 1);
          request.onupgradeneeded = () => request.result.createObjectStore('drafts');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result,
              tx = db.transaction('drafts', 'readwrite');
            const drafts = tx.objectStore('drafts');
            const image = new ImageData(1200, 800);
            image.data.fill(255);
            drafts.put({ id: 'old', name: 'Legacy', image, empty: false, saved: 123456789 }, 'old');
            drafts.put(['old'], 'index');
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onabort = () => reject(tx.error);
          };
        }),
    );
    await other.goto(url);
    await other.waitForFunction(() => document.querySelector('#name').textContent === 'Legacy');
    await other.click('#recent');
    await other.waitForSelector('#list img');
    assert.match(await other.innerText('#list'), /Legacy/);
    await other.setInputFiles('#project-file', {
      name: 'project.sketchforge',
      mimeType: 'application/octet-stream',
      buffer: portable,
    });
    await other.waitForSelector('#drafts', { state: 'hidden' });
    await other.reload();
    await other.waitForFunction(
      () => document.querySelector('#name').textContent === 'Trail prototype restored',
    );
    await other.click('[data-panel=exchange]');
    const download = other.waitForEvent('download');
    await other.click('#upload-file');
    const restoredUpload = await require('node:fs/promises').readFile(await (await download).path());
    assert.deepEqual(restoredUpload, source);
    await other.click('#recent');
    await other.waitForSelector('#list img');
    assert.equal(await other.locator('#list article').count(), 2);
    assert.match(await other.innerText('#list'), /Legacy/);
    // Simulate a stale writer against the same origin and an edited record.
    await other.evaluate(async () => {
      const { projects, loadDraft, saveDraft, removeProject } = await import('./drafts.mjs');
      const row = (await projects()).find((p) => p.name === 'Legacy');
      const old = await loadDraft(row.id);
      const updated = await saveDraft({ ...old, name: 'New name' }, 'legacy');
      for (const write of [() => saveDraft(old, 'legacy'), () => removeProject(row)]) {
        const blocked = await write().then(
          () => false,
          (e) => e.message.includes('another tab'),
        );
        if (!blocked) throw Error('Stale write not blocked');
      }
      if ((await loadDraft(row.id)).revision !== updated.revision)
        throw Error('Revision changed unexpectedly');
    });
    await other.close();
    console.log(
      'OK v1 migration, stale write protection, cross-profile restore and identical original file after refresh',
    );

    assert.deepEqual(sdkRequests, [], 'Guest Studio must not request the Supabase SDK');
    assert.equal(errors.length, 0);
  } finally {
    server.kill();
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
