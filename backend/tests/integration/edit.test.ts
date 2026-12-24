import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import sharp from 'sharp';
import { createJob, maskPng, postJson, upload, uploadSketch, type Rect } from '../fixtures.ts';
import { json, readSse, startTestServer, waitForStatus, type TestServer } from '../helpers.ts';

async function rawOf(srv: TestServer, url: string): Promise<Buffer> {
  const png = Buffer.from(await (await srv.fetch(url)).arrayBuffer());
  return (await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })).data;
}

/** Compares input and result inside and outside the rectangle. */
async function verifyEdit(srv: TestServer, inputUrl: string, resultUrl: string, rect: Rect) {
  const before = await rawOf(srv, inputUrl);
  const after = await rawOf(srv, resultUrl);
  let protectedDiff = 0,
    changedInside = 0;
  for (let y = 0; y < 800; y++)
    for (let x = 0; x < 1200; x++) {
      const i = (y * 1200 + x) * 4;
      const same = before.readUInt32BE(i) === after.readUInt32BE(i);
      const inside = x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
      if (!inside && !same) protectedDiff++;
      if (inside && !same) changedInside++;
    }
  return { protectedDiff, changedInside };
}

describe('masked edit jobs', () => {
  let srv: TestServer;
  let sketch: string;
  before(async () => {
    srv = await startTestServer();
    sketch = await uploadSketch(srv);
  });
  after(() => srv.close());

  for (const [label, rect] of [
    ['center', { left: 500, top: 300, width: 200, height: 120 }],
    ['canvas corner', { left: 0, top: 0, width: 90, height: 60 }],
    ['bottom-right edge', { left: 1150, top: 770, width: 50, height: 30 }],
  ] as const) {
    test(`edits only the selected pixels (${label})`, async () => {
      const mask = await json(await upload(srv, 'mask', await maskPng(rect)));
      const job = await createJob(srv, { type: 'edit', inputAssetId: sketch, maskAssetId: mask.id, prompt: 'cobalt heel' });
      assert.equal(job.params.strength, 1, 'edits default to full denoise');
      assert.equal(job.params.detail, 0, 'detail transfer is opt-in');
      assert.equal(job.params.editMode, 'restyle');
      assert.equal(job.params.colorGuide, true);
      const { events } = await readSse(srv.url + job.eventsUrl);
      assert.equal(events.at(-1)!.event, 'succeeded', JSON.stringify(events.at(-1)));
      const done = await json(await srv.fetch(`/api/jobs/${job.id}`));
      const { protectedDiff, changedInside } = await verifyEdit(srv, `/api/assets/${sketch}`, done.resultUrl, rect);
      assert.equal(protectedDiff, 0, 'protected pixels are byte-identical');
      assert.ok(changedInside > rect.width * rect.height * 0.5, `selected pixels changed (${changedInside})`);
    });
  }

  for (const detail of [0, 1]) {
    test(`detail ${detail} keeps every protected pixel byte-identical`, async () => {
      const rect = { left: 480, top: 330, width: 260, height: 150 };
      const mask = await json(await upload(srv, 'mask', await maskPng(rect)));
      const job = await createJob(srv, { type: 'edit', inputAssetId: sketch, maskAssetId: mask.id, params: { detail } });
      const done = await waitForStatus(srv, job.id, ['succeeded', 'failed']);
      assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
      assert.equal(done.params.detail, detail);
      const { protectedDiff, changedInside } = await verifyEdit(srv, `/api/assets/${sketch}`, done.resultUrl, rect);
      assert.equal(protectedDiff, 0);
      assert.ok(changedInside > 0);
    });
  }

  test('a previous result can be edited again', async () => {
    const rectA = { left: 100, top: 100, width: 100, height: 100 };
    const rectB = { left: 700, top: 400, width: 80, height: 80 };
    const maskA = await json(await upload(srv, 'mask', await maskPng(rectA)));
    const first = await createJob(srv, { type: 'edit', inputAssetId: sketch, maskAssetId: maskA.id });
    const firstDone = await waitForStatus(srv, first.id, ['succeeded']);
    const maskB = await json(await upload(srv, 'mask', await maskPng(rectB)));
    const second = await createJob(srv, { type: 'edit', inputAssetId: firstDone.resultAssetId, maskAssetId: maskB.id });
    const secondDone = await waitForStatus(srv, second.id, ['succeeded']);
    const check = await verifyEdit(srv, firstDone.resultUrl, secondDone.resultUrl, rectB);
    assert.equal(check.protectedDiff, 0, 'first edit is preserved outside the second mask');
  });

  test('rejects the wrong asset kinds', async () => {
    const mask = await json(await upload(srv, 'mask', await maskPng({ left: 0, top: 0, width: 10, height: 10 })));
    const asMask = await postJson(srv, '/api/jobs', { type: 'edit', inputAssetId: sketch, maskAssetId: sketch, prompt: 'x' });
    assert.equal((await json(asMask)).error.code, 'MASK_INVALID');
    const asInput = await postJson(srv, '/api/jobs', { type: 'generate', inputAssetId: mask.id, prompt: 'x' });
    assert.equal((await json(asInput)).error.code, 'INPUT_INVALID');
  });
});

describe('cleanup', () => {
  test('removes discarded results, expired jobs and unused uploads', async () => {
    const srv = await startTestServer({ JOB_RETENTION_DAYS: '7', UNUSED_ASSET_GRACE_HOURS: '24' });
    try {
      const sketch = await uploadSketch(srv);
      const orphan = await json(await upload(srv, 'mask', await maskPng({ left: 1, top: 1, width: 5, height: 5 })));
      const kept = await createJob(srv, { inputAssetId: sketch, params: { seed: 1 } });
      const discarded = await createJob(srv, { inputAssetId: sketch, params: { seed: 2 } });
      const keptDone = await waitForStatus(srv, kept.id, ['succeeded']);
      const discardedDone = await waitForStatus(srv, discarded.id, ['succeeded']);
      await postJson(srv, `/api/jobs/${discarded.id}/discard`);

      const hour = 3_600_000;
      let summary = await srv.ctx.cleanup.run(Date.now() + hour);
      assert.deepEqual(summary, { jobsDeleted: 0, resultsReleased: 1, assetsDeleted: 1, orphanFilesDeleted: 0 });
      assert.equal((await srv.fetch(discardedDone.resultUrl)).status, 404);
      assert.equal((await json(await srv.fetch(`/api/jobs/${discarded.id}`))).resultUrl, null);
      assert.equal((await srv.fetch(keptDone.resultUrl)).status, 200);
      assert.equal((await srv.fetch(orphan.url)).status, 200, 'unused upload kept during grace period');

      summary = await srv.ctx.cleanup.run(Date.now() + 25 * hour);
      assert.equal((await srv.fetch(orphan.url)).status, 404, 'unused upload removed after grace period');
      assert.equal((await srv.fetch(`/api/assets/${sketch}`)).status, 200, 'sketch still used by jobs');

      summary = await srv.ctx.cleanup.run(Date.now() + 8 * 24 * hour);
      assert.equal(summary.jobsDeleted, 2);
      assert.equal((await srv.fetch(`/api/jobs/${kept.id}`)).status, 404);
      assert.equal((await srv.fetch(keptDone.resultUrl)).status, 404);
      assert.equal((await srv.fetch(`/api/assets/${sketch}`)).status, 404);
    } finally {
      await srv.close();
    }
  });
});
