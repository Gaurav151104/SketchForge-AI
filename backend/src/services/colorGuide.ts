/**
 * Colour guidance for selective edits.
 *
 * Diffusion at full denoise ignores the selection's current pixels, so a colour named in the prompt
 * competes with the surrounding context (an inpainting model copies it; a restyle can come out half
 * done). When the prompt names a colour, the selection is first recoloured to it, keeping the original
 * brightness variations (texture, seams, shading), and the model then refines that at reduced denoise.
 * A final check pulls the selection's average chroma to the target if the model still drifted.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface TargetColour {
  name: string;
  rgb: Rgb;
}

// Product-colour vocabulary, sRGB. Multi-word names are matched before single words.
const COLOURS: Record<string, [number, number, number]> = {
  'sky blue': [110, 170, 225], 'royal blue': [45, 85, 200], 'navy blue': [25, 35, 85], 'baby blue': [160, 200, 235],
  'forest green': [35, 90, 45], 'olive green': [100, 110, 45], 'sage green': [140, 165, 130], 'mint green': [160, 225, 190],
  'hot pink': [235, 70, 150], 'off white': [240, 236, 225], 'light grey': [200, 200, 200], 'light gray': [200, 200, 200],
  'dark grey': [70, 70, 72], 'dark gray': [70, 70, 72], 'gunmetal': [75, 80, 88],
  red: [200, 30, 35], crimson: [185, 20, 50], scarlet: [230, 40, 30], burgundy: [115, 20, 40], maroon: [110, 25, 30],
  wine: [115, 30, 50], orange: [245, 110, 20], amber: [240, 160, 30], yellow: [245, 210, 40], mustard: [205, 160, 40],
  gold: [205, 160, 60], lime: [150, 210, 50], green: [40, 150, 60], emerald: [20, 125, 75], olive: [100, 110, 45],
  sage: [140, 165, 130], mint: [160, 225, 190], teal: [20, 125, 130], turquoise: [50, 190, 190], cyan: [40, 190, 220],
  blue: [35, 90, 200], navy: [25, 35, 85], cobalt: [30, 70, 170], indigo: [60, 40, 130], purple: [110, 45, 150],
  violet: [130, 70, 190], lavender: [180, 160, 220], lilac: [195, 165, 215], magenta: [200, 40, 150], pink: [240, 150, 180],
  rose: [220, 110, 130], coral: [245, 120, 95], peach: [250, 185, 150], brown: [110, 70, 40], chocolate: [80, 45, 25],
  cognac: [150, 75, 30], tan: [195, 150, 100], camel: [190, 140, 85], caramel: [180, 110, 50], beige: [220, 200, 165],
  khaki: [190, 175, 125], cream: [245, 235, 210], ivory: [245, 240, 225], white: [245, 245, 245], grey: [128, 128, 130],
  gray: [128, 128, 130], charcoal: [55, 57, 60], silver: [190, 192, 196], black: [22, 22, 24],
};
const NAMES = Object.keys(COLOURS).sort((a, b) => b.length - a.length);

const clamp = (v: number, lo = 0, hi = 255) => Math.min(hi, Math.max(lo, v));

// BT.601 YCbCr: luma carries texture and shading, chroma carries colour.
const toY = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const toCb = (r: number, g: number, b: number) => -0.168736 * r - 0.331264 * g + 0.5 * b;
const toCr = (r: number, g: number, b: number) => 0.5 * r - 0.418688 * g - 0.081312 * b;

/** The first colour the prompt names, adjusted by a preceding "dark", "light", "bright"... Null if none. */
export function parseColour(prompt: string): TargetColour | null {
  const text = ' ' + prompt.toLowerCase().replace(/[^a-z\s-]/g, ' ').replace(/-/g, ' ').replace(/\s+/g, ' ') + ' ';
  let best: { name: string; index: number } | null = null;
  for (const name of NAMES) {
    const index = text.indexOf(' ' + name + ' ');
    // Earliest mention wins; at the same position the longer name (sorted first) wins.
    if (index >= 0 && (!best || index < best.index)) best = { name, index };
  }
  if (!best) return null;
  const before = text.slice(0, best.index).trim().split(' ').slice(-2);
  let [r, g, b] = COLOURS[best.name]!;
  const mix = (t: [number, number, number], k: number) => [r, g, b] = [r + (t[0] - r) * k, g + (t[1] - g) * k, b + (t[2] - b) * k];
  if (before.some((w) => ['dark', 'deep', 'rich'].includes(w))) mix([0, 0, 0], 0.35);
  else if (before.some((w) => ['light', 'pale', 'pastel', 'soft'].includes(w))) mix([255, 255, 255], 0.4);
  else if (before.some((w) => ['bright', 'vivid', 'neon', 'electric'].includes(w))) {
    // Push saturation: move away from the colour's own grey.
    const y = toY(r, g, b);
    [r, g, b] = [clamp(y + (r - y) * 1.2), clamp(y + (g - y) * 1.2), clamp(y + (b - y) * 1.2)];
  }
  const prefix = before.filter((w) => ['dark', 'deep', 'rich', 'light', 'pale', 'pastel', 'soft', 'bright', 'vivid', 'neon', 'electric'].includes(w));
  return { name: [...prefix, best.name].join(' '), rgb: { r: Math.round(r), g: Math.round(g), b: Math.round(b) } };
}

