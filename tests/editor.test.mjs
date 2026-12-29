import test from 'node:test';
import assert from 'node:assert/strict';
import { combine, invert, feather, composite, maskPixels, coverage, coverageLabel, binaryMask } from '../dist/selection.mjs';
import { replay, diff, History } from '../dist/history.mjs';
import { hydrate, entries, pixels } from '../dist/versions.mjs';
import { anchored } from '../dist/viewport.mjs';

test('binary union, subtraction, replacement and inversion never mutate the saved component', () => {
  const a = Uint8Array.of(0, 255, 255, 0);
  const b = Uint8Array.of(0, 0, 128, 255);
  assert.deepEqual([...combine(a, b, 'add')], [0, 255, 255, 255]);
  assert.deepEqual([...combine(a, b, 'subtract')], [0, 255, 0, 0]);
  assert.deepEqual([...combine(a, b, 'replace')], [0, 0, 255, 255]);
  assert.deepEqual([...invert(a)], [255, 0, 0, 255]);
  assert.deepEqual([...a], [0, 255, 255, 0]);
  assert.deepEqual([...maskPixels(a.slice(0, 2))], [0, 0, 0, 255, 255, 255, 255, 255]);
});

test('feathering ramps inward and preserves holes and disconnected islands', () => {
  const mask = new Uint8Array(49).fill(255);
  mask[24] = 0;
  const soft = feather(mask, 7, 7, 2);
  assert.equal(soft[24], 0);
  assert.equal(soft[25], 85);
  assert.equal(soft[26], 170);
  assert.equal(soft[27], 255);
  assert.equal(mask[25], 255);
  assert.deepEqual([...feather(Uint8Array.of(255, 0, 255), 3, 1, 1)], [128, 0, 128]);
});

test('external results preserve every protected channel at all feather settings', () => {
  const width = 67,
    height = 35;
  const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => i % 251);
  const src = { width, height, data };
  const original = data.slice();
  const result = { ...src, data: new Uint8ClampedArray(data.length).fill(255) };
  const mask = Uint8Array.from({ length: width * height }, (_, i) => (i % 7 < 4 ? 255 : 0));
  for (const radius of [0, 1, 12, 32]) {
    const out = composite(src, result, mask, radius);
    assert.notDeepEqual(out, original);
    for (let j = 0; j < out.length; j++) {
      if (!mask[j >> 2] || j % 4 === 3) assert.equal(out[j], original[j]);
    }
  }
  assert.deepEqual(src.data, original);
  assert.throws(() => composite(src, { ...result, width: height, height: width }, mask));
  assert.throws(() => composite(src, result, mask.slice(1)));
  assert.throws(() => composite(src, result, new Uint8Array(mask.length)));
});

test('XOR history round-trips partial edge tiles, retaining only changed tiles', () => {
  for (const channels of [1, 4]) {
    const a = new Uint8ClampedArray(67 * 35 * channels).fill(144);
    const b = a.slice();
    b[b.length - 1] = 99;
    const patch = diff(a, b, 67, channels);
    assert.equal(patch.length, 1);
    assert.equal(patch[0].bytes.length, 9 * channels);
    assert.deepEqual(replay(a, patch, 67 * channels), b);
    assert.deepEqual(replay(b, patch, 67 * channels), a);
  }
});

test('selection history has bounded depth and branching invalidates redo', () => {
  const history = new History();
  let state = { image: { width: 1, height: 1, data: new Uint8Array(4) }, mask: Uint8Array.of(0) };
  for (let i = 0; i < 15; i++) {
    const next = { ...state, mask: invert(state.mask) };
    history.record(state, next);
    state = next;
  }
  assert.equal(history.past.length, 12);
  const previous = history.step(state);
  assert.equal(previous.mask[0], 0);
  assert.equal(history.step(previous, true).mask[0], 255);
  history.step(state);
  history.record(previous, { ...previous, feather: 7 });
  assert.equal(history.future.length, 0);
});

test('pointer-relative zoom keeps the same document point under the fingers', () => {
  const view = { x: -70, y: -50, scale: 1.5 };
  const from = { x: 120, y: 100 },
    to = { x: 135, y: 140 };
  const next = anchored(view, from, to, 2, 600, 400);
  for (const axis of ['x', 'y'])
    assert.equal((from[axis] - view[axis]) / view.scale, (to[axis] - next[axis]) / next.scale);
  assert.equal(anchored(view, from, to, 40, 600, 400).scale, 16);
});

