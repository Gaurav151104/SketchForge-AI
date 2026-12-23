// Browser check of the studio's recovery from local server outages, against a real backend.
// Needs: the studio on :4173 (repo root `npm start`), nothing on :8787 (this script starts,
// kills and restarts its own mock backend there), local Chrome, and
// `npm install --no-save --package-lock=false playwright-core` in backend/.
//   node scripts/recovery.mjs                 # every scenario (about 6 minutes)
//   node scripts/recovery.mjs outage-25 queue # chosen scenarios
// Scenarios: outage-3, outage-25, outage-60, outage-125, lost-response, cancel-creation, tabs,
// queue, upload-cancel, retry.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const STUDIO = 'http://127.0.0.1:4173/studio.html';
const API = 'http://127.0.0.1:8787/api';
const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(BACKEND, '.test-tmp', `recovery-${process.pid}`);
const ALL = ['outage-3', 'outage-25', 'outage-60', 'outage-125', 'lost-response', 'cancel-creation', 'tabs', 'queue', 'upload-cancel', 'retry'];
const chosen = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
for (const name of chosen) if (!ALL.includes(name)) throw new Error(`Unknown scenario ${name}. Choose from ${ALL.join(', ')}.`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, init) => {
  const r = await fetch(API + p, init);
  return r.status === 204 ? null : r.json();
};
const allJobs = async () => (await api('/jobs?limit=100')).jobs;
const latestJob = async () => (await api('/jobs?limit=1')).jobs[0];
const waitFor = async (check, ms, what) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await check()) return;
  throw new Error('Timed out waiting for ' + what);
};

let backend = null;
async function startBackend(extra = {}) {
  backend = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.ts'], {
    cwd: BACKEND,
    stdio: 'ignore',
    env: {
      ...process.env,
      PROVIDER: 'mock',
      DATA_DIR: path.join(DATA, 'data'),
      STORAGE_DIR: path.join(DATA, 'storage'),
      MOCK_STEP_MS: '400',
      MOCK_FAIL_RATE: '0',
      LOG_LEVEL: 'warn',
      ...extra,
    },
  });
  await waitFor(async () => (await fetch(API + '/health').catch(() => null))?.ok, 15000, 'backend start');
}
async function killBackend() {
  if (!backend || backend.exitCode !== null) return;
  const exited = new Promise((r) => backend.once('exit', r));
  backend.kill('SIGKILL'); // a crash, not a clean shutdown
  await exited;
}

if (await fetch(API + '/health').then(() => true, () => false))
  throw new Error('Something already listens on :8787. Stop it first: this script runs its own backend.');
mkdirSync(DATA, { recursive: true });
const results = [];
const report = (name, pass, detail = '') => {
  results.push({ name, pass });
  console.log(pass ? 'PASS' : 'FAIL', name, detail);
};

