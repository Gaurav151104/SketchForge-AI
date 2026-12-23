import test from 'node:test';
import assert from 'node:assert/strict';
import { enclosed, normal, pickArea, finish } from '../dist/engine.mjs';

const w = 64,
  h = 48;
function paper() {
  return new Uint8ClampedArray(w * h * 4).fill(255);
}
function outline() {
  const img = paper();
  for (let y = 6; y <= 40; y++)
    for (let x = 4; x <= 60; x++) {
      if (y === 6 || y === 40 || x === 4 || x === 60) img.set([12, 12, 12, 255], (w * y + x) * 4);
    }
  return img;
}
test('closed outline preserves its dark edge and excludes the background', () => {
  const region = enclosed(outline(), w, h);
  assert.equal(region[0], 0);
  assert.equal(region[6 * w + 9], 0);
  assert.equal(region[8 * w + 9], 255);
  assert.equal(region.filter(Boolean).length, 55 * 33);
});
test('open contours and blank paper are left alone', () => {
  const data = outline();
  data.fill(255, (w * 6 + 10) * 4, (w * 6 + 11) * 4);
  for (const image of [paper(), data]) {
    assert.equal(enclosed(image, w, h).some(Boolean), false);
    assert.throws(() => finish({ data: image, w, h, color: [255, 0, 0], material: 'metal' }), /Close/);
  }
});
test('inference yields a front-facing center and the expected left and right slopes', () => {
  assert.ok(normal(0, 0, 0, 0)[2] > 0.96);
  assert.ok(normal(0.8, 0, 0.6, 0.6)[0] > 0.6);
  assert.ok(normal(-0.8, 0, -0.6, -0.6)[0] < -0.6);
});
test('all finishes preserve source and every unselected pixel, including alpha', () => {
  const data = outline(),
    original = data.slice(),
    mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++)
    if (((i % w) - 24) ** 2 + (Math.floor(i / w) - 23) ** 2 < 14 ** 2) mask[i] = 255;
  const outputs = new Set();
  for (const material of ['tint', 'metal', 'satin', 'fabric']) {
    const result = finish({ data, w, h, material, color: [244, 86, 31], mask });
    assert.deepEqual(data, original);
    assert.notDeepEqual(result, original);
    for (let j = 0; j < result.length; j++) {
      if (!mask[j >> 2] || j % 4 === 3) assert.equal(result[j], original[j]);
    }
    outputs.add(result.join(','));
  }
  assert.equal(outputs.size, 4);
});
test('selection follows the same saturated pigment across lighting changes', () => {
  const data = new Uint8ClampedArray([
    232, 65, 9, 255, 255, 139, 61, 255, 125, 34, 5, 255, 42, 45, 53, 255, 232, 65, 9, 255,
  ]);
  const mask = pickArea(data, 5, 1, 0, 0, 48);
  assert.deepEqual([...mask], [255, 255, 255, 0, 0]);
});
test('selection does not wrap at row edges', () => {
  const data = paper();
  data.set([0, 0, 0, 255, 0, 0, 0, 255], (w - 1) * 4);
  const mask = pickArea(data, w, h, w - 1, 0);
  assert.equal(mask[w - 1], 255);
  assert.equal(mask[w], 0);
});
test('full drawing applies varying illumination and leaves the paper intact', () => {
  const data = outline();
  const shaded = finish({ data, w, h, material: 'satin', color: [18, 34, 45] });
  assert.ok(shaded[4 * (17 * w + 20)] > shaded[4 * (35 * w + 49)]);
  assert.deepEqual(shaded.slice(0, 4), data.slice(0, 4));
});