test('legacy drafts acquire independent empty masks and a stable root image', async () => {
  const image = { width: 3, height: 2, data: new Uint8ClampedArray(24).fill(20) };
  const first = hydrate({ image, empty: false });
  const second = hydrate({ image, empty: false });
  first.mask.fill(255);
  assert.deepEqual([...second.mask], [0, 0, 0, 0, 0, 0]);
  first.image = { ...image, data: image.data.map((v) => v + 1) };
  const [root, current] = entries(first);
  assert.equal(root.id, 'root');
  assert.equal(await pixels(first, root), image);
  assert.equal(await pixels(first, current), first.image);
});

test('transparent result pixels never wipe out the selected base or its alpha', () => {
  const src = { width: 2, height: 1, data: Uint8ClampedArray.of(20, 40, 60, 140, 30, 50, 60, 190) };
  const candidate = { ...src, data: Uint8ClampedArray.of(55, 66, 99, 0, 255, 255, 255, 255) };
  assert.deepEqual(
    [...composite(src, candidate, Uint8Array.of(255, 255))],
    [20, 40, 60, 140, 255, 255, 255, 190],
  );
});

test('selection coverage counts the binary mask against the real canvas size', () => {
  const mask = Uint8Array.of(0, 255, 255, 0, 1, 0);
  assert.deepEqual(coverage(mask, 3, 2), { selected: 3, protected: 3, total: 6, ratio: 0.5 });
  assert.equal(coverageLabel(coverage(mask, 3, 2)), '50.0%');
  const inverted = coverage(invert(mask), 3, 2);
  assert.equal(inverted.selected, 3);
  assert.deepEqual(coverage(new Uint8Array(6), 2, 3), { selected: 0, protected: 6, total: 6, ratio: 0 });
  assert.throws(() => coverage(mask, 4, 2), /Invalid selection size/);
  assert.throws(() => coverage(mask, 0, 6), /Invalid selection size/);
  assert.deepEqual([...mask], [0, 255, 255, 0, 1, 0], 'the mask is not changed');
});

test('coverage labels never round a partial selection to 0% or 100%', () => {
  const total = 1200 * 800;
  assert.equal(coverageLabel({ selected: 0, total }), '0%');
  assert.equal(coverageLabel({ selected: 1, total }), '<0.1%');
  assert.equal(coverageLabel({ selected: 960, total }), '0.1%');
  assert.equal(coverageLabel({ selected: total / 4, total }), '25.0%');
  assert.equal(coverageLabel({ selected: total - 1, total }), '>99.9%');
  assert.equal(coverageLabel({ selected: total, total }), '100%');
});
test('a mask survives PNG pixel conversion and undo/redo without changing artwork', () => {
  const prev = { image: { width: 3, height: 1, data: new Uint8ClampedArray(12) },
    mask: Uint8Array.of(255, 0, 0), feather: 2 };
  const expected = Uint8Array.of(0, 255, 255);
  const data = maskPixels(expected);
  const next = { ...prev, mask: binaryMask({width: 3, height: 1, data}, 3, 1) };
  data.fill(0);
  const history = new History();
  history.record(prev, next);
  const undone = history.step(next, false);
  assert.deepEqual(undone.mask, prev.mask);
  const restored = history.step(undone, true);
  assert.deepEqual(restored.mask, expected);
  assert.equal(restored.image, prev.image);
  assert.equal(restored.feather, 2);
});

test('mask import rejects mismatched, truncated, empty, transparent, gray and coloured masks', () => {
  const decode = (...data) => binaryMask({width: 1, height: 1, data}, 1, 1);
  assert.deepEqual(decode(255,255,255,255), Uint8Array.of(255));
  assert.throws(() => binaryMask({width: 1, height: 2, data: new Uint8Array(8)}, 2, 1), /pixels/);
  assert.throws(() => decode(255,255,255), /pixels/);
  assert.throws(() => decode(0,0,0,255), /empty/);
  assert.throws(() => decode(255,255,255,0), /opaque/);
  assert.throws(() => decode(127,127,127,255), /opaque/);
  assert.throws(() => decode(255,0,0,255), /opaque/);
});
