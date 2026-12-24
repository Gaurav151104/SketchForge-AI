import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import sharp from 'sharp';
import { createJob, postJson, sketchRgba, uploadSketch } from '../fixtures.ts';
import { json, readSse, startTestServer, waitForStatus, type TestServer } from '../helpers.ts';

describe('generate jobs with the mock provider', () => {
  let srv: TestServer;
  let sketch: string;
  before(async () => {
    srv = await startTestServer();
    sketch = await uploadSketch(srv);
  });
  after(() => srv.close());

  test('runs end to end and streams queued → started → progress → succeeded', async () => {
    const job = await createJob(srv, { inputAssetId: sketch, clientRef: 'project-1', params: { seed: 42 } });
    assert.equal(job.status, 'queued');
    assert.equal(job.provider, 'mock');
    assert.deepEqual(job.params, { seed: 42, steps: 20, strength: 0.75, cleanup: true, background: 'studio' });
    assert.equal(job.eventsUrl, `/api/jobs/${job.id}/events`);

    const { events, headers } = await readSse(srv.url + job.eventsUrl);
    assert.match(headers.get('content-type') ?? '', /text\/event-stream/);
    const types = events.map((e) => e.event);
    assert.equal(types[0], 'queued');
    assert.ok(types.includes('started'));
    assert.equal(types.filter((t) => t === 'progress').length, 8);
    assert.equal(types.at(-1), 'succeeded');
    const progress = events.filter((e) => e.event === 'progress').map((e) => e.data.progress);
    assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
    assert.ok(events.every((e) => e.event === 'position' || /^\d+$/.test(e.id ?? '')));

    const done = await json(await srv.fetch(`/api/jobs/${job.id}`));
    assert.equal(done.status, 'succeeded');
    assert.equal(done.progress, 1);
    assert.equal(done.resultUrl, events.at(-1)!.data.resultUrl);

    const png = Buffer.from(await (await srv.fetch(done.resultUrl)).arrayBuffer());
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [1200, 800]);
    assert.ok(!data.equals(sketchRgba()), 'result differs from the sketch');
  });

  test('the same seed gives the same mock result', async () => {
    const a = await createJob(srv, { inputAssetId: sketch, params: { seed: 7 } });
    const b = await createJob(srv, { inputAssetId: sketch, params: { seed: 7 } });
    const [ja, jb] = [await waitForStatus(srv, a.id, ['succeeded']), await waitForStatus(srv, b.id, ['succeeded'])];
    assert.equal(ja.resultAssetId, jb.resultAssetId, 'identical output is deduplicated to one asset');
  });

  test('replays events after Last-Event-ID and returns 204 when nothing is left', async () => {
    const job = await createJob(srv, { inputAssetId: sketch });
    await waitForStatus(srv, job.id, ['succeeded']);
    const all = (await readSse(srv.url + job.eventsUrl)).events;
    const started = all.find((e) => e.event === 'started')!;
    const rest = await readSse(srv.url + job.eventsUrl, { headers: { 'Last-Event-ID': started.id! } });
    assert.deepEqual(
      rest.events.map((e) => e.id),
      all.filter((e) => Number(e.id) > Number(started.id)).map((e) => e.id),
    );
    const end = await readSse(srv.url + job.eventsUrl, { headers: { 'Last-Event-ID': all.at(-1)!.id! } });
    assert.equal(end.status, 204);
    const viaQuery = await readSse(`${srv.url}${job.eventsUrl}?lastEventId=${all.at(-1)!.id}`);
    assert.equal(viaQuery.status, 204);
  });

  test('validates job requests', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ type: 'generate', inputAssetId: sketch }, 'VALIDATION_FAILED'],
      [{ type: 'generate', inputAssetId: sketch, prompt: '   ' }, 'VALIDATION_FAILED'],
      [{ type: 'generate', inputAssetId: sketch, prompt: 'x'.repeat(1001) }, 'VALIDATION_FAILED'],
      [{ type: 'edit', inputAssetId: sketch, prompt: 'x' }, 'VALIDATION_FAILED'],
      [{ type: 'generate', inputAssetId: sketch, maskAssetId: sketch, prompt: 'x' }, 'VALIDATION_FAILED'],
      [{ type: 'generate', inputAssetId: sketch, prompt: 'x', params: { steps: 500 } }, 'VALIDATION_FAILED'],
      [{ type: 'generate', inputAssetId: sketch, prompt: 'x', extra: 1 }, 'VALIDATION_FAILED'],
      [{ type: 'generate', inputAssetId: '00000000-0000-4000-8000-000000000000', prompt: 'x' }, 'INPUT_INVALID'],
    ];
    for (const [body, code] of cases) {
      const res = await postJson(srv, '/api/jobs', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal((await json(res)).error.code, code, JSON.stringify(body));
    }
  });

  test('accept and discard are final and only apply to succeeded jobs', async () => {
    const job = await createJob(srv, { inputAssetId: sketch });
    await waitForStatus(srv, job.id, ['succeeded']);
    const accepted = await json(await postJson(srv, `/api/jobs/${job.id}/accept`));
    assert.equal(accepted.decision, 'accepted');
    assert.equal((await postJson(srv, `/api/jobs/${job.id}/accept`)).status, 200, 'idempotent');
    const flip = await postJson(srv, `/api/jobs/${job.id}/discard`);
    assert.equal(flip.status, 409);
    assert.equal((await json(flip)).error.code, 'DECISION_FINAL');
  });

  test('lists jobs by clientRef with cursor pagination', async () => {
    for (let i = 0; i < 3; i++) await createJob(srv, { inputAssetId: sketch, clientRef: 'paged' });
    const first = await json(await srv.fetch('/api/jobs?clientRef=paged&limit=2'));
    assert.equal(first.jobs.length, 2);
    assert.ok(first.nextCursor);
    const second = await json(await srv.fetch(`/api/jobs?clientRef=paged&limit=2&before=${first.nextCursor}`));
    assert.equal(second.jobs.length, 1);
    assert.equal(second.nextCursor, null);
    const ids = [...first.jobs, ...second.jobs].map((j: { id: string }) => j.id);
    assert.equal(new Set(ids).size, 3);
    assert.equal((await srv.fetch('/api/jobs?limit=0')).status, 400);
  });

  test('deleting a finished job removes its unshared result', async () => {
    const job = await createJob(srv, { inputAssetId: sketch, params: { seed: 991 } });
    const done = await waitForStatus(srv, job.id, ['succeeded']);
    assert.equal((await srv.fetch(`/api/jobs/${job.id}`, { method: 'DELETE' })).status, 204);
    assert.equal((await srv.fetch(`/api/jobs/${job.id}`)).status, 404);
    assert.equal((await srv.fetch(done.resultUrl)).status, 404);
  });
});

