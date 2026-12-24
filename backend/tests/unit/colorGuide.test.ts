import assert from 'node:assert/strict';
import test from 'node:test';
import { chromaDistance, lockChroma, parseColour, productSelection, tintSelection } from '../../src/services/colorGuide.ts';

test('parseColour finds the first named colour and its modifier', () => {
  assert.equal(parseColour('vivid bright orange rubber sole')?.name, 'vivid bright orange');
  assert.equal(parseColour('glossy deep red car paint, red metallic body')?.name, 'deep red');
  assert.equal(parseColour('tan brown leather ear cushions')?.name, 'tan');
  assert.equal(parseColour('emerald green velvet upholstery')?.name, 'emerald');
  assert.equal(parseColour('Change the selected material to dark blue suede.')?.name, 'dark blue');
  assert.equal(parseColour('make it sky-blue')?.name, 'sky blue');
  assert.equal(parseColour('(cognac brown:1.3) leather flap')?.name, 'cognac');
  assert.equal(parseColour('add a metal buckle'), null);
  assert.equal(parseColour('reddish texture'), null, 'whole words only');
  const deep = parseColour('deep red')!.rgb, plain = parseColour('red')!.rgb;
  assert.ok(deep.r < plain.r, 'deep darkens');
  assert.ok(parseColour('light grey')!.rgb.r > 190);
});

function patch(colour: [number, number, number], noise = 30, n = 400) {
  const rgba = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const d = ((i * 37) % 61) / 60 - 0.5; // deterministic texture
    rgba[i * 4] = Math.max(0, Math.min(255, colour[0] + d * noise));
    rgba[i * 4 + 1] = Math.max(0, Math.min(255, colour[1] + d * noise));
    rgba[i * 4 + 2] = Math.max(0, Math.min(255, colour[2] + d * noise));
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}
const luma = (b: Buffer, i: number) => 0.299 * b[i * 4]! + 0.587 * b[i * 4 + 1]! + 0.114 * b[i * 4 + 2]!;

test('tintSelection recolours selected pixels, keeps their texture and leaves the rest alone', () => {
  const rgba = patch([30, 40, 90]); // navy
  const before = Buffer.from(rgba);
  const mask = new Uint8Array(400).map((_, i) => (i < 300 ? 255 : 0));
  const orange = parseColour('orange')!.rgb;
  assert.ok(chromaDistance(rgba, mask, orange) > 60);
  tintSelection(rgba, mask, orange, 20, 20);
  assert.ok(chromaDistance(rgba, mask, orange) < 8, 'selection is now orange');
  // Texture: brightness differences between pixels survive (same ordering, similar spread).
  const a = Array.from({ length: 300 }, (_, i) => luma(before, i)), b = Array.from({ length: 300 }, (_, i) => luma(rgba, i));
  const ma = a.reduce((s, v) => s + v) / 300, mb = b.reduce((s, v) => s + v) / 300;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < 300; i++) { sab += (a[i]! - ma) * (b[i]! - mb); saa += (a[i]! - ma) ** 2; sbb += (b[i]! - mb) ** 2; }
  assert.ok(sab / Math.sqrt(saa * sbb) > 0.95, 'brightness pattern kept');
  assert.deepEqual(rgba.subarray(300 * 4), before.subarray(300 * 4), 'unselected pixels untouched');
});

test('lockChroma pulls a drifted render toward the target without touching luma', () => {
  const rgba = patch([60, 60, 140]);
  const mask = new Uint8Array(400).fill(255);
  const red = parseColour('red')!.rgb;
  const lumaBefore = Array.from({ length: 400 }, (_, i) => luma(rgba, i));
  const gap = lockChroma(rgba, mask, red);
  assert.ok(gap > 12);
  assert.ok(chromaDistance(rgba, mask, red) < gap * 0.3);
  for (let i = 0; i < 400; i++) assert.ok(Math.abs(luma(rgba, i) - lumaBefore[i]!) < 25, 'luma roughly kept (clipping aside)');
  // Already on target: nothing changes.
  const onTarget = patch([200, 30, 35]);
  const copy = Buffer.from(onTarget);
  assert.equal(lockChroma(onTarget, mask, red), 0);
  assert.deepEqual(onTarget, copy);
});

