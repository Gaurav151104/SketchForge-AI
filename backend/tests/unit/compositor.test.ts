import assert from 'node:assert/strict';
import test from 'node:test';
import { compositeHard, protectedMismatches } from '../../src/services/compositor.ts';
import type { Rgba } from '../../src/services/images.ts';
import { cropMask, cropRgba, expandRegion, maskBounds, pasteRgba } from '../../src/services/masks.ts';

const W = 40,
  H = 30;
const image = (fill: (i: number) => number): Rgba => {
  const data = Buffer.alloc(W * H * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i + 1) % 4 === 0 ? 255 : fill(i);
  return { data, width: W, height: H };
};
const rectMask = (l: number, t: number, w: number, h: number) => {
  const m = new Uint8Array(W * H);
  for (let y = t; y < t + h; y++) m.fill(255, y * W + l, y * W + l + w);
  return m;
};

test('maskBounds finds the tight box and null for empty masks', () => {
  assert.deepEqual(maskBounds(rectMask(5, 6, 7, 8), W, H), { left: 5, top: 6, width: 7, height: 8 });
  assert.equal(maskBounds(new Uint8Array(W * H), W, H), null);
  const single = new Uint8Array(W * H);
  single[W * H - 1] = 1;
  assert.deepEqual(maskBounds(single, W, H), { left: W - 1, top: H - 1, width: 1, height: 1 });
});

test('expandRegion pads, enforces a minimum side and stays inside the canvas', () => {
  assert.deepEqual(expandRegion({ left: 10, top: 10, width: 5, height: 5 }, 2, W, H, 0), { left: 8, top: 8, width: 9, height: 9 });
  const corner = expandRegion({ left: 0, top: 0, width: 3, height: 3 }, 4, W, H, 20);
  assert.deepEqual(corner, { left: 0, top: 0, width: 20, height: 20 });
  const edge = expandRegion({ left: 36, top: 26, width: 4, height: 4 }, 4, W, H, 20);
  assert.equal(edge.left + edge.width, W);
  assert.equal(edge.top + edge.height, H);
  assert.equal(edge.width, 20);
  const huge = expandRegion({ left: 0, top: 0, width: W, height: H }, 50, W, H, 500);
  assert.deepEqual(huge, { left: 0, top: 0, width: W, height: H });
});

test('crop then paste round-trips exactly', () => {
  const src = image((i) => (i * 7) % 251);
  const region = { left: 3, top: 4, width: 11, height: 9 };
  const target = image(() => 0);
  pasteRgba(target, cropRgba(src, region), region.left, region.top);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const inside = x >= 3 && x < 14 && y >= 4 && y < 13;
      const i = (y * W + x) * 4;
      assert.equal(target.data[i], inside ? src.data[i] : 0);
    }
  const m = cropMask(rectMask(5, 5, 2, 2), W, region);
  assert.equal(m.length, 99);
  assert.equal(m.filter(Boolean).length, 4);
  assert.throws(() => pasteRgba(target, cropRgba(src, region), 35, 0), RangeError);
});

test('hard composite changes only editable pixels, with no feathering', () => {
  const base = image((i) => (i * 3) % 200);
  const candidate = image((i) => 255 - ((i * 3) % 200));
  const mask = rectMask(10, 10, 6, 4);
  const { image: out, changedPixels } = compositeHard(base, candidate, mask);
  assert.equal(changedPixels, 24);
  assert.equal(protectedMismatches(base, out, mask), 0);
  for (let p = 0; p < mask.length; p++) {
    const src = mask[p] ? candidate : base;
    assert.deepEqual([...out.data.subarray(p * 4, p * 4 + 3)], [...src.data.subarray(p * 4, p * 4 + 3)]);
  }
  assert.equal(compositeHard(base, base, mask).changedPixels, 0);
  assert.throws(() => compositeHard(base, base, new Uint8Array(3)), RangeError);
});
