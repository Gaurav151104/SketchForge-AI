/**
 * Sketch cleanup before ControlNet. Designers leave faint perspective and construction lines
 * across the page; the lineart ControlNet treats every line as structure, so they come back as
 * patterns in the background of the render. Cleanup keeps the drawing and drops the page noise:
 *
 *  1. Strong strokes (dark lines) locate the object. Gaps are closed and outlines filled, so
 *     the object region includes everything inside its silhouette plus a small margin.
 *  2. Outside that region everything turns white: faint guides, smudges, paper texture.
 *  3. Inside, very faint marks are dropped and the remaining tones are stretched, so outlines
 *     and detail lines stay crisp while hatching and shading are kept.
 *
 * Works on 8-bit greyscale, dark lines on a light page. Pure, so it is unit tested directly.
 */

export interface CleanupOptions {
  /** Darkness (0–255) a stroke needs to count as part of the object. Default: adaptive, 60–100. */
  strongDarkness?: number;
  /** Radius (px) used to bridge gaps in outlines before filling. Also the margin kept around the object. */
  closeRadius?: number;
  /** Inside the object, darkness below this is treated as paper. */
  faintDarkness?: number;
}

export interface CleanupResult {
  image: Uint8Array;
  /** False when the input does not look like a line drawing and was returned unchanged. */
  applied: boolean;
  /** Share of the page kept as object region (0–1). */
  objectShare: number;
  /** 1 inside the drawing's region (silhouette plus margin), 0 on the page. Null when cleanup was not applied. */
  object: Uint8Array | null;
}

/** Inputs with less light page than this are photos or dense renders, not sketches. */
const MIN_PAGE_SHARE = 0.5;

/** Binary dilation with a (2r+1)² square, separable, linear time. */
export function dilate(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let count = 0;
    const row = y * w;
    for (let x = 0; x < Math.min(r, w); x++) count += src[row + x]!;
    for (let x = 0; x < w; x++) {
      if (x + r < w) count += src[row + x + r]!;
      if (x - r - 1 >= 0) count -= src[row + x - r - 1]!;
      tmp[row + x] = count > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y < Math.min(r, h); y++) count += tmp[y * w + x]!;
    for (let y = 0; y < h; y++) {
      if (y + r < h) count += tmp[(y + r) * w + x]!;
      if (y - r - 1 >= 0) count -= tmp[(y - r - 1) * w + x]!;
      out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

/** Marks pixels not reachable from the border through open (0) pixels: the inside of closed outlines. */
export function fillEnclosed(walls: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!walls[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) (push(x), push((h - 1) * w + x));
  for (let y = 0; y < h; y++) (push(y * w), push(y * w + w - 1));
  while (stack.length) {
    const i = stack.pop()!, x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < w * (h - 1)) push(i + w);
  }
  const inside = new Uint8Array(w * h);
  for (let i = 0; i < inside.length; i++) inside[i] = outside[i] ? 0 : 1;
  return inside;
}

/** Clears 4-connected regions smaller than `share` of the largest region. */
export function dropSmallRegions(region: Uint8Array, w: number, h: number, share: number): Uint8Array {
  const label = new Int32Array(w * h).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < region.length; start++) {
    if (!region[start] || label[start] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!, x = i % w;
      size++;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
        if (j >= 0 && j < region.length && region[j] && label[j] === -1) {
          label[j] = id;
          stack.push(j);
        }
    }
    sizes.push(size);
  }
  const min = Math.max(0, ...sizes) * share;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = label[i]! >= 0 && sizes[label[i]!]! >= min ? 1 : 0;
  return out;
}

/** Darkness at the given fraction of the darkest pixels (0–255). */
function darknessPercentile(grey: Uint8Array, p: number): number {
  const hist = new Uint32Array(256);
  for (const v of grey) hist[255 - v]!++;
  let left = Math.round(grey.length * (1 - p));
  for (let d = 0; d < 256; d++) if ((left -= hist[d]!) <= 0) return d;
  return 255;
}

export function cleanSketch(grey: Uint8Array, w: number, h: number, opts: CleanupOptions = {}): CleanupResult {
  const n = w * h;
  let page = 0;
  for (const v of grey) if (v >= 200) page++;
  if (page / n < MIN_PAGE_SHARE) return { image: grey, applied: false, objectShare: 1, object: null };

  // Adaptive: a light pencil sketch has no pure-black lines, so take half its darkest tones.
  const strong = opts.strongDarkness ?? Math.max(60, Math.min(100, Math.round(darknessPercentile(grey, 0.005) / 2)));
  const r = opts.closeRadius ?? Math.max(4, Math.round(Math.max(w, h) / 100));
  const faint = opts.faintDarkness ?? 40;

  const lines = new Uint8Array(n);
  for (let i = 0; i < n; i++) lines[i] = 255 - grey[i]! >= strong ? 1 : 0;
  // Where faint guides cross they add up to a short dark dash, which passes as a stroke. Such
  // fragments are tiny next to the drawing, so regions under 1% of the largest one are dropped.
  const object = dropSmallRegions(fillEnclosed(dilate(lines, w, h, r), w, h), w, h, 0.01);

  let kept = 0;
  const out = new Uint8Array(n);
  const span = 230 - faint;
  for (let i = 0; i < n; i++) {
    if (!object[i]) {
      out[i] = 255;
      continue;
    }
    kept++;
    const d = 255 - grey[i]!;
    out[i] = d <= faint ? 255 : 255 - Math.min(255, Math.round(((d - faint) * 255) / span));
  }
  // Nothing recognisable as an object: leave the drawing alone rather than erase it.
  if (kept < n * 0.01) return { image: grey, applied: false, objectShare: kept / n, object: null };
  return { image: out, applied: true, objectShare: kept / n, object };
}
