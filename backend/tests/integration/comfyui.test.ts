import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import sharp from 'sharp';
import { createJob, maskPng, postJson, upload, uploadSketch } from '../fixtures.ts';
import { startFakeComfy, type FakeComfy, type FakeComfyOptions } from '../fakeComfy.ts';
import { json, readSse, startTestServer, waitForStatus, type TestServer } from '../helpers.ts';

async function withComfy(fakeOpts: FakeComfyOptions, env: Record<string, string>, fn: (srv: TestServer, fake: FakeComfy) => Promise<void>) {
  const fake = await startFakeComfy(fakeOpts);
  const srv = await startTestServer({ PROVIDER: 'comfyui', COMFYUI_URL: fake.url, COMFYUI_POLL_MS: '50', ...env });
  try {
    await fn(srv, fake);
  } finally {
    await srv.close();
    await fake.close();
  }
}

/** A port nothing listens on. */
async function deadUrl(): Promise<string> {
  const s = http.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return `http://127.0.0.1:${port}`;
}

describe('ComfyUI provider against a fake server', () => {
  let fake: FakeComfy;
  let srv: TestServer;
  let sketch: string;
  before(async () => {
    fake = await startFakeComfy();
    srv = await startTestServer({ PROVIDER: 'comfyui', COMFYUI_URL: fake.url, COMFYUI_POLL_MS: '50' });
    sketch = await uploadSketch(srv);
  });
  after(async () => {
    await srv.close();
    await fake.close();
  });

  test('status reports a ready ComfyUI with GPU details', async () => {
    const status = await json(await srv.fetch('/api/status'));
    assert.equal(status.provider.name, 'comfyui');
    assert.equal(status.provider.ok, true);
    assert.equal(status.provider.info.device, 'cuda:0 NVIDIA GeForce RTX 2050');
    assert.equal(status.provider.info.vramTotalMb, 4096);
    assert.equal(status.provider.capabilities.local, true);
  });

  test('generate binds the workflow, streams WebSocket progress and returns a canvas-sized result', async () => {
    const job = await createJob(srv, {
      inputAssetId: sketch,
      prompt: 'matte black running shoe',
      negativePrompt: 'text',
      params: { seed: 321, steps: 12, strength: 0.6 },
    });
    assert.equal(job.provider, 'comfyui');
    const { events } = await readSse(srv.url + job.eventsUrl);
    assert.equal(events.at(-1)!.event, 'succeeded', JSON.stringify(events.at(-1)));
    const sampling = events.filter((e) => e.event === 'progress' && e.data.phase === 'sampling');
    assert.deepEqual(sampling.map((e) => e.data.step), [1, 2, 3, 4]);

    const wf = fake.prompts.at(-1)!.workflow;
    assert.equal(wf['5']!.inputs.text, 'matte black running shoe');
    assert.equal(wf['6']!.inputs.text, 'text');
    assert.equal(wf['9']!.inputs.seed, 321);
    assert.equal(wf['9']!.inputs.steps, 12);
    assert.equal(wf['7']!.inputs.strength, 0.6);
    assert.equal(wf['1']!.inputs.ckpt_name, 'v1-5-pruned-emaonly-fp16.safetensors');
    assert.equal(wf['4']!.inputs.control_net_name, 'control_v11p_sd15_lineart_fp16.safetensors');
    assert.deepEqual([wf['8']!.inputs.width, wf['8']!.inputs.height], [768, 512]);
    const uploaded = await sharp(fake.uploads.get(wf['2']!.inputs.image)!).metadata();
    assert.deepEqual([uploaded.width, uploaded.height], [768, 512]);

    const done = await json(await srv.fetch(`/api/jobs/${job.id}`));
    const meta = await sharp(Buffer.from(await (await srv.fetch(done.resultUrl)).arrayBuffer())).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 800]);
  });

  test('edit sends the scaled crop and mask to the inpaint workflow and protects other pixels', async () => {
    const rect = { left: 400, top: 250, width: 200, height: 120 };
    const mask = await json(await upload(srv, 'mask', await maskPng(rect)));
    const job = await createJob(srv, { type: 'edit', inputAssetId: sketch, maskAssetId: mask.id, params: { strength: 0.45 } });
    const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));

    const wf = fake.prompts.at(-1)!.workflow;
    assert.equal(wf['7']!.inputs.denoise, 0.45);
    assert.equal(wf['4']!.inputs.text, '(a satin desk lamp:1.3)', 'the edit request is weighted against the context');
    assert.equal(wf['1']!.inputs.ckpt_name, 'sd-v1-5-inpainting.ckpt');
    assert.equal(wf['3']!.inputs.channel, 'red');
    const img = await sharp(fake.uploads.get(wf['2']!.inputs.image)!).metadata();
    const msk = await sharp(fake.uploads.get(wf['3']!.inputs.image)!).metadata();
    // 200×120 selection + 48 px context = 296×216, scaled so the long side is 768.
    assert.deepEqual([img.width, img.height], [768, 560]);
    assert.deepEqual([msk.width, msk.height], [768, 560]);

    const raw = async (url: string) =>
      (await sharp(Buffer.from(await (await srv.fetch(url)).arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true })).data;
    const [a, b] = [await raw(`/api/assets/${sketch}`), await raw(done.resultUrl)];
    let protectedDiff = 0;
    for (let p = 0; p < 1200 * 800; p++) {
      const x = p % 1200,
        y = Math.floor(p / 1200);
      const inside = x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
      if (!inside && a.readUInt32BE(p * 4) !== b.readUInt32BE(p * 4)) protectedDiff++;
    }
    assert.equal(protectedDiff, 0);
  });
});