/** Box blur of a single-channel image, two passes (close to Gaussian). */
function blur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  let a = src, b = new Float32Array(w * h);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      let s = 0;
      const row = y * w;
      for (let x = -r; x <= r; x++) s += a[row + Math.min(w - 1, Math.max(0, x))]!;
      for (let x = 0; x < w; x++) {
        b[row + x] = s / (2 * r + 1);
        s += a[row + Math.min(w - 1, x + r + 1)]! - a[row + Math.max(0, x - r)]!;
      }
    }
    const c = new Float32Array(w * h);
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += b[Math.min(h - 1, Math.max(0, y)) * w + x]!;
      for (let y = 0; y < h; y++) {
        c[y * w + x] = s / (2 * r + 1);
        s += b[Math.min(h - 1, y + r + 1) * w + x]! - b[Math.max(0, y - r) * w + x]!;
      }
    }
    a = c;
    b = new Float32Array(w * h);
  }
  return a;
}

const percentile = (values: number[], p: number) => {
  if (!values.length) return 0;
  const s = values.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]!;
};

/**
 * Recolours the selected pixels to the target while keeping their brightness detail. Brightness is
 * split into broad shading (blurred luma) and fine texture (the rest: grain, creases, stitching).
 * Texture keeps its full amplitude; shading is compressed only as much as the target's brightness
 * leaves room for, and for very light or dark targets the mean may move up to 35 levels inward so
 * nothing clips (a black-to-white change no longer flattens into pure white). Chroma becomes the
 * target's. RGBA in place, `width` × `height`; mask is one byte per pixel (>= 128 = selected).
 */
export function tintSelection(rgba: Buffer | Uint8Array, mask: Uint8Array, target: Rgb, width: number, height: number): void {
  const n = mask.length;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) luma[i] = toY(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
  const shade = blur(luma, width, height, Math.max(2, Math.round(Math.max(width, height) / 120)));
  const dShade: number[] = [], fineUp: number[] = [], fineDown: number[] = [];
  let sum = 0, count = 0;
  for (let i = 0; i < n; i++) if (mask[i]! >= 128) { sum += shade[i]!; count++; }
  if (!count) return;
  const meanShade = sum / count;
  for (let i = 0; i < n; i++) {
    if (mask[i]! < 128) continue;
    dShade.push(shade[i]! - meanShade);
    const d = luma[i]! - shade[i]!;
    if (d > 0) fineUp.push(d);
    else fineDown.push(-d);
  }
  const lo = Math.min(0, percentile(dShade, 0.02)), hi = Math.max(0, percentile(dShade, 0.98));
  const up = percentile(fineUp, 0.98), down = percentile(fineDown, 0.98);
  const ty = toY(target.r, target.g, target.b), tcb = toCb(target.r, target.g, target.b), tcr = toCr(target.r, target.g, target.b);
  const MIN = 8, MAX = 250, SHIFT = 35;
  // Shading gain that fits around a centre with the fine texture kept whole.
  const gain = (c: number) => Math.min(1, hi > 0 ? (MAX - c - up) / hi : 1, lo < 0 ? (c - MIN - down) / -lo : 1);
  // Keep the target's brightness when the detail fits well enough; otherwise move toward the side with
  // more room (at most 15 levels, or SHIFT for near-white and near-black) (a white target becomes a light grey-white that still shows grain).
  const towards = MAX - ty < ty - MIN ? -1 : 1;
  let centre = ty, k = gain(ty);
  // Only near-white and near-black targets may move far; a mid colour would visibly change shade.
  const limit = ty > 190 || ty < 30 ? SHIFT : 15;
  for (let s = 5; s <= limit && k < 0.4; s += 5) {
    const c = Math.min(MAX, Math.max(MIN, ty + towards * s));
    if (gain(c) > k) { centre = c; k = gain(c); }
  }
  let fg = 1;
  if (k < 0.15) {
    k = 0.15;
    fg = Math.max(0.1, Math.min(1, up > 0 ? (MAX - centre - k * hi) / up : 1, down > 0 ? (centre - MIN + k * lo) / down : 1));
  }
  for (let i = 0; i < n; i++) {
    if (mask[i]! < 128) continue;
    const p = i * 4;
    const y = clamp(centre + (shade[i]! - meanShade) * k + (luma[i]! - shade[i]!) * fg);
    rgba[p] = clamp(Math.round(y + 1.402 * tcr));
    rgba[p + 1] = clamp(Math.round(y - 0.344136 * tcb - 0.714136 * tcr));
    rgba[p + 2] = clamp(Math.round(y + 1.772 * tcb));
  }
}

