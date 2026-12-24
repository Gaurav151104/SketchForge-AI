import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { classifyConnectionError } from '../../src/providers/comfyui/client.ts';
import { createJob, uploadSketch } from '../fixtures.ts';
import { startFakeComfy, type FakeComfy, type FakeComfyOptions } from '../fakeComfy.ts';
import { json, readSse, startTestServer, waitForStatus, type TestServer } from '../helpers.ts';

async function withComfy(fakeOpts: FakeComfyOptions, env: Record<string, string>, fn: (srv: TestServer, fake: FakeComfy) => Promise<void>) {
  const fake = await startFakeComfy(fakeOpts);
  let srv: TestServer;
  try {
    srv = await startTestServer({ PROVIDER: 'comfyui', COMFYUI_URL: fake.url, COMFYUI_POLL_MS: '50', ...env });
  } catch (err) {
    await fake.close();
    throw err;
  }
  try {
    await fn(srv, fake);
  } finally {
    await srv.close();
    await fake.close();
  }
}

async function deadUrl(): Promise<string> {
  const s = http.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return `http://127.0.0.1:${port}`;
}

describe('connection diagnostics', () => {
  test('classifies fetch failures into actionable problems', () => {
    const wrap = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
    assert.equal(classifyConnectionError(wrap('ECONNREFUSED')), 'refused');
    assert.equal(classifyConnectionError(wrap('ECONNRESET')), 'reset');
    assert.equal(classifyConnectionError(wrap('UND_ERR_CONNECT_TIMEOUT')), 'timeout');
    assert.equal(classifyConnectionError(Object.assign(new Error('x'), { name: 'TimeoutError' })), 'timeout');
    assert.equal(classifyConnectionError(wrap('ENOTFOUND')), 'dns');
    assert.equal(classifyConnectionError(new Error('?')), 'network');
  });

  test('a ready ComfyUI reports GPU, RAM, queue and no recommendations', async () => {
    await withComfy({}, {}, async (srv) => {
      const d = await json(await srv.fetch('/api/diagnostics'));
      assert.equal(d.provider.name, 'comfyui');
      assert.equal(d.provider.reachable, true);
      assert.equal(d.provider.ready, true);
      assert.equal(typeof d.provider.latencyMs, 'number');
      assert.deepEqual(d.provider.details.device, { name: 'cuda:0 NVIDIA GeForce RTX 2050', type: 'cuda', vramTotalMb: 4096, vramFreeMb: 3072 });
      assert.deepEqual(d.provider.details.ram, { totalMb: 12288, freeMb: 6144 });
      assert.deepEqual(d.provider.details.missingModels, []);
      assert.deepEqual(d.provider.details.missingNodes, []);
      assert.deepEqual(d.provider.details.queue, { running: 0, pending: 0 });
      assert.deepEqual(d.provider.recommendations, []);
      assert.equal(typeof d.backend.memoryMb.rss, 'number');
      assert.equal(typeof d.backend.storage.freeDiskMb, 'number');
      assert.equal(JSON.stringify(d).includes(srv.dir), false, 'no local paths leak into diagnostics');
    });
  });

  test('flags missing nodes, missing --lowvram, oversized renders and low RAM', async () => {
    await withComfy(
      { missingNodes: ['InpaintModelConditioning'], argv: ['main.py'], ramFreeMb: 1024 },
      { COMFYUI_MAX_SIDE: '1024' },
      async (srv) => {
        const d = await json(await srv.fetch('/api/diagnostics'));
        assert.equal(d.provider.ready, false);
        assert.deepEqual(d.provider.details.missingNodes, ['InpaintModelConditioning']);
        const recs = d.provider.recommendations.join('\n');
        assert.match(recs, /Update ComfyUI.*InpaintModelConditioning/);
        assert.match(recs, /restart ComfyUI with --lowvram/);
        assert.match(recs, /COMFYUI_MAX_SIDE=768/);
        assert.match(recs, /COMFYUI_FREE_MEMORY_AFTER_JOB=true/);
      },
    );
  });

  test('an unreachable ComfyUI explains how to start it', async () => {
    const srv = await startTestServer({ PROVIDER: 'comfyui', COMFYUI_URL: await deadUrl() });
    try {
      const d = await json(await srv.fetch('/api/diagnostics'));
      assert.equal(d.provider.reachable, false);
      assert.equal(d.provider.details.problem, 'refused');
      assert.match(d.provider.summary, /not running \(connection refused\)/);
      assert.match(d.provider.recommendations[0], /python main\.py --listen 127\.0\.0\.1 --port 8188 --lowvram/);
    } finally {
      await srv.close();
    }
  });

  test('the mock provider has diagnostics too', async () => {
    const srv = await startTestServer();
    try {
      const d = await json(await srv.fetch('/api/diagnostics'));
      assert.equal(d.provider.name, 'mock');
      assert.equal(d.provider.ready, true);
      assert.equal(d.backend.queue.waitingForProvider, false);
    } finally {
      await srv.close();
    }
  });
});

