import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, test } from 'node:test';
import sharp from 'sharp';
import { BACKEND_ROOT } from '../../src/config.ts';
import {
  ProviderError,
  type EditRequest,
  type GenerateRequest,
  type ImageProvider,
  type ProviderContext,
  type ProviderOutput,
} from '../../src/providers/types.ts';
import { createJob, postJson, uploadSketch } from '../fixtures.ts';
import { json, readSse, startTestServer, waitForStatus, type TestServer } from '../helpers.ts';

/**
 * A provider whose every call blocks until the test releases it, so each race
 * is staged deterministically instead of by timing.
 */
class GateProvider implements ImageProvider {
  readonly name = 'mock';
  calls = 0;
  /** When false, the provider ignores abort and finishes anyway (a slow GPU step). */
  respectAbort = true;
  /** Throw a retryable error on the first n calls. */
  failFirst = 0;
  private waiters: (() => void)[] = [];
  private release: (() => void)[] = [];

  capabilities() {
    return { generate: true, edit: true, maxSide: 1200, local: true };
  }
  async health() {
    return { ok: true, reachable: true };
  }
  async diagnostics() {
    return { reachable: true, ready: true, summary: 'gate', details: {}, recommendations: [] };
  }
  /** Resolves when the next provider call has started. */
  started(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  finish(): void {
    this.release.shift()?.();
  }

  private async run(image: Buffer, ctx: ProviderContext): Promise<ProviderOutput> {
    this.calls++;
    this.waiters.shift()?.();
    if (this.calls <= this.failFirst) throw new ProviderError('MOCK_FAILURE', 'Staged failure.', { retryable: true });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    this.release.push(open);
    try {
      ctx.onProgress({ step: 1, total: 2, phase: 'sampling' });
      if (this.respectAbort) {
        await Promise.race([
          gate,
          new Promise<never>((_, reject) => {
            if (ctx.signal.aborted) reject(ctx.signal.reason);
            ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
          }),
        ]);
      } else {
        await gate;
      }
    } finally {
      // An aborted call must not leave its gate behind for the next finish().
      const i = this.release.indexOf(open);
      if (i >= 0) this.release.splice(i, 1);
    }
    return { image: await sharp(image).negate({ alpha: false }).png().toBuffer() };
  }
  generate(req: GenerateRequest, ctx: ProviderContext) {
    return this.run(req.image, ctx);
  }
  edit(req: EditRequest, ctx: ProviderContext) {
    return this.run(req.image, ctx);
  }
}

const terminalEvents = async (srv: TestServer, id: string) =>
  (await readSse(`${srv.url}/api/jobs/${id}/events`)).events.filter((e) => ['succeeded', 'failed', 'canceled'].includes(e.event));

describe('cancellation races', () => {
  let srv: TestServer;
  let gate: GateProvider;
  let sketch: string;
  before(async () => {
    gate = new GateProvider();
    srv = await startTestServer({ RETRY_DELAY_MS: '0' }, undefined, { provider: gate });
    sketch = await uploadSketch(srv);
  });
  after(() => srv.close());

  test('cancel arriving after completion gets 409 JOB_FINISHED and the candidate can still be discarded', async () => {
    const started = gate.started();
    const job = await createJob(srv, { inputAssetId: sketch });
    await started;
    gate.finish();
    await waitForStatus(srv, job.id, ['succeeded']);
    const res = await postJson(srv, `/api/jobs/${job.id}/cancel`);
    assert.equal(res.status, 409);
    assert.equal((await json(res)).error.code, 'JOB_FINISHED');
    assert.equal((await json(await postJson(srv, `/api/jobs/${job.id}/discard`))).decision, 'discarded');
    assert.deepEqual((await terminalEvents(srv, job.id)).map((e) => e.event), ['succeeded']);
  });

  test('cancel while the provider finishes regardless: job is canceled and the result never attached', async () => {
    gate.respectAbort = false;
    try {
      const started = gate.started();
      const job = await createJob(srv, { inputAssetId: sketch, params: { seed: 77 } });
      await started;
      assert.equal((await postJson(srv, `/api/jobs/${job.id}/cancel`)).status, 202);
      gate.finish(); // the provider returns an image after cancel was requested
      const done = await waitForStatus(srv, job.id, ['canceled', 'succeeded']);
      assert.equal(done.status, 'canceled');
      assert.equal(done.resultAssetId, null);
      assert.deepEqual((await terminalEvents(srv, job.id)).map((e) => e.event), ['canceled']);
      assert.equal((await postJson(srv, `/api/jobs/${job.id}/accept`)).status, 409);
      // The stored but unattached result is collected once its grace period passes.
      const summary = await srv.ctx.cleanup.run(Date.now() + 3_600_000);
      assert.ok(summary.assetsDeleted >= 1);
    } finally {
      gate.respectAbort = true;
    }
  });

  test('duplicate concurrent cancels produce exactly one canceled event', async () => {
    const started = gate.started();
    const job = await createJob(srv, { inputAssetId: sketch });
    await started;
    const responses = await Promise.all([1, 2, 3].map(() => postJson(srv, `/api/jobs/${job.id}/cancel`)));
    for (const r of responses) assert.ok([200, 202].includes(r.status), String(r.status));
    await waitForStatus(srv, job.id, ['canceled']);
    assert.equal((await postJson(srv, `/api/jobs/${job.id}/cancel`)).status, 200, 'idempotent once canceled');
    assert.deepEqual((await terminalEvents(srv, job.id)).map((e) => e.event), ['canceled']);
  });

  test('accept and a late cancel race: the decision wins and stays final', async () => {
    const started = gate.started();
    const job = await createJob(srv, { inputAssetId: sketch, params: { seed: 78 } });
    await started;
    gate.finish();
    await waitForStatus(srv, job.id, ['succeeded']);
    const [accept, cancel] = await Promise.all([
      postJson(srv, `/api/jobs/${job.id}/accept`),
      postJson(srv, `/api/jobs/${job.id}/cancel`),
    ]);
    assert.equal(accept.status, 200);
    assert.equal(cancel.status, 409);
    assert.equal((await json(await srv.fetch(`/api/jobs/${job.id}`))).decision, 'accepted');
  });

  test('a queued job canceled while the worker is busy never reaches the provider', async () => {
    const before = gate.calls;
    const started = gate.started();
    const a = await createJob(srv, { inputAssetId: sketch });
    const b = await createJob(srv, { inputAssetId: sketch });
    await started;
    assert.equal((await json(await postJson(srv, `/api/jobs/${b.id}/cancel`))).status, 'canceled');
    gate.finish();
    await waitForStatus(srv, a.id, ['succeeded']);
    await srv.ctx.queue.idle();
    assert.equal(gate.calls - before, 1);
    assert.equal((await json(await srv.fetch(`/api/jobs/${b.id}`))).status, 'canceled');
  });
});

describe('cancellation across retries and shutdown', () => {
  test('cancel during the retry back-off stops further attempts', async () => {
    const gate = new GateProvider();
    gate.failFirst = 1;
    const srv = await startTestServer({ RETRY_DELAY_MS: '2000' }, undefined, { provider: gate });
    try {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      await readSse(`${srv.url}/api/jobs/${job.id}/events`, { until: (e) => e.event === 'retrying' });
      const res = await postJson(srv, `/api/jobs/${job.id}/cancel`);
      assert.equal(res.status, 200);
      assert.equal((await json(res)).status, 'canceled');
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(gate.calls, 1);
    } finally {
      await srv.close();
    }
  });

  test('a cancel requested just before shutdown is honoured, not requeued, after restart', async () => {
    const gate = new GateProvider();
    gate.respectAbort = false;
    const first = await startTestServer({}, undefined, { provider: gate });
    const started = gate.started();
    const job = await createJob(first, { inputAssetId: await uploadSketch(first) });
    await started;
    assert.equal((await postJson(first, `/api/jobs/${job.id}/cancel`)).status, 202);
    const closing = first.close({ keepFiles: true });
    gate.finish();
    await closing;

    const second = await startTestServer({}, first.dir, { provider: new GateProvider() });
    try {
      const done = await json(await second.fetch(`/api/jobs/${job.id}`));
      assert.equal(done.status, 'canceled');
      assert.equal(done.resultAssetId, null);
    } finally {
      await second.close();
    }
  });
});

// The studio's own cancellation handling (dist/generation.mjs), run unmodified against this backend.
const studioClient = path.join(BACKEND_ROOT, '..', 'dist', 'generation.mjs');
describe('studio decision() against the real API', { skip: !existsSync(studioClient) && 'frontend not checked out' }, () => {
  let srv: TestServer;
  let gate: GateProvider;
  let sketch: string;
  let decision: (id: string, action: 'cancel' | 'accept' | 'discard') => Promise<any>;
  const realFetch = globalThis.fetch;
  before(async () => {
    gate = new GateProvider();
    srv = await startTestServer({}, undefined, { provider: gate });
    sketch = await uploadSketch(srv);
    // The client targets the fixed port 8787; route it to this test server instead.
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
      realFetch(String(input).replace('http://127.0.0.1:8787', srv.url), init)) as typeof fetch;
    ({ decision } = await import(pathToFileURL(studioClient).href));
  });
  after(async () => {
    globalThis.fetch = realFetch;
    await srv.close();
  });

  const finishedJob = async (seed: number) => {
    const started = gate.started();
    const job = await createJob(srv, { inputAssetId: sketch, params: { seed } });
    await started;
    gate.finish();
    await waitForStatus(srv, job.id, ['succeeded']);
    return job.id as string;
  };

  test('late cancel of an undecided success discards it', async () => {
    const id = await finishedJob(201);
    const out = await decision(id, 'cancel');
    assert.equal(out.decision, 'discarded');
    assert.equal((await json(await srv.fetch(`/api/jobs/${id}`))).decision, 'discarded');
  });

  test('late cancel of an accepted success is reported, not silently discarded', async () => {
    const id = await finishedJob(202);
    await decision(id, 'accept');
    await assert.rejects(decision(id, 'cancel'), /already succeeded/);
    assert.equal((await json(await srv.fetch(`/api/jobs/${id}`))).decision, 'accepted');
  });

  test('cancel of a running job and of an already canceled job both resolve', async () => {
    const started = gate.started();
    const job = await createJob(srv, { inputAssetId: sketch });
    await started;
    const first = await decision(job.id, 'cancel');
    assert.ok(['running', 'canceled'].includes(first.status));
    await waitForStatus(srv, job.id, ['canceled']);
    assert.equal((await decision(job.id, 'cancel')).status, 'canceled');
  });

  test('late cancel of a failed job resolves with the failure', async () => {
    gate.failFirst = gate.calls + 2; // fail every attempt of the next job
    const job = await createJob(srv, { inputAssetId: sketch });
    await waitForStatus(srv, job.id, ['failed']);
    gate.failFirst = 0;
    assert.equal((await decision(job.id, 'cancel')).status, 'failed');
  });
});
