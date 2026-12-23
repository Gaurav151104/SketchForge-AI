import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { maskPng, postJson, upload, uploadSketch } from '../fixtures.ts';
import { json, startTestServer, waitForStatus } from '../helpers.ts';

describe('resending POST /jobs with a requestId', () => {
  test('returns the original job instead of creating a second one', async () => {
    const srv = await startTestServer();
    try {
      const inputAssetId = await uploadSketch(srv);
      const body = { type: 'generate', inputAssetId, prompt: 'lamp', clientRef: 'doc-1', requestId: 'req-0001-abcdef' };
      const first = await postJson(srv, '/api/jobs', body);
      assert.equal(first.status, 202);
      const job = await json(first);
      const again = await postJson(srv, '/api/jobs', body);
      assert.equal(again.status, 200);
      assert.equal(again.headers.get('location'), `/api/jobs/${job.id}`);
      assert.equal((await json(again)).id, job.id);
      // Still the same job after it finished, so a late resend never starts new work.
      await waitForStatus(srv, job.id, ['succeeded']);
      const late = await json(await postJson(srv, '/api/jobs', body));
      assert.equal(late.id, job.id);
      assert.equal(late.status, 'succeeded');
      const list = await json(await srv.fetch('/api/jobs?clientRef=doc-1'));
      assert.equal(list.jobs.length, 1);
      // Without a requestId every request is new work, as before.
      const { requestId: _omit, ...plain } = body;
      assert.equal((await postJson(srv, '/api/jobs', plain)).status, 202);
      assert.equal((await postJson(srv, '/api/jobs', plain)).status, 202);
    } finally {
      await srv.close();
    }
  });

  test('concurrent resends create one job', async () => {
    const srv = await startTestServer();
    try {
      const inputAssetId = await uploadSketch(srv);
      const mask = await json(await upload(srv, 'mask', await maskPng({ left: 100, top: 100, width: 200, height: 200 })));
      const body = { type: 'edit', inputAssetId, maskAssetId: mask.id, prompt: 'suede', requestId: 'req-concurrent-1' };
      const replies = await Promise.all(Array.from({ length: 5 }, () => postJson(srv, '/api/jobs', body)));
      const ids = new Set(await Promise.all(replies.map(async (r) => (await json(r)).id)));
      assert.equal(ids.size, 1);
      assert.deepEqual(replies.map((r) => r.status).sort(), [200, 200, 200, 200, 202]);
    } finally {
      await srv.close();
    }
  });

  test('a replay is answered even when new work would be refused', async () => {
    const srv = await startTestServer({ MAX_QUEUE: '1', MOCK_STEP_MS: '200' });
    try {
      const inputAssetId = await uploadSketch(srv);
      const body = { type: 'generate', inputAssetId, prompt: 'lamp', requestId: 'req-full-queue' };
      const job = await json(await postJson(srv, '/api/jobs', body));
      const other = await postJson(srv, '/api/jobs', { ...body, requestId: 'req-other-0001' });
      assert.equal(other.status, 429);
      const again = await postJson(srv, '/api/jobs', body);
      assert.equal(again.status, 200);
      assert.equal((await json(again)).id, job.id);
    } finally {
      await srv.close();
    }
  });

  test('reusing a requestId for different work is a conflict, and bad keys are rejected', async () => {
    const srv = await startTestServer();
    try {
      const inputAssetId = await uploadSketch(srv);
      const body = { type: 'generate', inputAssetId, prompt: 'lamp', requestId: 'req-reused-001' };
      assert.equal((await postJson(srv, '/api/jobs', body)).status, 202);
      const reused = await postJson(srv, '/api/jobs', { ...body, prompt: 'chair' });
      assert.equal(reused.status, 409);
      assert.equal((await json(reused)).error.code, 'REQUEST_ID_REUSED');
      for (const requestId of ['short', 'has space in it', '../../etc/passwd', 'x'.repeat(101)]) {
        const bad = await postJson(srv, '/api/jobs', { ...body, requestId });
        assert.equal(bad.status, 400, requestId);
      }
    } finally {
      await srv.close();
    }
  });

  test('an existing database gains the column on upgrade and keeps its jobs', async () => {
    const srv = await startTestServer();
    const dir = srv.dir;
    let id = '';
    try {
      const inputAssetId = await uploadSketch(srv);
      id = (await json(await postJson(srv, '/api/jobs', { type: 'generate', inputAssetId, prompt: 'lamp' }))).id;
      await waitForStatus(srv, id, ['succeeded']);
    } finally {
      await srv.close({ keepFiles: true });
    }
    // Simulate a database created before migration 002.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(`${dir}/data/sketchforge.db`);
    db.exec(
      'DROP INDEX jobs_request; ALTER TABLE jobs DROP COLUMN request_id; DROP TABLE canceled_requests; DELETE FROM schema_migrations WHERE version >= 2;',
    );
    db.close();
    const again = await startTestServer({}, dir);
    try {
      assert.equal((await json(await again.fetch(`/api/jobs/${id}`))).status, 'succeeded');
      const cols = (again.ctx.db.prepare('PRAGMA table_info(jobs)').all() as { name: string }[]).map((c) => c.name);
      assert.ok(cols.includes('request_id'));
      assert.equal(again.ctx.jobs.isRequestCanceled('req-anything-1'), false);
    } finally {
      await again.close();
    }
  });
});

