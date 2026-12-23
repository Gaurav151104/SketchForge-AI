import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { maskPng, sketchPng, solidPng, upload } from '../fixtures.ts';
import { json, startTestServer, type TestServer } from '../helpers.ts';

let srv: TestServer;
before(async () => {
  srv = await startTestServer();
});
after(() => srv.close());

test('uploads a sketch, serves it with an ETag and deduplicates identical content', async () => {
  const png = await sketchPng();
  const res = await upload(srv, 'sketch', png);
  assert.equal(res.status, 201);
  const asset = await json(res);
  assert.equal(asset.kind, 'sketch');
  assert.equal(asset.width, 1200);
  assert.equal(asset.height, 800);
  assert.match(asset.sha256, /^[0-9a-f]{64}$/);

  const file = await srv.fetch(asset.url);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/png');
  const etag = file.headers.get('etag')!;
  const meta = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
  assert.equal(meta.width, 1200);
  assert.equal(meta.channels, 4);

  const cached = await srv.fetch(asset.url, { headers: { 'If-None-Match': etag } });
  assert.equal(cached.status, 304);

  const again = await upload(srv, 'sketch', png);
  assert.equal(again.status, 200);
  assert.equal((await json(again)).id, asset.id);
});

test('thumbnails are small WebP previews', async () => {
  const asset = await json(await upload(srv, 'sketch', await solidPng(1200, 800, '#3366cc')));
  const res = await srv.fetch(asset.thumbnailUrl);
  assert.equal(res.headers.get('content-type'), 'image/webp');
  const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
  assert.equal(meta.format, 'webp');
  assert.deepEqual([meta.width, meta.height], [300, 200]);
});

test('masks are binarized from the colour channel and report coverage', async () => {
  const res = await upload(srv, 'mask', await maskPng({ left: 0, top: 0, width: 600, height: 400 }));
  assert.equal(res.status, 201);
  const asset = await json(res);
  assert.equal(asset.coverage, 0.25);
  const stored = await sharp(Buffer.from(await (await srv.fetch(asset.url)).arrayBuffer())).metadata();
  assert.equal(stored.channels, 1);
});

test('a mask with nothing selected is rejected', async () => {
  const res = await upload(srv, 'mask', await solidPng(1200, 800, '#000000'));
  assert.equal(res.status, 422);
  assert.equal((await json(res)).error.code, 'MASK_EMPTY');
});

test('images that are not exactly the canvas size are rejected', async () => {
  const res = await upload(srv, 'sketch', await solidPng(800, 600));
  assert.equal(res.status, 422);
  const body = await json(res);
  assert.equal(body.error.code, 'CANVAS_SIZE_MISMATCH');
  assert.deepEqual(body.error.details, { width: 800, height: 600 });
});

test('file type is sniffed from content: SVG and junk are refused whatever the MIME says', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"/>');
  for (const data of [svg, Buffer.from('not an image at all')]) {
    const res = await upload(srv, 'sketch', data, 'image/png');
    assert.equal(res.status, 415);
    assert.equal((await json(res)).error.code, 'UNSUPPORTED_IMAGE');
  }
});

test('EXIF metadata is stripped from JPEG uploads', async () => {
  const jpeg = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#eeeeee' } })
    .jpeg()
    .withExif({ IFD0: { Copyright: 'private', Artist: 'someone' } })
    .toBuffer();
  assert.ok((await sharp(jpeg).metadata()).exif);
  const asset = await json(await upload(srv, 'sketch', jpeg, 'image/jpeg', 'photo.jpg'));
  const stored = await sharp(Buffer.from(await (await srv.fetch(asset.url)).arrayBuffer())).metadata();
  assert.equal(stored.format, 'png');
  assert.equal(stored.exif, undefined);
});

test('oversized files and huge pixel counts are refused', async () => {
  const big = await upload(srv, 'sketch', Buffer.alloc(16 * 1024 * 1024, 1));
  assert.equal(big.status, 413);
  assert.equal((await json(big)).error.code, 'FILE_TOO_LARGE');

  const huge = await sharp({ create: { width: 6000, height: 6000, channels: 3, background: '#fff' } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const res = await upload(srv, 'sketch', huge);
  assert.equal(res.status, 413);
  assert.equal((await json(res)).error.code, 'IMAGE_TOO_LARGE');
});

test('invalid kind, missing file and unknown ids', async () => {
  const form = new FormData();
  form.append('kind', 'result');
  form.append('file', new Blob([new Uint8Array(await sketchPng())], { type: 'image/png' }), 'a.png');
  const bad = await srv.fetch('/api/assets', { method: 'POST', body: form });
  assert.equal(bad.status, 400);
  assert.equal((await json(bad)).error.code, 'VALIDATION_FAILED');

  const noFile = new FormData();
  noFile.append('kind', 'sketch');
  const missing = await srv.fetch('/api/assets', { method: 'POST', body: noFile });
  assert.equal((await json(missing)).error.code, 'UPLOAD_INVALID');

  assert.equal((await srv.fetch('/api/assets/not-a-uuid')).status, 400);
  assert.equal((await srv.fetch('/api/assets/00000000-0000-4000-8000-000000000000')).status, 404);
});