await startBackend();
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-gpu'] });
try {
  // One context, so extra pages share localStorage like tabs of one browser window.
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const state = (p = page) => p.textContent('#gen-state');
  const statesSeen = (p = page) => p.evaluate(() => [...new Set(window.__states)]);
  const selectHeel = async (p) => {
    const b = await p.locator('#canvas').boundingBox();
    await p.mouse.click(b.x + b.width * 0.794, b.y + b.height * 0.44);
  };
  /** Fresh studio with the shoe heel selected and Generate open in local-server mode. */
  const fresh = async (p = page) => {
    await p.bringToFront(); // background tabs do not run animation frames
    await p.goto(STUDIO + '?study=0');
    await p.waitForFunction(() => !document.querySelector('main').inert, null, { polling: 100 });
    await selectHeel(p);
    await p.click('#generate');
    await p.selectOption('#gen-mode', 'server');
    await p.evaluate(() => {
      window.__states = [];
      const el = document.getElementById('gen-state');
      new MutationObserver(() => window.__states.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
    });
  };
  const waitText = (pattern, timeout = 20000, p = page) =>
    p.waitForFunction((src) => new RegExp(src).test(document.getElementById('gen-state').textContent), pattern.source, { timeout, polling: 100 });
  const closePanel = async (p = page) => {
    if (await p.isVisible('#gen-discard')) {
      await p.click('#gen-discard');
      await p.waitForSelector('#gen-start:not([hidden])');
    }
    if (await p.isVisible('#gen-dialog').catch(() => false)) await p.click('#gen-close').catch(() => {});
  };

  for (const seconds of [3, 25, 60, 125]) {
    const name = `outage-${seconds}`;
    if (!chosen.includes(name)) continue;
    await fresh();
    const before = (await allJobs()).length;
    await page.click('#gen-start');
    await waitText(/\d+%/);
    const job = await latestJob();
    await killBackend();
    const downAt = Date.now();
    if (seconds > 10) await waitText(/Reconnecting to local server… \d+ s/, 10000);
    await sleep(Math.max(0, seconds * 1000 - (Date.now() - downAt)));
    const during = await state();
    await startBackend();
    if (seconds <= 120) {
      let outcome = 'preview';
      await page.waitForSelector('#gen-accept:not([hidden])', { timeout: 30000 }).catch(async () => (outcome = await state()));
      const seen = await statesSeen();
      const reconnecting = seen.some((s) => /Reconnecting to local server/.test(s));
      if (outcome === 'preview') {
        await page.click('#gen-accept');
        await page.waitForFunction(() => !document.getElementById('gen-dialog').open);
      }
      const j = await api('/jobs/' + job.id);
      const created = (await allJobs()).length - before;
      report(
        `${name}: studio reconnects and the same job finishes`,
        outcome === 'preview' && reconnecting && j.status === 'succeeded' && j.decision === 'accepted' && created === 1,
        `outcome=${outcome} reconnectingShown=${reconnecting} job=${j.status}/${j.decision} attempts=${j.attempts} jobsCreated=${created}`,
      );
    } else {
      // Past 120 s the studio stops waiting, and the job must not run on unseen once the server returns.
      const gaveUp = /stopped responding for 120 seconds/.test(during) && /cancelled when the local server is back/.test(during);
      let settled = false;
      try {
        await waitFor(async () => {
          const j = await api('/jobs/' + job.id);
          return j.status === 'canceled' || (j.status === 'succeeded' && j.decision === 'discarded') || j.status === 'failed';
        }, 20000, 'queued cancellation');
        settled = true;
      } catch {}
      const j = await api('/jobs/' + job.id);
      const created = (await allJobs()).length - before;
      const pendingLeft = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sketchforge.pendingJobDecision:')).length);
      report(
        `${name}: studio stops after 120 s and the job is cancelled when the server returns`,
        gaveUp && settled && created === 1 && pendingLeft === 0,
        `shown="${during}" job=${j.status}/${j.decision} jobsCreated=${created} pending=${pendingLeft}`,
      );
      await closePanel();
    }
  }

  // The server creates the job but the response is lost: the studio resends with its requestId.
  if (chosen.includes('lost-response')) {
    await fresh();
    const before = (await allJobs()).length;
    let lost = 0;
    await page.route(API + '/jobs', async (route) => {
      if (route.request().method() === 'POST' && lost < 2) {
        lost++;
        await route.fetch(); // reaches the server, which creates or replays the job
        return route.abort('connectionreset');
      }
      return route.continue();
    });
    await page.click('#gen-start');
    let outcome = 'preview';
    await page.waitForSelector('#gen-accept:not([hidden])', { timeout: 30000 }).catch(async () => (outcome = await state()));
    await page.unroute(API + '/jobs');
    const created = (await allJobs()).length - before;
    report('lost-response: a lost creation reply does not duplicate the job', outcome === 'preview' && lost === 2 && created === 1, `outcome=${outcome} lostReplies=${lost} jobsCreated=${created}`);
    await closePanel();
  }

  // Every creation reply is lost. Cancel must stop the retries and cancel the job the server made.
  if (chosen.includes('cancel-creation')) {
    await fresh();
    const before = (await allJobs()).length;
    let attempts = 0;
    await page.route(API + '/jobs', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      attempts++;
      await route.fetch().catch(() => {}); // the server creates (then replays) the job
      return route.abort('connectionreset');
    });
    await page.click('#gen-start');
    await waitText(/Reconnecting to local server/);
    await waitFor(() => attempts >= 3, 10000, 'creation retries');
    await page.click('#gen-cancel');
    await waitText(/Stopped/);
    const atCancel = attempts;
    await sleep(4000);
    await page.unroute(API + '/jobs');
    const jobs = (await allJobs()).slice(0, (await allJobs()).length - before);
    const job = jobs[0] && (await api('/jobs/' + jobs[0].id));
    const settled = job && (job.status === 'canceled' || job.decision === 'discarded');
    const pendingLeft = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sketchforge.pendingJobDecision:')));
    report(
      'cancel-creation: Cancel stops creation retries and cancels the job the server created',
      attempts === atCancel && jobs.length === 1 && settled && pendingLeft.length === 0,
      `attemptsAtCancel=${atCancel} attemptsAfter=${attempts} jobsCreated=${jobs.length} job=${job?.status}/${job?.decision} pending=${pendingLeft.length}`,
    );
    await closePanel();
  }

  // Two tabs cancel their jobs while the server is down. Both cancellations must survive.
  if (chosen.includes('tabs')) {
    const other = await context.newPage();
    other.setDefaultTimeout(20000);
    await fresh(other);
    await fresh();
    await other.click('#gen-start');
    await waitText(/\d+%/, 20000, other);
    const first = await latestJob();
    await page.click('#gen-start');
    await waitText(/Queue position 1/);
    const second = await latestJob();
    await killBackend();
    await waitText(/Reconnecting to local server/, 10000, other);
    await waitText(/Reconnecting to local server/, 10000);
    await other.click('#gen-cancel');
    await page.click('#gen-cancel');
    await waitText(/cancelled when the local server is back/, 20000, other);
    await waitText(/cancelled when the local server is back/, 20000);
    // localStorage reaches other tabs asynchronously; give both tabs a moment to agree.
    const keys = (p) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sketchforge.pendingJobDecision:')).sort());
    const seenAt = [];
    let stored = [];
    for (let i = 0; i < 12; i++) {
      const [x, y] = [await keys(other), await keys(page)];
      seenAt.push(`${x.length}/${y.length}`);
      stored = y;
      if (x.length === 2 && y.length === 2) break;
      await sleep(250);
    }
    const shown = [await state(other), await state(), seenAt.join(' ')];
    await startBackend();
    const done = (j) => j.status === 'canceled' || j.status === 'failed' || j.decision === 'discarded';
    const settled = await waitFor(async () => done(await api('/jobs/' + first.id)) && done(await api('/jobs/' + second.id)), 20000, 'both cancellations').then(() => true, () => false);
    const [a, b] = [await api('/jobs/' + first.id), await api('/jobs/' + second.id)];
    const left = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sketchforge.pendingJobDecision:')).length);
    report(
      'tabs: two tabs cancelling during an outage keep both decisions',
      stored.length === 2 && settled && left === 0,
      `stored=${stored.length} first=${a.status}/${a.decision} second=${b.status}/${b.decision} pendingAfter=${left}` +
        (stored.length === 2 ? '' : ` keys=${stored.join(',')} ids=${first.id},${second.id} shown=${JSON.stringify(shown)}`),
    );
    await closePanel(other);
    await other.close();
    await closePanel();
  }

  // A second tab queues behind a running job, shows its position and is cancelled while queued.
  if (chosen.includes('queue')) {
    const other = await context.newPage();
    await fresh(other);
    await fresh();
    await other.click('#gen-start');
    await waitText(/\d+%/, 20000, other);
    await page.click('#gen-start');
    const queued = await waitText(/Queue position 1/, 10000).then(() => true, () => false);
    const second = await latestJob();
    await page.click('#gen-cancel');
    await waitText(/Stopped/);
    await sleep(500);
    const s = await api('/jobs/' + second.id);
    await other.waitForSelector('#gen-accept:not([hidden])', { timeout: 30000 });
    await closePanel(other);
    await other.close();
    report('queue: position shown, cancel while queued', queued && s.status === 'canceled' && s.startedAt === null, `queuedShown=${queued} job=${s.status} startedAt=${s.startedAt}`);
    await closePanel();
  }

  // Cancel while the canvas is still uploading, before any job exists.
  if (chosen.includes('upload-cancel')) {
    await fresh();
    const before = (await allJobs()).length;
    await page.route(API + '/assets', async (r) => {
      await sleep(1500);
      await r.continue().catch(() => {});
    });
    await page.click('#gen-start');
    await waitText(/Sending canvas/);
    await page.click('#gen-cancel');
    await waitText(/Stopped/, 15000);
    await page.unroute(API + '/assets');
    await sleep(2500);
    const created = (await allJobs()).length - before;
    report('upload-cancel: cancel during upload creates no job', created === 0, `jobsCreated=${created}`);
    await closePanel();
  }

  // A provider failure ends with an error; submitting again after a healthy restart succeeds.
  if (chosen.includes('retry')) {
    await killBackend();
    await startBackend({ MOCK_FAIL_RATE: '1', MOCK_STEP_MS: '50', RETRY_DELAY_MS: '200' });
    await fresh();
    await page.click('#gen-start');
    await waitText(/Simulated provider failure/, 30000);
    const failed = await latestJob();
    await killBackend();
    await startBackend();
    await page.click('#gen-start');
    let outcome = 'preview';
    await page.waitForSelector('#gen-accept:not([hidden])', { timeout: 30000 }).catch(async () => (outcome = await state()));
    const next = await latestJob();
    report('retry: submitting again after a failure succeeds', failed.status === 'failed' && outcome === 'preview' && next.id !== failed.id, `failed=${failed.error?.code} next=${next.status}`);
    await closePanel();
  }

  // Nothing may be left running or holding an undecided result.
  await sleep(1000);
  const leftovers = (await allJobs()).filter((j) => ['queued', 'running'].includes(j.status) || (j.status === 'succeeded' && !j.decision));
  report('no running jobs or undecided results left', leftovers.length === 0, leftovers.map((j) => `${j.id}:${j.status}`).join(' '));
  assert.deepEqual(problems, [], 'page errors');
} finally {
  await browser.close();
  await killBackend();
  rmSync(DATA, { recursive: true, force: true });
}
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} recovery checks passed.`);
process.exit(passed === results.length ? 0 : 1);