describe('cancelling a request whose reply was lost', () => {
  const cancelRequest = (srv: Awaited<ReturnType<typeof startTestServer>>, requestId: string) =>
    postJson(srv, `/api/jobs/requests/${requestId}/cancel`);

  test('before the job exists: a late POST with that requestId creates nothing', async () => {
    const srv = await startTestServer();
    try {
      const inputAssetId = await uploadSketch(srv);
      const res = await cancelRequest(srv, 'req-lost-0001');
      assert.equal(res.status, 200);
      assert.deepEqual(await json(res), { requestId: 'req-lost-0001', job: null });
      const late = await postJson(srv, '/api/jobs', { type: 'generate', inputAssetId, prompt: 'lamp', requestId: 'req-lost-0001' });
      assert.equal(late.status, 409);
      assert.equal((await json(late)).error.code, 'REQUEST_CANCELED');
      assert.equal((await json(await srv.fetch('/api/jobs'))).jobs.length, 0);
      // Repeating the cancel is harmless; a fresh requestId still works.
      assert.equal((await cancelRequest(srv, 'req-lost-0001')).status, 200);
      assert.equal((await postJson(srv, '/api/jobs', { type: 'generate', inputAssetId, prompt: 'lamp', requestId: 'req-new-0001' })).status, 202);
    } finally {
      await srv.close();
    }
  });

  test('an active job is cancelled, an undecided result discarded, a decided one left alone', async () => {
    const srv = await startTestServer({ MOCK_STEP_MS: '100' });
    try {
      const inputAssetId = await uploadSketch(srv);
      const create = async (requestId: string) =>
        json(await postJson(srv, '/api/jobs', { type: 'generate', inputAssetId, prompt: 'lamp', requestId }));
      const running = await create('req-running-1');
      await waitForStatus(srv, running.id, ['running']);
      const queued = await create('req-queued-01');
      assert.equal((await json(await cancelRequest(srv, 'req-queued-01'))).job.status, 'canceled');
      await cancelRequest(srv, 'req-running-1');
      assert.equal((await waitForStatus(srv, running.id, ['canceled', 'succeeded'])).status, 'canceled');
      assert.equal((await json(await srv.fetch(`/api/jobs/${queued.id}`))).startedAt, null);

      const done = await create('req-done-0001');
      await waitForStatus(srv, done.id, ['succeeded']);
      assert.equal((await json(await cancelRequest(srv, 'req-done-0001'))).job.decision, 'discarded');

      const kept = await create('req-kept-0001');
      await waitForStatus(srv, kept.id, ['succeeded']);
      await postJson(srv, `/api/jobs/${kept.id}/accept`);
      assert.equal((await json(await cancelRequest(srv, 'req-kept-0001'))).job.decision, 'accepted');
    } finally {
      await srv.close();
    }
  });

  test('a POST racing its cancellation never leaves a live job', async () => {
    const srv = await startTestServer({ MOCK_STEP_MS: '50' });
    try {
      const inputAssetId = await uploadSketch(srv);
      for (let i = 0; i < 10; i++) {
        const requestId = `req-race-${String(i).padStart(4, '0')}`;
        const [post] = await Promise.all([
          postJson(srv, '/api/jobs', { type: 'generate', inputAssetId, prompt: 'lamp', requestId }),
          cancelRequest(srv, requestId),
        ]);
        await cancelRequest(srv, requestId); // what the client's queued retry does
        if (post.status === 409) continue;
        const job = await waitForStatus(srv, (await json(post)).id, ['canceled', 'succeeded', 'failed']);
        assert.ok(job.status === 'canceled' || job.decision === 'discarded', `${requestId}: ${job.status}/${job.decision}`);
      }
      const live = (await json(await srv.fetch('/api/jobs?limit=100'))).jobs.filter(
        (j: any) => ['queued', 'running'].includes(j.status) || (j.status === 'succeeded' && !j.decision),
      );
      assert.deepEqual(live, []);
    } finally {
      await srv.close();
    }
  });

  test('bad requestIds are rejected and old cancellations expire with job retention', async () => {
    const srv = await startTestServer();
    try {
      for (const bad of ['short', 'a%20b%20c%20d%20e', '..%2F..%2Fetc%2Fpasswd'])
        assert.equal((await cancelRequest(srv, bad)).status, 400, bad);
      await cancelRequest(srv, 'req-expire-01');
      assert.equal(srv.ctx.jobs.isRequestCanceled('req-expire-01'), true);
      await srv.ctx.cleanup.run(Date.now() + 8 * 24 * 3_600_000);
      assert.equal(srv.ctx.jobs.isRequestCanceled('req-expire-01'), false);
    } finally {
      await srv.close();
    }
  });
});
