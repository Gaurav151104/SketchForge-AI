import assert from 'node:assert/strict';
import test from 'node:test';
import { editRenderSize } from '../../src/providers/comfyui/comfyProvider.ts';
import { blur, transferDetail } from '../../src/services/detailTransfer.ts';
import type { Rgba } from '../../src/services/images.ts';
import { cleanSketch, dilate, dropSmallRegions, fillEnclosed } from '../../src/services/sketchCleanup.ts';

const W = 200, H = 120;
const page = () => new Uint8Array(W * H).fill(255);
const set = (img: Uint8Array, x: number, y: number, v: number) => (img[y * W + x] = v);
function rect(img: Uint8Array, x0: number, y0: number, x1: number, y1: number, v: number) {
  for (let x = x0; x <= x1; x++) (set(img, x, y0, v), set(img, x, y1, v));
  for (let y = y0; y <= y1; y++) (set(img, x0, y, v), set(img, x1, y, v));
}

test('dilate grows by the radius and fillEnclosed finds the inside of a closed outline', () => {
  const dot = new Uint8Array(W * H);
  dot[50 * W + 50] = 1;
  const grown = dilate(dot, W, H, 3);
  assert.equal(grown.reduce((a, b) => a + b, 0), 49);
  assert.equal(grown[53 * W + 53], 1);
  assert.equal(grown[54 * W + 50], 0);

  const walls = new Uint8Array(W * H);
  for (let x = 20; x <= 60; x++) (walls[20 * W + x] = 1, walls[60 * W + x] = 1);
  for (let y = 20; y <= 60; y++) (walls[y * W + 20] = 1, walls[y * W + 60] = 1);
  const inside = fillEnclosed(walls, W, H);
  assert.equal(inside[40 * W + 40], 1, 'centre is enclosed');
  assert.equal(inside[20 * W + 30], 1, 'walls count as inside');
  assert.equal(inside[5 * W + 5], 0, 'outside stays outside');
});

test('dropSmallRegions removes fragments next to a large region', () => {
  const r = new Uint8Array(W * H);
  for (let y = 10; y < 90; y++) for (let x = 10; x < 110; x++) r[y * W + x] = 1; // 8000 px
  for (let y = 100; y < 104; y++) for (let x = 150; x < 160; x++) r[y * W + x] = 1; // 40 px, under 1%
  for (let y = 10; y < 30; y++) for (let x = 150; x < 190; x++) r[y * W + x] = 1; // 800 px, kept
  const out = dropSmallRegions(r, W, H, 0.01);
  assert.equal(out[50 * W + 50], 1);
  assert.equal(out[101 * W + 155], 0);
  assert.equal(out[20 * W + 160], 1);
});

test('cleanSketch clears faint guides outside the object and keeps the drawing', () => {
  const img = page();
  rect(img, 60, 30, 140, 90, 30); // the object: a dark outline
  for (let x = 62; x < 138; x += 4) set(img, x, 60, 140); // hatching inside
  for (let x = 0; x < W; x++) set(img, x, 10, 205); // faint guide across the page
  for (let y = 0; y < H; y++) set(img, 180, y, 215); // and down the side
  const { image, applied } = cleanSketch(img, W, H, { closeRadius: 3 });
  assert.equal(applied, true);
  assert.equal(image[10 * W + 20], 255, 'guide removed outside');
  assert.equal(image[50 * W + 180], 255, 'second guide removed');
  assert.ok(image[30 * W + 100]! < 30, 'outline kept and darkened');
  assert.ok(image[60 * W + 62]! < 200, 'hatching inside kept');
});

test('cleanSketch leaves photos and empty pages unchanged', () => {
  const photo = new Uint8Array(W * H).map((_, i) => (i * 37) % 200);
  assert.equal(cleanSketch(photo, W, H).applied, false);
  const faintOnly = page();
  for (let x = 0; x < W; x++) set(faintOnly, x, 50, 220);
  const res = cleanSketch(faintOnly, W, H, { strongDarkness: 100 });
  assert.equal(res.applied, false, 'nothing strong enough to be the object');
  assert.equal(res.image, faintOnly);
});

const rgba = (w: number, h: number, f: (x: number, y: number) => [number, number, number]): Rgba => {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...f(x, y), 255], (y * w + x) * 4);
  return { data, width: w, height: h };
};

test('transferDetail returns the original fine texture inside the region only, keeping the new colour', () => {
  // Base: grey with a fine checker texture. Candidate: flat orange (the model's soft render).
  const base = rgba(80, 60, (x, y) => ((x + y) % 2 ? [150, 150, 150] : [110, 110, 110]));
  const cand = rgba(80, 60, () => [230, 120, 30]);
  assert.equal(transferDetail(base, cand, { left: 0, top: 0, width: 80, height: 60 }, 0), cand, 'amount 0 is a no-op');

  const region = { left: 20, top: 10, width: 40, height: 40 };
  const out = transferDetail(base, cand, region, 1);
  const px = (x: number, y: number) => [...out.data.subarray((y * 80 + x) * 4, (y * 80 + x) * 4 + 3)];
  assert.deepEqual(px(5, 5), [230, 120, 30], 'outside the region nothing changes');
  const [a, b] = [px(40, 30), px(41, 30)];
  assert.ok(Math.abs(a[0]! - b[0]!) > 25, 'texture contrast returns');
  for (const p of [a, b]) assert.ok(p[0]! > p[1]! && p[1]! > p[2]!, 'still orange');
});

test('blur keeps a constant image constant', () => {
  const src = new Float32Array(30 * 20).fill(42);
  assert.ok(blur(src, 30, 20, 3).every((v) => Math.abs(v - 42) < 1e-4));
});

test('edit crops render with the pixel budget of a full render', () => {
  // Long sole crop at 576: as many pixels as 576 × 384, not squeezed to 576 wide.
  assert.deepEqual(editRenderSize(1082, 418, 576), { width: 760, height: 296 });
  const area = (s: { width: number; height: number }) => s.width * s.height;
  assert.ok(Math.abs(area(editRenderSize(1082, 418, 576)) - 576 * 384) < 576 * 384 * 0.05);
  // A thin strip is capped at 4/3 · maxSide on its long side.
  assert.equal(editRenderSize(1200, 60, 576).width, 768);
  // Small crops are scaled up to the budget.
  assert.deepEqual(editRenderSize(296, 216, 768), { width: 736, height: 536 });
});