describe('queue control', () => {
  let srv: TestServer;
  let sketch: string;
  before(async () => {
    srv = await startTestServer({ MOCK_STEP_MS: '150', MAX_QUEUE: '3' });
    sketch = await uploadSketch(srv);
  });
  after(() => srv.close());

  test('cancels a queued job immediately and a running job cooperatively', async () => {
    const a = await createJob(srv, { inputAssetId: sketch });
    const b = await createJob(srv, { inputAssetId: sketch });
    assert.equal((await json(await srv.fetch(`/api/jobs/${b.id}`))).position, 1);

    const cb = await postJson(srv, `/api/jobs/${b.id}/cancel`);
    assert.equal(cb.status, 200);
    assert.equal((await json(cb)).status, 'canceled');

    await readSse(srv.url + a.eventsUrl, { until: (e) => e.event === 'progress' });
    const ca = await postJson(srv, `/api/jobs/${a.id}/cancel`);
    assert.equal(ca.status, 202);
    assert.equal((await json(ca)).cancelRequested, true);
    const { events } = await readSse(srv.url + a.eventsUrl);
    assert.equal(events.at(-1)!.event, 'canceled');
    const job = await json(await srv.fetch(`/api/jobs/${a.id}`));
    assert.equal(job.status, 'canceled');
    assert.equal(job.resultAssetId, null);
    assert.equal((await postJson(srv, `/api/jobs/${a.id}/accept`)).status, 409);
  });

  test('refuses new jobs when the queue is full', async () => {
    const jobs = [];
    for (let i = 0; i < 3; i++) jobs.push(await createJob(srv, { inputAssetId: sketch }));
    const res = await postJson(srv, '/api/jobs', { type: 'generate', inputAssetId: sketch, prompt: 'x' });
    assert.equal(res.status, 429);
    assert.equal((await json(res)).error.code, 'QUEUE_FULL');
    for (const j of jobs) await postJson(srv, `/api/jobs/${j.id}/cancel`);
    for (const j of jobs) await waitForStatus(srv, j.id, ['canceled', 'succeeded']);
  });

  test('retry creates a linked job, keeping the seed of a canceled job', async () => {
    const job = await createJob(srv, { inputAssetId: sketch, params: { seed: 1234 } });
    await postJson(srv, `/api/jobs/${job.id}/cancel`);
    await waitForStatus(srv, job.id, ['canceled']);
    const retry = await json(await postJson(srv, `/api/jobs/${job.id}/retry`));
    assert.equal(retry.retryOf, job.id);
    assert.equal(retry.params.seed, 1234);
    const done = await waitForStatus(srv, retry.id, ['succeeded']);
    const again = await json(await postJson(srv, `/api/jobs/${done.id}/retry`, { seed: 5 }));
    assert.equal(again.params.seed, 5);
    await waitForStatus(srv, again.id, ['succeeded']);
    assert.equal((await postJson(srv, `/api/jobs/${again.id}/cancel`)).status, 409);
  });
});

