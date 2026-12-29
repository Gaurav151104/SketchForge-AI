// The approved mask is binary. Never derive it from the display overlay or feathered weights.
export function combine(base, stroke, mode) {
  if (base.length !== stroke.length) throw Error('Selection dimensions differ.');
  const out = new Uint8Array(base.length);
  for (let i = 0; i < out.length; i++) {
    const inside =
      mode === 'add' ? base[i] || stroke[i] : mode === 'subtract' ? base[i] && !stroke[i] : stroke[i];
    out[i] = inside ? 255 : 0;
  }
  return out;
}

export const invert = (mask) => mask.map((v) => (v ? 0 : 255));

// Counts the binary mask against the real canvas size. Any non-zero value is selected.
export function coverage(mask, width, height) {
  const total = width * height;
  if (!Number.isInteger(total) || total <= 0 || mask.length !== total) throw Error('Invalid selection size.');
  let selected = 0;
  for (let i = 0; i < total; i++) if (mask[i]) selected++;
  return { selected, protected: total - selected, total, ratio: selected / total };
}

// Never shows 0% for a tiny selection or 100% for one that leaves pixels protected.
export function coverageLabel({ selected, total }) {
  if (!selected) return '0%';
  if (selected === total) return '100%';
  const percent = (100 * selected) / total;
  if (percent < 0.1) return '<0.1%';
  if (percent > 99.9) return '>99.9%';
  return percent.toFixed(1) + '%';
}

// Two-pass chamfer distance to the nearest unselected pixel, in document pixels.
// Image borders are not selection boundaries. Even a one-pixel selection stays editable.
export function feather(mask, w, h, radius) {
  if (mask.length !== w * h) throw Error('Invalid selection size.');
  if (!radius) return mask;
  const d = Float32Array.from(mask, (v) => (v ? radius + 1 : 0));
  for (let i = 0; i < d.length; i++) {
    if (!d[i]) continue;
    const x = i % w;
    if (x) d[i] = Math.min(d[i], d[i - 1] + 1);
    if (i < w) continue;
    d[i] = Math.min(
      d[i],
      d[i - w] + 1,
      x ? d[i - w - 1] + Math.SQRT2 : Infinity,
      x < w - 1 ? d[i - w + 1] + Math.SQRT2 : Infinity,
    );
  }
  for (let i = d.length - 1; i >= 0; i--) {
    if (!d[i]) continue;
    const x = i % w;
    if (x < w - 1) d[i] = Math.min(d[i], d[i + 1] + 1);
    if (i >= d.length - w) continue;
    d[i] = Math.min(
      d[i],
      d[i + w] + 1,
      x ? d[i + w - 1] + Math.SQRT2 : Infinity,
      x < w - 1 ? d[i + w + 1] + Math.SQRT2 : Infinity,
    );
  }
  return mask.map((_, i) => Math.round((255 * d[i]) / (radius + 1)));
}

// Decode the full mask before replacing any live selection. Never threshold artwork.
export function binaryMask({ width, height, data }, w, h) {
  if (width !== w || height !== h || data.length !== w * h * 4)
    throw Error('Mask must be ' + w + ' × ' + h + ' pixels.');
  const mask = new Uint8Array(w * h);
  let selected = false;
  for (let i = 0, j = 0; i < mask.length; i++, j += 4) {
    const value = data[j];
    if ((value !== 0 && value !== 255) || data[j+1] !== value || data[j+2] !== value || data[j+3] !== 255)
      throw Error('Use an opaque black and white mask. White selects and black protects.');
    mask[i] = value;
    if (value) selected = true;
  }
  if (!selected) throw Error('The mask is empty. Mark the area to edit in white.');
  return mask;
}

export function maskPixels(mask, overlay = false) {
  const data = new Uint8ClampedArray(mask.length * 4);
  for (let i = 0; i < mask.length; i++) {
    const j = i * 4;
    data[j] = overlay ? 27 : mask[i];
    data[j + 1] = overlay ? 173 : mask[i];
    data[j + 2] = overlay ? 210 : mask[i];
    data[j + 3] = overlay ? mask[i] : 255;
  }
  return data;
}

