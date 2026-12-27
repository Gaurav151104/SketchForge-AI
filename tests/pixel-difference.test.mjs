import test from 'node:test';
import assert from 'node:assert/strict';
import { composite, coverage } from '../dist/selection.mjs';
import { pixelDifference } from '../dist/pixel-difference.mjs';

const image = (width, height, data = new Uint8ClampedArray(width * height * 4)) =>
  ({ width, height, data });
const orange = [250, 84, 31, 255];

test('identical images are muted grayscale, including transparent pixels', () => {
  const source = image(2, 1, Uint8ClampedArray.of(0, 200, 10, 255, 90, 1, 3, 0));
  const { data, ...counts } = pixelDifference(source, source);
  assert.deepEqual(counts, { total: 2, changed: 0, unchanged: 2, percent: 0 });
  for (const i of [0, 4]) {
    assert.equal(data[i], data[i + 1]);
    assert.equal(data[i], data[i + 2]);
    assert.equal(data[i + 3], 255);
  }
  assert.ok(data[0] < data[4]);
});

test('fully different pixels count once each, regardless of how many channels changed', () => {
  const { data, ...counts } = pixelDifference(image(2, 1), image(2, 1, new Uint8Array(8).fill(255)));
  assert.deepEqual(counts, { total: 2, changed: 2, unchanged: 0, percent: 100 });
  assert.deepEqual([...data], [...orange, ...orange]);
});

test('single-byte changes in any channel count, even under zero alpha, without mutating inputs', () => {
  const a = image(3, 2);
  const b = image(3, 2);
  for (let channel = 0; channel < 4; channel++) b.data[5 * channel] = 1;
  const originals = structuredClone([a, b]);
  const diff = pixelDifference(a, b);
  assert.equal(diff.changed, 4);
  assert.equal(diff.unchanged, 2);
  assert.equal(diff.percent.toFixed(2), '66.67');
  for (let i = 0; i < 16; i += 4) assert.deepEqual([...diff.data.slice(i, i + 4)], orange);
  diff.data.fill(0);
  assert.deepEqual([a, b], originals);
});

test('Studio dimensions and last pixel are included in totals', () => {
  const a = image(1200, 800);
  const b = image(1200, 800);
  b.data.fill(255, b.data.length - 81032 * 4);
  const diff = pixelDifference(a, b);
  assert.equal(diff.total, 960000);
  assert.equal(diff.changed, 81032);
  assert.equal(diff.unchanged, 878968);
  assert.equal(diff.percent.toFixed(2), '8.44');
  assert.deepEqual([...diff.data.slice(-4)], orange);
});

test('rejects mismatched dimensions even when the byte counts match', () => {
  assert.throws(() => pixelDifference(image(2, 3), image(3, 2)), RangeError);
  assert.throws(() => pixelDifference(image(0, 1), image(0, 1)), RangeError);
  assert.throws(() => pixelDifference(image(1, 1), image(1, 1, new Uint8Array(3))), TypeError);
});

test('selection coverage and actual changes differ when an edit leaves selected pixels untouched', () => {
  const before = image(4, 1, new Uint8ClampedArray(16).fill(255));
  const proposal = structuredClone(before);
  const mask = Uint8Array.of(0, 255, 255, 0);
  // The provider changes both protected ends and just one selected pixel.
  for (const i of [0, 1, 3]) proposal.data[4 * i] = 0;
  const after = image(4, 1, composite(before, proposal, mask, 2));
  const selection = coverage(mask, 4, 1);
  const diff = pixelDifference(before, after);
  assert.equal(selection.selected, 2);
  assert.equal(diff.changed, 1);
  assert.equal(diff.unchanged, selection.protected + 1);
  assert.equal(diff.percent, 25);
  for (let i = 0; i < mask.length; i++) {
    assert.equal(diff.data[i * 4] === orange[0], i === 1);
  }
});