describe('failures and recovery', () => {
  test('transient provider failures retry automatically, then fail with a code', async () => {
    const srv = await startTestServer({ MOCK_FAIL_RATE: '1', JOB_MAX_ATTEMPTS: '2' });
    try {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const { events } = await readSse(srv.url + job.eventsUrl);
      const types = events.map((e) => e.event);
      assert.equal(types.filter((t) => t === 'started').length, 2);
      assert.ok(types.includes('retrying'));
      assert.equal(types.at(-1), 'failed');
      assert.deepEqual(events.at(-1)!.data.error, {
        code: 'MOCK_FAILURE',
        message: 'Simulated provider failure (MOCK_FAIL_RATE).',
        retryable: true,
      });
      const failed = await json(await srv.fetch(`/api/jobs/${job.id}`));
      assert.equal(failed.attempts, 2);
      assert.equal(failed.error.code, 'MOCK_FAILURE');
    } finally {
      await srv.close();
    }
  });

  test('automatic retries wait for the back-off delay', async () => {
    const srv = await startTestServer({ MOCK_FAIL_RATE: '1', JOB_MAX_ATTEMPTS: '2', RETRY_DELAY_MS: '300' });
    try {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const { events } = await readSse(srv.url + job.eventsUrl);
      assert.equal(events.find((e) => e.event === 'retrying')!.data.delayMs, 300);
      const failed = await json(await srv.fetch(`/api/jobs/${job.id}`));
      assert.equal(failed.status, 'failed');
      // startedAt belongs to the second attempt, which had to wait out the delay.
      const gap = Date.parse(failed.startedAt) - Date.parse(failed.createdAt);
      assert.ok(gap >= 280, `second attempt started ${gap} ms after creation`);
    } finally {
      await srv.close();
    }
  });

  test('shutdown requeues the running job and a restart finishes it', async () => {
    const first = await startTestServer({ MOCK_STEP_MS: '300' });
    const job = await createJob(first, { inputAssetId: await uploadSketch(first) });
    await waitForStatus(first, job.id, ['running']);
    await first.close({ keepFiles: true });

    const second = await startTestServer({ MOCK_STEP_MS: '5' }, first.dir);
    try {
      const { events } = await readSse(second.url + job.eventsUrl);
      const types = events.map((e) => e.event);
      assert.ok(types.includes('requeued'));
      assert.equal(types.at(-1), 'succeeded');
      assert.equal((await json(await second.fetch(`/api/jobs/${job.id}`))).attempts, 1, 'shutdown refunds the attempt');
    } finally {
      await second.close();
    }
  });

  test('after a crash, running jobs resume or fail when out of attempts', async () => {
    const first = await startTestServer({}, undefined, { autoStart: false });
    const sketch = await uploadSketch(first);
    const a = await createJob(first, { inputAssetId: sketch });
    const b = await createJob(first, { inputAssetId: sketch });
    await first.close({ keepFiles: true });

    // Simulate a crash mid-job: rows left in 'running'.
    const db = new DatabaseSync(path.join(first.dir, 'data', 'sketchforge.db'));
    db.prepare("UPDATE jobs SET status = 'running', attempts = 1 WHERE id = ?").run(a.id);
    db.prepare("UPDATE jobs SET status = 'running', attempts = 2 WHERE id = ?").run(b.id);
    db.close();

    const second = await startTestServer({}, first.dir);
    try {
      assert.equal((await waitForStatus(second, a.id, ['succeeded', 'failed'])).status, 'succeeded');
      const fb = await json(await second.fetch(`/api/jobs/${b.id}`));
      assert.equal(fb.status, 'failed');
      assert.equal(fb.error.code, 'INTERRUPTED');
    } finally {
      await second.close();
    }
  });
});