describe('ComfyUI failure handling', () => {
  test('falls back to polling when the WebSocket is unavailable', async () => {
    await withComfy({ webSocket: false }, {}, async (srv) => {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      assert.equal((await waitForStatus(srv, job.id, ['succeeded', 'failed'])).status, 'succeeded');
    });
  });

  test('cancel interrupts and dequeues the ComfyUI prompt', async () => {
    await withComfy({ steps: 20, stepMs: 100 }, {}, async (srv, fake) => {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      await readSse(srv.url + job.eventsUrl, { until: (e) => e.event === 'progress' && e.data.phase === 'sampling' });
      assert.equal((await postJson(srv, `/api/jobs/${job.id}/cancel`)).status, 202);
      assert.equal((await waitForStatus(srv, job.id, ['canceled', 'failed', 'succeeded'])).status, 'canceled');
      const promptId = fake.prompts[0]!.id;
      assert.deepEqual(fake.interrupts, [{ prompt_id: promptId }]);
      assert.deepEqual(fake.deletes, [{ delete: [promptId] }]);
    });
  });

  test('a rejected workflow fails once with the node errors and is not retried', async () => {
    await withComfy({ fail: 'validation' }, {}, async (srv) => {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const done = await waitForStatus(srv, job.id, ['failed', 'succeeded']);
      assert.equal(done.error.code, 'WORKFLOW_INVALID');
      assert.match(done.error.message, /Value not in list.*missing\.safetensors/);
      assert.equal(done.attempts, 1);
    });
  });

  test('an execution error (GPU out of memory) is reported with a hint', async () => {
    await withComfy({ fail: 'execution' }, {}, async (srv) => {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const done = await waitForStatus(srv, job.id, ['failed', 'succeeded']);
      assert.equal(done.error.code, 'PROVIDER_EXECUTION_FAILED');
      assert.match(done.error.message, /CUDA out of memory.*--lowvram/);
    });
  });

  test('missing models make status not ok', async () => {
    await withComfy({ checkpoints: ['other.safetensors'], controlnets: [] }, {}, async (srv) => {
      const status = await json(await srv.fetch('/api/status'));
      assert.equal(status.provider.ok, false);
      assert.match(status.provider.detail, /v1-5-pruned-emaonly-fp16\.safetensors.*control_v11p_sd15_lineart_fp16/);
    });
  });

  test('an unreachable ComfyUI is retried, then fails as PROVIDER_UNAVAILABLE', async () => {
    const srv = await startTestServer({ PROVIDER: 'comfyui', COMFYUI_URL: await deadUrl(), JOB_MAX_ATTEMPTS: '2' });
    try {
      const status = await json(await srv.fetch('/api/status'));
      assert.equal(status.provider.ok, false);
      assert.match(status.provider.detail, /is not running \(connection refused\)/);
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const done = await waitForStatus(srv, job.id, ['failed', 'succeeded']);
      assert.equal(done.error.code, 'PROVIDER_UNAVAILABLE');
      assert.equal(done.error.retryable, true);
      assert.equal(done.attempts, 2);
    } finally {
      await srv.close();
    }
  });
});