// Box blur of one channel, two passes per axis (close to a Gaussian), in place.
function soften(values, w, h, r) {
  const line = new Float32Array(Math.max(w, h));
  const pass = (count, length, at) => {
    for (let n = 0; n < count; n++) {
      for (let i = 0; i < length; i++) line[i] = values[at(n, i)];
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += line[Math.min(length - 1, Math.max(0, i))];
      for (let i = 0; i < length; i++) {
        values[at(n, i)] = sum / (2 * r + 1);
        sum += line[Math.min(length - 1, i + r + 1)] - line[Math.max(0, i - r)];
      }
    }
  };
  for (let k = 0; k < 2; k++) {
    pass(h, w, (y, x) => y * w + x);
    pass(w, h, (x, y) => y * w + x);
  }
}

// A whole-image render often shifts the overall tone (a warmer backdrop, a lighter shadow).
// Composited through a selection, that shift shows as a patch. Measure it just outside the
// selection, where both images should agree, and remove it from the result near the edge.
// Large differences there are real content changes and are ignored. Only result pixels that
// look like their surroundings (the same backdrop or shadow) are corrected, so new content
// such as a recoloured part keeps its colour. Far inside the selection nothing changes.
export function blendEdges(source, result, approved, options = {}) {
  const { width: w, height: h, data } = source;
  const ring = options.ring ?? 8;
  const reach = options.reach ?? Math.max(8, Math.round(Math.max(w, h) / 16));
  const limit = options.limit ?? 48;
  const similar = options.similar ?? 24;
  const outside = feather(invert(approved), w, h, ring);
  const depth = feather(approved, w, h, reach);
  const weight = new Float32Array(w * h);
  const shift = [0, 1, 2].map(() => new Float32Array(w * h));
  const around = [0, 1, 2].map(() => new Float32Array(w * h));
  for (let i = 0; i < weight.length; i++) {
    if (approved[i] || outside[i] === 255 || result.data[4 * i + 3] < 255) continue;
    const d = [0, 1, 2].map((c) => data[4 * i + c] - result.data[4 * i + c]);
    if (Math.max(...d.map(Math.abs)) > limit) continue;
    weight[i] = 1;
    for (let c = 0; c < 3; c++) {
      shift[c][i] = d[c];
      around[c][i] = result.data[4 * i + c];
    }
  }
  soften(weight, w, h, reach);
  for (const s of [...shift, ...around]) soften(s, w, h, reach);
  const out = result.data.slice();
  for (let i = 0; i < weight.length; i++) {
    if (!approved[i] || weight[i] < 1e-3) continue;
    const fade = Math.min(1, 2 - (2 * depth[i]) / 255);
    if (fade <= 0) continue;
    let gap = 0;
    for (let c = 0; c < 3; c++) gap += (result.data[4 * i + c] - around[c][i] / weight[i]) ** 2;
    const amount = fade * Math.exp(-gap / (2 * similar * similar));
    if (amount < 0.01) continue;
    for (let c = 0; c < 3; c++) out[4 * i + c] = result.data[4 * i + c] + (amount * shift[c][i]) / weight[i];
  }
  return { width: w, height: h, data: out };
}

// Always copy the frozen source first. Never resize, redraw or encode the protected area.
export function composite(source, result, approved, radius = 0) {
  const { width, height, data } = source;
  if (
    result.width !== width ||
    result.height !== height ||
    data.length !== width * height * 4 ||
    result.data.length !== data.length ||
    approved.length !== width * height
  )
    throw Error('Result, image and mask must have identical dimensions.');
  if (!approved.some(Boolean)) throw Error('Select a component first.');
  const weights = feather(approved, width, height, radius);
  const out = data.slice();
  for (let i = 0; i < approved.length; i++) {
    if (!approved[i]) continue;
    const j = 4 * i;
    const amount = (weights[i] * result.data[j + 3]) / 65025;
    for (let k = j; k < j + 3; k++) out[k] = data[k] + amount * (result.data[k] - data[k]);
  }
  return out;
}
