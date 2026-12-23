import type { Rgba } from './images.ts';

/**
 * Hard (binary) composite: editable pixels come from the candidate, every
 * protected pixel is copied byte-for-byte from the base.
 *
 * Feathering is deliberately NOT applied here. The studio applies its inward
 * feather once, when it imports the result against the same mask, so blending
 * happens exactly once across frontend and backend.
 */
export function compositeHard(base: Rgba, candidate: Rgba, mask: Uint8Array): { image: Rgba; changedPixels: number } {
  if (base.width !== candidate.width || base.height !== candidate.height || mask.length !== base.width * base.height)
    throw new RangeError('Base, candidate and mask sizes differ.');
  const out = Buffer.from(base.data);
  let changedPixels = 0;
  for (let p = 0; p < mask.length; p++) {
    if (mask[p]! < 128) continue;
    const i = p * 4;
    const r = candidate.data[i]!,
      g = candidate.data[i + 1]!,
      b = candidate.data[i + 2]!;
    if (r !== out[i] || g !== out[i + 1] || b !== out[i + 2] || out[i + 3] !== 255) changedPixels++;
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = 255;
  }
  return { image: { data: out, width: base.width, height: base.height }, changedPixels };
}

/** Number of protected bytes that differ between base and result. Must be 0. */
export function protectedMismatches(base: Rgba, result: Rgba, mask: Uint8Array): number {
  let n = 0;
  for (let p = 0; p < mask.length; p++) {
    if (mask[p]! >= 128) continue;
    const i = p * 4;
    for (let c = 0; c < 4; c++) if (base.data[i + c] !== result.data[i + c]) n++;
  }
  return n;
}