/**
 * The selection minus plain backdrop: light, near-neutral pixels connected to the crop's border
 * through such pixels with only gentle steps between neighbours (studio walls and floors are smooth
 * gradients; product edges are not). A mask drawn a little past the product would otherwise paint
 * the backdrop, and at reduced denoise the model keeps it (a coloured fringe). Falls back to the
 * whole selection if the backdrop would claim most of it (the user selected background on purpose).
 */
export function productSelection(rgba: Buffer | Uint8Array, mask: Uint8Array, width: number, height: number): Uint8Array {
  const n = width * height;
  const backdropLike = (i: number) => {
    const r = rgba[i * 4]!, g = rgba[i * 4 + 1]!, b = rgba[i * 4 + 2]!;
    return Math.min(r, g, b) >= 185 && Math.max(r, g, b) - Math.min(r, g, b) <= 16;
  };
  const step = (i: number, j: number) =>
    Math.max(Math.abs(rgba[i * 4]! - rgba[j * 4]!), Math.abs(rgba[i * 4 + 1]! - rgba[j * 4 + 1]!), Math.abs(rgba[i * 4 + 2]! - rgba[j * 4 + 2]!));
  const seen = new Uint8Array(n);
  const stack: number[] = [];
  const seed = (i: number) => { if (!seen[i] && backdropLike(i)) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < width; x++) { seed(x); seed((height - 1) * width + x); }
  for (let y = 1; y < height - 1; y++) { seed(y * width); seed(y * width + width - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % width;
    for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (j < 0 || j >= n || seen[j] || !backdropLike(j) || step(i, j) > 4) continue;
      seen[j] = 1;
      stack.push(j);
    }
  }
  let selected = 0, backdrop = 0;
  const product = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]! < 128) continue;
    selected++;
    if (seen[i]) backdrop++;
    else product[i] = 255;
  }
  return backdrop > selected * 0.5 ? mask : product;
}
/** Mean chroma distance (0–~180) between the selection and the target. */
export function chromaDistance(rgba: Buffer | Uint8Array, mask: Uint8Array, target: Rgb): number {
  let cb = 0, cr = 0, n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]! < 128) continue;
    const p = i * 4;
    cb += toCb(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!);
    cr += toCr(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!);
    n++;
  }
  if (!n) return 0;
  return Math.hypot(cb / n - toCb(target.r, target.g, target.b), cr / n - toCr(target.r, target.g, target.b));
}

/**
 * If the render's average colour in the selection is still off target, shifts its chroma toward the
 * target by `amount` (0–1) of the gap. Luma, and so texture and shading, is untouched.
 */
export function lockChroma(rgba: Buffer | Uint8Array, mask: Uint8Array, target: Rgb, amount = 0.85, tolerance = 12): number {
  const gap = chromaDistance(rgba, mask, target);
  if (gap <= tolerance) return 0;
  let cb = 0, cr = 0, n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]! < 128) continue;
    const p = i * 4;
    cb += toCb(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!);
    cr += toCr(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!);
    n++;
  }
  const dcb = (toCb(target.r, target.g, target.b) - cb / n) * amount;
  const dcr = (toCr(target.r, target.g, target.b) - cr / n) * amount;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]! < 128) continue;
    const p = i * 4;
    const r = rgba[p]!, g = rgba[p + 1]!, b = rgba[p + 2]!;
    const y = toY(r, g, b), pcb = toCb(r, g, b) + dcb, pcr = toCr(r, g, b) + dcr;
    rgba[p] = clamp(Math.round(y + 1.402 * pcr));
    rgba[p + 1] = clamp(Math.round(y - 0.344136 * pcb - 0.714136 * pcr));
    rgba[p + 2] = clamp(Math.round(y + 1.772 * pcb));
  }
  return gap;
}