describe('recovery', () => {
  test('dropped connections mid-job are ridden out without failing the attempt', async () => {
    await withComfy({ historyResets: 3, steps: 3 }, { COMFYUI_POLL_ERROR_TOLERANCE_MS: '5000' }, async (srv) => {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
      assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
      assert.equal(done.attempts, 1);
    });
  });

  test('an outage longer than the tolerance fails the attempt as PROVIDER_UNAVAILABLE', async () => {
    await withComfy({ historyResets: 1000 }, { COMFYUI_POLL_ERROR_TOLERANCE_MS: '200', JOB_MAX_ATTEMPTS: '1' }, async (srv) => {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
      assert.equal(done.error.code, 'PROVIDER_UNAVAILABLE');
      assert.match(done.error.message, /dropped the connection/);
    });
  });

  test('a prompt ComfyUI forgot is detected as lost instead of waiting for the job timeout', async () => {
    await withComfy({ forget: true }, { COMFYUI_LOST_JOB_GRACE_MS: '150', JOB_MAX_ATTEMPTS: '1' }, async (srv) => {
      const started = Date.now();
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
      assert.equal(done.error.code, 'PROVIDER_LOST_JOB');
      assert.equal(done.error.retryable, true);
      assert.ok(Date.now() - started < 5000);
    });
  });

  test('ComfyUI restarting mid-job: the job is retried once it is back, and succeeds', async () => {
    await withComfy(
      { steps: 30, stepMs: 30 },
      { COMFYUI_LOST_JOB_GRACE_MS: '100', COMFYUI_POLL_ERROR_TOLERANCE_MS: '300', PROVIDER_RECOVERY_WAIT_MS: '10000', JOB_MAX_ATTEMPTS: '2' },
      async (srv, fake) => {
        const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
        await readSse(`${srv.url}/api/jobs/${job.id}/events`, { until: (e) => e.event === 'progress' && e.data.phase === 'sampling' });
        await fake.restart(1200); // longer than the poll tolerance: the first attempt fails
        const { events } = await readSse(`${srv.url}/api/jobs/${job.id}/events`, { timeoutMs: 20000 });
        const types = events.map((e) => e.event);
        assert.ok(types.includes('retrying'), types.join(','));
        assert.equal(types.at(-1), 'succeeded', JSON.stringify(events.at(-1)));
        const done = await json(await srv.fetch(`/api/jobs/${job.id}`));
        assert.equal(done.attempts, 2);
        assert.equal(fake.prompts.length, 1, 'the retry ran on the restarted server');
      },
    );
  });

  test('frees ComfyUI memory after each job when configured', async () => {
    await withComfy({}, { COMFYUI_FREE_MEMORY_AFTER_JOB: 'true' }, async (srv, fake) => {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      await waitForStatus(srv, job.id, ['succeeded']);
      assert.deepEqual(fake.frees, [{ unload_models: true, free_memory: true }]);
      const d = await json(await srv.fetch('/api/diagnostics'));
      assert.equal(d.provider.details.lastJob.ok, true);
      assert.equal(d.provider.details.freeMemoryAfterJob, true);
    });
  });

  test('without the option, models stay loaded between jobs', async () => {
    await withComfy({}, {}, async (srv, fake) => {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      await waitForStatus(srv, job.id, ['succeeded']);
      assert.deepEqual(fake.frees, []);
    });
  });
});
