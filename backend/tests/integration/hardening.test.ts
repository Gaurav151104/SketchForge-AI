import assert from 'node:assert/strict';
import { mkdirSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import sharp from 'sharp';
import { createJob, postJson, sketchPng, solidPng, upload, uploadSketch } from '../fixtures.ts';
import { json, startTestServer, waitForStatus } from '../helpers.ts';

describe('storage and error hardening', () => {
  test('uploads and new jobs are refused when the drive is nearly full', async () => {
    const srv = await startTestServer({ MIN_FREE_DISK_MB: '1000000000' });
    try {
      const res = await upload(srv, 'sketch', await sketchPng());
      assert.equal(res.status, 507);
      const body = await json(res);
      assert.equal(body.error.code, 'INSUFFICIENT_STORAGE');
      assert.equal(typeof body.error.details.freeMb, 'number');
      // An asset stored directly still cannot be used for a new job.
      const { asset } = await srv.ctx.assets.store('sketch', await sketchPng(), 1200, 800);
      const job = await postJson(srv, '/api/jobs', { type: 'generate', inputAssetId: asset.id, prompt: 'x' });
      assert.equal(job.status, 507);
      const d = await json(await srv.fetch('/api/diagnostics'));
      assert.match(d.recommendations.join('\n'), /low on space/);
    } finally {
      await srv.close();
    }
  });

  test('a stored file that vanished is a 410, and a job using it fails with a clear code', async () => {
    const srv = await startTestServer();
    try {
      const sketch = await json(await upload(srv, 'sketch', await sketchPng()));
      rmSync(path.join(srv.dir, 'storage', srv.ctx.assets.repo.get(sketch.id)!.path));
      const res = await srv.fetch(sketch.url);
      assert.equal(res.status, 410);
      assert.equal((await json(res)).error.code, 'ASSET_FILE_MISSING');
      const job = await createJob(srv, { inputAssetId: sketch.id });
      const done = await waitForStatus(srv, job.id, ['failed', 'succeeded']);
      assert.equal(done.error.code, 'ASSET_FILE_MISSING');
    } finally {
      await srv.close();
    }
  });

  test('cleanup sweeps old orphan files but not fresh ones or recorded ones', async () => {
    const srv = await startTestServer();
    try {
      const sketch = await json(await upload(srv, 'sketch', await sketchPng()));
      const root = path.join(srv.dir, 'storage');
      const orphan = (hash: string, area = 'assets', ext = 'png') => {
        const file = path.join(root, area, hash.slice(0, 2), `${hash}.${ext}`);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, 'x');
        return file;
      };
      const old = orphan('a'.repeat(64));
      const oldThumb = orphan('b'.repeat(64), 'thumbs', 'webp');
      const fresh = orphan('c'.repeat(64));
      const past = new Date(Date.now() - 2 * 3_600_000);
      utimesSync(old, past, past);
      utimesSync(oldThumb, past, past);
      const summary = await srv.ctx.cleanup.run();
      assert.equal(summary.orphanFilesDeleted, 2);
      assert.equal(existsSync(old), false);
      assert.equal(existsSync(oldThumb), false);
      assert.equal(existsSync(fresh), true);
      assert.equal((await srv.fetch(sketch.url)).status, 200);
    } finally {
      await srv.close();
    }
  });

  test('removing an asset while identical content is stored again never loses the file', async () => {
    const srv = await startTestServer();
    try {
      const png = await sketchPng();
      for (let i = 0; i < 20; i++) {
        const { asset: first } = await srv.ctx.assets.store('sketch', png, 1200, 800);
        const [, { asset: second }] = await Promise.all([
          srv.ctx.assets.remove(first),
          srv.ctx.assets.store('result', png, 1200, 800),
        ]);
        assert.equal((await srv.ctx.assets.read(second)).length, png.length, `iteration ${i}`);
        await srv.ctx.assets.remove(second);
      }
    } finally {
      await srv.close();
    }
  });

  test('EXIF-rotated uploads are measured after rotation, as browsers display them', async () => {
    const srv = await startTestServer();
    try {
      const portrait = await sharp({ create: { width: 800, height: 1200, channels: 3, background: '#ddeeff' } })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .toBuffer();
      const res = await upload(srv, 'sketch', portrait, 'image/jpeg', 'rotated.jpg');
      assert.equal(res.status, 201);
      const asset = await json(res);
      assert.deepEqual([asset.width, asset.height], [1200, 800]);
      // A large wrong-sized image is rejected from its header, before decoding.
      const big = await upload(srv, 'sketch', await solidPng(6000, 4000));
      assert.equal(big.status, 422);
      assert.deepEqual((await json(big)).error.details, { width: 6000, height: 4000 });
    } finally {
      await srv.close();
    }
  });

  test('a progress client that disconnects mid-stream does not break later events', async () => {
    const srv = await startTestServer({ MOCK_STEP_MS: '40' });
    try {
      const job = await createJob(srv, { inputAssetId: await uploadSketch(srv) });
      const controller = new AbortController();
      const res = await fetch(`${srv.url}/api/jobs/${job.id}/events`, { signal: controller.signal });
      await res.body!.getReader().read();
      controller.abort();
      const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
      assert.equal(done.status, 'succeeded');
      assert.equal(srv.ctx.broker.subscriberCount(job.id), 0);
    } finally {
      await srv.close();
    }
  });
});
