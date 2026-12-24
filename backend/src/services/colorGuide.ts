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

/**
 * Recolours the selected pixels to the target while keeping their brightness detail: the selection's
 * mean luma moves to the target's, deviations from the mean (texture, seams, shading) are kept, and the
 * chroma becomes the target's. RGBA in place; mask is one byte per pixel (>= 128 = selected).
 */
export function tintSelection(rgba: Buffer | Uint8Array, mask: Uint8Array, target: Rgb): void {
  let sum = 0, n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]! >= 128) { sum += toY(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!); n++; }
  if (!n) return;
  const meanY = sum / n;
  const ty = toY(target.r, target.g, target.b), tcb = toCb(target.r, target.g, target.b), tcr = toCr(target.r, target.g, target.b);
  // Keep relative shading, but compress it for very dark or very light targets so it fits the range.
  const room = Math.min(ty, 255 - ty);
  const contrast = Math.min(1, Math.max(0.35, room / 90));
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]! < 128) continue;
    const p = i * 4;
    const y = clamp(ty + (toY(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!) - meanY) * contrast);
    rgba[p] = clamp(Math.round(y + 1.402 * tcr));
    rgba[p + 1] = clamp(Math.round(y - 0.344136 * tcb - 0.714136 * tcr));
    rgba[p + 2] = clamp(Math.round(y + 1.772 * tcb));
  }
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
