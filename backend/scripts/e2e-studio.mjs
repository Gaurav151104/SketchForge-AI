// End-to-end check of the studio's local generation client against this backend.
// Needs: the studio on :4173 (repo root `npm start`), this backend on :8787 with
// PROVIDER=mock, local Chrome, and `npm install --no-save --package-lock=false playwright-core`.
//   node scripts/e2e-studio.mjs            # main flows (MOCK_STEP_MS >= 200 recommended)
//   node scripts/e2e-studio.mjs failure    # backend started with MOCK_FAIL_RATE=1
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const STUDIO = 'http://127.0.0.1:4173/studio.html';
const API = 'http://127.0.0.1:8787/api';
const mode = process.argv[2] ?? 'main';
const api = async (path, init) => {
  const res = await fetch(API + path, init);
  return res.status === 204 ? null : res.json();
};
const latestJob = async () => (await api('/jobs?limit=1')).jobs[0];

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-gpu'] });
const results = [];
const ok = (name, detail = '') => {
  results.push(name);
  console.log('PASS', name, detail);
};

try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const problems = [];
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push('console: ' + m.text()));
  page.on('requestfailed', (r) => r.url().startsWith(API) && !/cancel|abort/i.test(r.failure()?.errorText ?? '') && problems.push('requestfailed: ' + r.url() + ' ' + r.failure()?.errorText));
  page.setDefaultTimeout(20000);

  const ready = () => page.waitForFunction(() => !document.querySelector('main').inert);
  const open = async (query) => {
    await page.goto(STUDIO + query);
    await ready();
  };
  /** Opens Generate, switches to the local server and records every status line. */
  const openServerPanel = async (prompt) => {
    await page.click('#generate');
    await page.selectOption('#gen-mode', 'server');
    if (prompt) await page.fill('#gen-prompt', prompt);
    await page.evaluate(() => {
      window.__states = [];
      const el = document.getElementById('gen-state');
      new MutationObserver(() => window.__states.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
    });
  };
  const states = () => page.evaluate(() => window.__states);
  const canvasHash = () =>
    page.evaluate(async () => {
      const d = document.getElementById('canvas').getContext('2d').getImageData(0, 0, 1200, 800).data;
      const h = await crypto.subtle.digest('SHA-256', d);
      return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
    });
  const selectHeel = async () => {
    const box = await page.locator('#canvas').boundingBox();
    await page.mouse.click(box.x + box.width * 0.794, box.y + box.height * 0.44);
    assert.equal(await page.isEnabled('#mask-png'), true, 'heel selected');
  };

  if (mode === 'main') {
    // 1. Full-canvas generation from the lamp outline, then Accept.
    await open('?new');
    await page.click('#sample');
    await ready();
    const before = await canvasHash();
    await openServerPanel('Brushed aluminium desk lamp, studio lighting');
    await page.click('#gen-start');
    await page.waitForSelector('#gen-accept:not([hidden])');
    const seen = await states();
    assert.ok(seen.some((s) => /Mock · no AI · Sending canvas/.test(s)), 'upload notice');
    assert.ok(seen.some((s) => /Mock · no AI · \d+%/.test(s)), 'SSE progress shown: ' + seen.join(' | '));
    assert.equal(await page.textContent('#gen-source'), 'Mock · no AI');
    let job = await latestJob();
    assert.equal(job.type, 'generate');
    assert.equal(job.status, 'succeeded');
    assert.equal(job.provider, 'mock');
    await page.click('#gen-accept');
    await page.waitForFunction(() => !document.getElementById('gen-dialog').open);
    assert.notEqual(await canvasHash(), before, 'canvas changed after accept');
    assert.equal((await api('/jobs/' + job.id)).decision, 'accepted');
    ok('generate → SSE progress → accept', seen.filter((s) => /%/.test(s)).join(', '));

    // 2. Masked edit on the Aero Runner heel: Accept, then verify pixel preservation.
    await open('?study=0');
    await selectHeel();
    await page.evaluate(() => {
      window.__before = document.getElementById('canvas').getContext('2d').getImageData(0, 0, 1200, 800).data.slice();
    });
    await openServerPanel();
    assert.match(await page.textContent('#gen-scope'), /Selected area/);
    await page.click('#gen-start');
    await page.waitForSelector('#gen-accept:not([hidden])');
    job = await latestJob();
    assert.equal(job.type, 'edit');
    assert.ok(job.maskAssetId && job.clientRef, 'mask and clientRef sent');
    // Server side: protected pixels of the hard composite equal the uploaded input.
    const serverCheck = await page.evaluate(
      async ({ API, job }) => {
        const raw = async (id) => {
          const bmp = await createImageBitmap(await (await fetch(`${API}/assets/${id}`)).blob());
          const c = new OffscreenCanvas(1200, 800).getContext('2d');
          c.drawImage(bmp, 0, 0);
          return c.getImageData(0, 0, 1200, 800).data;
        };
        const [input, mask, result] = await Promise.all([raw(job.inputAssetId), raw(job.maskAssetId), raw(job.resultAssetId)]);
        let protectedDiff = 0, changed = 0, editable = 0;
        for (let p = 0; p < 1200 * 800; p++) {
          const i = p * 4, sel = mask[i] >= 128;
          const same = input[i] === result[i] && input[i + 1] === result[i + 1] && input[i + 2] === result[i + 2] && input[i + 3] === result[i + 3];
          if (sel) { editable++; if (!same) changed++; } else if (!same) protectedDiff++;
        }
        window.__mask = mask;
        return { protectedDiff, changed, editable };
      },
      { API, job },
    );
    assert.equal(serverCheck.protectedDiff, 0);
    assert.ok(serverCheck.changed > serverCheck.editable * 0.5);
    await page.click('#gen-accept');
    await page.waitForFunction(() => !document.getElementById('gen-dialog').open);
    // Studio side: after the studio's own feathered composite, nothing outside the mask moved.
    const clientCheck = await page.evaluate(() => {
      const after = document.getElementById('canvas').getContext('2d').getImageData(0, 0, 1200, 800).data;
      let protectedDiff = 0, changed = 0;
      for (let p = 0; p < 1200 * 800; p++) {
        const i = p * 4;
        const same = after[i] === window.__before[i] && after[i + 1] === window.__before[i + 1] && after[i + 2] === window.__before[i + 2] && after[i + 3] === window.__before[i + 3];
        if (window.__mask[i] >= 128) { if (!same) changed++; } else if (!same) protectedDiff++;
      }
      return { protectedDiff, changed };
    });
    assert.equal(clientCheck.protectedDiff, 0, 'studio canvas outside mask unchanged');
    assert.ok(clientCheck.changed > 0);
    assert.equal((await api('/jobs/' + job.id)).decision, 'accepted');
    ok('masked edit → accept, pixels preserved', `server ${JSON.stringify(serverCheck)} studio ${JSON.stringify(clientCheck)}`);

    // 3. Discard leaves the canvas untouched and records the decision.
    await selectHeel();
    const beforeDiscard = await canvasHash();
    await openServerPanel();
    await page.click('#gen-start');
    await page.waitForSelector('#gen-discard:not([hidden])');
    job = await latestJob();
    await page.click('#gen-discard');
    await page.waitForSelector('#gen-start:not([hidden])');
    assert.equal((await api('/jobs/' + job.id)).decision, 'discarded');
    await page.click('#gen-close');
    assert.equal(await canvasHash(), beforeDiscard);
    ok('discard', job.id);

    // 4. Cancel while running.
    await selectHeel();
    await openServerPanel();
    await page.click('#gen-start');
    await page.waitForFunction(() => window.__states.some((s) => /\d+%/.test(s)));
    job = await latestJob();
    await page.click('#gen-cancel');
    await page.waitForFunction(() => /Stopped/.test(document.getElementById('gen-state').textContent));
    const canceled = await (async () => {
      for (let i = 0; i < 50; i++) {
        const j = await api('/jobs/' + job.id);
        if (j.status !== 'running' && j.status !== 'queued') return j;
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    assert.equal(canceled.status, 'canceled');
    assert.equal(await page.textContent('#gen-state'), 'Stopped. Canvas unchanged.');
    ok('cancel running job', job.id);

    // 5. Retry (API only; the panel resubmits instead) succeeds from the canceled job.
    const retry = await api(`/jobs/${job.id}/retry`, { method: 'POST' });
    assert.equal(retry.retryOf, job.id);
    for (let i = 0; i < 100 && (await api('/jobs/' + retry.id)).status !== 'succeeded'; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal((await api('/jobs/' + retry.id)).status, 'succeeded');
    ok('retry canceled job via API', retry.id);

    // 6. Errors the studio must surface: server down, provider unhealthy, upload rejected.
    await page.click('#gen-close');
    await page.route(API + '/**', (r) => r.abort('connectionrefused'));
    await openServerPanel();
    await page.click('#gen-start');
    await page.waitForFunction(() => /Local server unavailable/.test(document.getElementById('gen-state').textContent));
    await page.unroute(API + '/**');
    await page.route(API + '/status', (r) =>
      r.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': 'http://127.0.0.1:4173' }, body: JSON.stringify({ provider: { name: 'comfyui', ok: false, detail: 'ComfyUI is not reachable at http://127.0.0.1:8188.', capabilities: { local: true } } }) }),
    );
    await page.click('#gen-start');
    await page.waitForFunction(() => /ComfyUI is not reachable/.test(document.getElementById('gen-state').textContent));
    await page.unroute(API + '/status');
    await page.click('#gen-close');
    ok('error messages: server down, provider unhealthy');
  }

  if (mode === 'failure') {
    await open('?study=0');
    await selectHeel();
    await openServerPanel();
    await page.click('#gen-start');
    await page.waitForFunction(() => /Simulated provider failure/.test(document.getElementById('gen-state').textContent), null, { timeout: 30000 });
    const seen = await states();
    assert.ok(seen.some((s) => /Retrying/.test(s)), 'retrying shown: ' + seen.join(' | '));
    const job = await latestJob();
    assert.equal(job.status, 'failed');
    assert.equal(job.attempts, 2);
    assert.equal(await page.isHidden('#gen-accept'), true);
    ok('provider failure → retrying → failed message', job.error.code);
  }

  const relevant = problems.filter((p) => !/ERR_CONNECTION_REFUSED|Failed to load resource/.test(p));
  assert.deepEqual(relevant, [], 'browser errors');
  console.log(`\nAll ${results.length} ${mode} scenarios passed.`);
} finally {
  await browser.close();
}
