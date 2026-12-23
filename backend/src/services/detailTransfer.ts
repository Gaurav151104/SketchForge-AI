import type { Rgba } from './images.ts';
import type { Region } from './masks.ts';

/**
 * Detail transfer for masked edits. The model renders the selection at a fraction of the canvas
 * resolution (576 px long side for the whole crop), so after upscaling the edited area is softer
 * than its surroundings, and its colour can be blotchy. This keeps what the model is good at,
 * the new colour and the broad shading, and takes the fine texture back from the original:
 *
 *   luma   = low(candidate) + amount · high(original) + (1 − amount) · high(candidate)
 *   chroma = candidate chroma, unchanged
 *
 * Chroma is left alone on purpose: smoothing it bled colour across part boundaries inside the
 * selection (an orange midsole into a navy outsole). The radius is small (2 px) so only grain
 * and fine texture move across; larger radii carried the old part outlines into the new shape.
 *
 * amount 0 returns the candidate unchanged. Use high values for colour or finish changes
 * ("make the sole orange") and 0 when the material itself changes (mesh to leather), where the
 * old texture is not wanted. Only pixels inside `region` change; the caller hard-composites
 * the result with the mask, so protected pixels stay byte-identical either way.
 */
export function transferDetail(base: Rgba, candidate: Rgba, region: Region, amount: number, radius = 2): Rgba {
  if (amount <= 0) return candidate;
  if (base.width !== candidate.width || base.height !== candidate.height) throw new RangeError('Base and candidate sizes differ.');
  const { left, top, width: w, height: h } = region;
  const n = w * h;
  const bY = new Float32Array(n), cY = new Float32Array(n);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = ((top + y) * base.width + left + x) * 4, p = y * w + x;
      const br = base.data[i]!, bg = base.data[i + 1]!, bb = base.data[i + 2]!;
      const r = candidate.data[i]!, g = candidate.data[i + 1]!, b = candidate.data[i + 2]!;
      bY[p] = 0.299 * br + 0.587 * bg + 0.114 * bb;
      cY[p] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  const bLow = blur(bY, w, h, radius), cLow = blur(cY, w, h, radius);

  const out: Rgba = { data: Buffer.from(candidate.data), width: candidate.width, height: candidate.height };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x, i = ((top + y) * base.width + left + x) * 4;
      // Shift all three channels by the luma change: hue and saturation stay the candidate's.
      const shift = amount * (bY[p]! - bLow[p]! - (cY[p]! - cLow[p]!));
      out.data[i] = clamp(candidate.data[i]! + shift);
      out.data[i + 1] = clamp(candidate.data[i + 1]! + shift);
      out.data[i + 2] = clamp(candidate.data[i + 2]! + shift);
    }
  return out;
}

const clamp = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** Three box blurs approximate a Gaussian. Edges clamp. */
export function blur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  let a = src, b = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++) {
    boxH(a, b, w, h, r);
    const c = new Float32Array(src.length);
    boxV(b, c, w, h, r);
    a = c;
  }
  return a;
}

function boxH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))]!;
    for (let x = 0; x < w; x++) {
      dst[row + x] = sum / k;
      sum += src[row + Math.min(w - 1, x + r + 1)]! - src[row + Math.max(0, x - r)]!;
    }
  }
}

function boxV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const k = 2 * r + 1;
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += src[Math.min(h - 1, Math.max(0, y)) * w + x]!;
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / k;
      sum += src[Math.min(h - 1, y + r + 1) * w + x]! - src[Math.max(0, y - r) * w + x]!;
    }
  }
}
