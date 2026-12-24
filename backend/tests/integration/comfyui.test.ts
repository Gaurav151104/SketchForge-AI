import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import sharp from 'sharp';
import { createJob, maskPng, postJson, rgbaToPng, sketchRgba, upload, uploadSketch } from '../fixtures.ts';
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
    const uploaded = await sharp(fake.uploads.get(wf['2']!.inputs.image)!).metadata();
    assert.deepEqual([uploaded.width, uploaded.height], [768, 512]);
    // Defaults: studio workflow, starting from a page that is white around the drawing and grey inside it.
    assert.equal(wf['8']!.class_type, 'LoadImage');
    const page = await sharp(fake.uploads.get(wf['8']!.inputs.image as string)!).greyscale().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([page.info.width, page.info.height], [768, 512]);
    assert.equal(page.data[5 * 768 + 5], 255, 'page corner is white');
    assert.equal(page.data[256 * 768 + 384], 128, 'inside the ellipse is neutral grey');
    assert.deepEqual(wf['9']!.inputs.latent_image, ['12', 0]);
    assert.equal(wf['9']!.inputs.denoise, 0.97);

    const done = await json(await srv.fetch(`/api/jobs/${job.id}`));
    assert.deepEqual(done.params, { seed: 321, steps: 12, strength: 0.6, cleanup: true, background: 'studio' });
    const meta = await sharp(Buffer.from(await (await srv.fetch(done.resultUrl)).arrayBuffer())).metadata();
    assert.deepEqual([meta.width, meta.height], [1200, 800]);
  });

  test('cleanup removes faint guide lines from the sketch ControlNet sees; background scene keeps the original workflow', async () => {
    // Ellipse outline plus a faint construction line across the whole page.
    const data = sketchRgba();
    for (let y = 39; y <= 41; y++) for (let x = 0; x < 1200; x++) data.fill(200, (y * 1200 + x) * 4, (y * 1200 + x) * 4 + 3);
    const guided = (await json(await upload(srv, 'sketch', await rgbaToPng(data)))).id;
    const faintRow = async (name: string) => {
      const { data: g, info } = await sharp(fake.uploads.get(name)!).greyscale().raw().toBuffer({ resolveWithObject: true });
      const y = Math.round((40 * info.height) / 800);
      return Math.min(...g.subarray(y * info.width, (y + 1) * info.width));
    };

    for (const [params, expectLine, latentNode] of [
      [{}, false, 'LoadImage'],
      [{ cleanup: false, background: 'scene' }, true, 'EmptyLatentImage'],
    ] as const) {
      const job = await createJob(srv, { inputAssetId: guided, params });
      const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
      assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
      const wf = fake.prompts.at(-1)!.workflow;
      assert.equal(wf['8']!.class_type, latentNode);
      const darkest = await faintRow(wf['2']!.inputs.image as string);
      if (expectLine) assert.ok(darkest < 230, `guide line kept when cleanup is off (${darkest})`);
      else assert.equal(darkest, 255, 'guide line removed');
    }
  });

  test('a photo (not a line drawing) is sent unchanged and rendered as a scene', async () => {
    const photo = Buffer.alloc(1200 * 800 * 4);
    for (let i = 0; i < 1200 * 800; i++) photo.set([(i * 7) % 180, (i * 13) % 160, (i * 3) % 140, 255], i * 4);
    const id = (await json(await upload(srv, 'sketch', await rgbaToPng(photo)))).id;
    const job = await createJob(srv, { inputAssetId: id });
    const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
    const wf = fake.prompts.at(-1)!.workflow;
    assert.equal(wf['8']!.class_type, 'EmptyLatentImage');
    const sent = await sharp(fake.uploads.get(wf['2']!.inputs.image as string)!).metadata();
    assert.equal(sent.channels, 4, 'colour image passed through, not the greyscale cleanup');
  });

  test('edit-only and generate-only params are rejected on the wrong job type', async () => {
    const mask = await json(await upload(srv, 'mask', await maskPng({ left: 10, top: 10, width: 50, height: 50 })));
    const bad = [
      { type: 'generate', inputAssetId: sketch, prompt: 'x', params: { detail: 0.5 } },
      { type: 'edit', inputAssetId: sketch, maskAssetId: mask.id, prompt: 'x', params: { cleanup: false } },
      { type: 'edit', inputAssetId: sketch, maskAssetId: mask.id, prompt: 'x', params: { background: 'scene' } },
      { type: 'generate', inputAssetId: sketch, prompt: 'x', params: { editMode: 'inpaint' } },
      { type: 'edit', inputAssetId: sketch, maskAssetId: mask.id, prompt: 'x', params: { editMode: 'erase' } },
      { type: 'generate', inputAssetId: sketch, prompt: 'x', params: { background: 'beach' } },
    ];
    for (const body of bad) assert.equal((await postJson(srv, '/api/jobs', body)).status, 400, JSON.stringify(body));
  });

  test('edit sends the scaled crop and mask to the inpaint workflow and protects other pixels', async () => {
    const rect = { left: 400, top: 250, width: 200, height: 120 };
    const mask = await json(await upload(srv, 'mask', await maskPng(rect)));
    const job = await createJob(srv, {
      type: 'edit',
      inputAssetId: sketch,
      maskAssetId: mask.id,
      params: { strength: 0.45, editMode: 'inpaint' },
    });
    const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));

    const wf = fake.prompts.at(-1)!.workflow;
    assert.equal(wf['6']!.class_type, 'InpaintModelConditioning');
    assert.equal(wf['7']!.inputs.denoise, 0.45);
    assert.equal(wf['4']!.inputs.text, '(a satin desk lamp:1.3)', 'the edit request is weighted against the context');
    assert.equal(wf['1']!.inputs.ckpt_name, 'sd-v1-5-inpainting.ckpt');
    assert.equal(wf['3']!.inputs.channel, 'red');
    const img = await sharp(fake.uploads.get(wf['2']!.inputs.image)!).metadata();
    const msk = await sharp(fake.uploads.get(wf['3']!.inputs.image)!).metadata();
    // 200×120 selection + 48 px context = 296×216, scaled to the pixel count of a 768 × 512 render.
    assert.deepEqual([img.width, img.height], [736, 536]);
    assert.deepEqual([msk.width, msk.height], [736, 536]);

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

  test('edits default to restyle: base model, Canny edges into the lineart ControlNet, latent noise mask', async () => {
    const mask = await json(await upload(srv, 'mask', await maskPng({ left: 300, top: 200, width: 300, height: 200 })));
    const job = await createJob(srv, { type: 'edit', inputAssetId: sketch, maskAssetId: mask.id, prompt: 'orange sole' });
    assert.equal(job.params.editMode, 'restyle');
    const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
    const wf = fake.prompts.at(-1)!.workflow;
    assert.equal(wf['1']!.inputs.ckpt_name, 'v1-5-pruned-emaonly-fp16.safetensors');
    assert.equal(wf['13']!.class_type, 'Canny');
    assert.deepEqual(wf['15']!.inputs.image, ['13', 0]);
    assert.equal(wf['14']!.inputs.control_net_name, 'control_v11p_sd15_lineart_fp16.safetensors');
    assert.deepEqual(wf['7']!.inputs.latent_image, ['10', 0]);
    assert.equal(job.params.colorGuide, true);
    // A named colour pre-tints the selection, so the model refines it at reduced denoise.
    assert.equal(wf['7']!.inputs.denoise, 0.55);
    assert.equal(wf['4']!.inputs.text, '(orange sole:1.3)');
    const crop = await sharp(fake.uploads.get(wf['2']!.inputs.image)!).raw().toBuffer({ resolveWithObject: true });
    const centre = ((crop.info.height >> 1) * crop.info.width + (crop.info.width >> 1)) * crop.info.channels;
    const [r, g, b] = [crop.data[centre]!, crop.data[centre + 1]!, crop.data[centre + 2]!];
    assert.ok(r > g + 60 && g > b, `selection pre-tinted orange, got ${r},${g},${b}`);
    // The returned render is pulled to the requested colour inside the selection only.
    const result = await sharp(Buffer.from(await (await srv.fetch(done.resultUrl)).arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => Array.from(result.data.subarray((y * 1200 + x) * result.info.channels, (y * 1200 + x) * result.info.channels + 3));
    const [rr = 0, rg = 0, rb = 0] = at(450, 300);
    assert.ok(rr > rb + 40, `result inside the selection is warm, got ${rr},${rg},${rb}`);
  });

  test('without a colour in the prompt, or with colorGuide false, the selection is redrawn at full denoise', async () => {
    const mask = await json(await upload(srv, 'mask', await maskPng({ left: 300, top: 200, width: 300, height: 200 })));
    for (const body of [{ prompt: 'add a metal buckle' }, { prompt: 'orange sole', params: { colorGuide: false } }]) {
      const job = await createJob(srv, { type: 'edit', inputAssetId: sketch, maskAssetId: mask.id, ...body });
      const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
      assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
      assert.equal(fake.prompts.at(-1)!.workflow['7']!.inputs.denoise, 1, JSON.stringify(body));
    }
    assert.equal((await postJson(srv, '/api/jobs', { type: 'generate', inputAssetId: sketch, prompt: 'x', params: { colorGuide: true } })).status, 400);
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