test('productSelection leaves backdrop the mask overshoots, but keeps white parts of the product', () => {
  const w = 60, h = 40;
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    // A smooth light-grey studio gradient...
    const v = 235 + Math.round((i % w) / w * 12);
    rgba.fill(v, i * 4, i * 4 + 3);
    rgba[i * 4 + 3] = 255;
  }
  const px = (x: number, y: number, v: number) => rgba.fill(v, (y * w + x) * 4, (y * w + x) * 4 + 3);
  // ...with a product: dark outline around a white panel (x 20-44, y 10-30).
  for (let y = 10; y <= 30; y++) for (let x = 20; x <= 44; x++) px(x, y, y === 10 || y === 30 || x === 20 || x === 44 ? 30 : 250);
  // The mask covers the panel plus a strip of backdrop to its left (x 12-19).
  const mask = new Uint8Array(w * h);
  for (let y = 10; y <= 30; y++) for (let x = 12; x <= 44; x++) mask[y * w + x] = 255;
  const product = productSelection(rgba, mask, w, h);
  assert.equal(product[20 * w + 14], 0, 'backdrop strip excluded');
  assert.equal(product[20 * w + 30], 255, 'white panel inside the outline kept');
  assert.equal(product[10 * w + 30], 255, 'outline kept');
  // If the backdrop would be most of the selection, the user meant it: keep everything.
  const bgOnly = new Uint8Array(w * h);
  for (let y = 0; y < 8; y++) for (let x = 0; x < w; x++) bgOnly[y * w + x] = 255;
  assert.deepEqual(productSelection(rgba, bgOnly, w, h), bgOnly);
});

test('tinting dark leather white keeps its grain instead of clipping to flat white', () => {
  const w = 80, h = 40, n = w * h;
  const rgba = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i / w) | 0;
    // Dark leather: broad highlight band plus fine grain.
    const v = 30 + 120 * Math.exp(-((y - 12) ** 2) / 30) + ((x * 7 + y * 13) % 9) * 3;
    rgba.fill(Math.round(v), i * 4, i * 4 + 3);
    rgba[i * 4 + 3] = 255;
  }
  const before = Buffer.from(rgba);
  tintSelection(rgba, new Uint8Array(n).fill(255), parseColour('white')!.rgb, w, h);
  const lum = Array.from({ length: n }, (_, i) => luma(rgba, i));
  const mean = lum.reduce((a, b) => a + b) / n;
  assert.ok(mean > 200, `reads as white (mean ${mean.toFixed(0)})`);
  assert.ok(lum.filter((v) => v >= 254).length < n * 0.02, 'almost nothing clips');
  // Neighbouring-pixel grain survives.
  let gBefore = 0, gAfter = 0;
  for (let i = 1; i < n; i++) if (i % w) { gBefore += Math.abs(luma(before, i) - luma(before, i - 1)); gAfter += Math.abs(lum[i]! - lum[i - 1]!); }
  assert.ok(gAfter > gBefore * 0.5, `grain kept (${(gAfter / gBefore).toFixed(2)} of original)`);
  // Mid colours are unaffected by the fit: orange on mid-grey keeps full contrast.
  const mid = patch([120, 120, 120], 40);
  const midBefore = Buffer.from(mid);
  tintSelection(mid, new Uint8Array(400).fill(255), parseColour('orange')!.rgb, 20, 20);
  const spread = (b: Buffer) => { const l = Array.from({ length: 400 }, (_, i) => luma(b, i)); return Math.max(...l) - Math.min(...l); };
  assert.ok(Math.abs(spread(mid) - spread(midBefore)) < 4);
});