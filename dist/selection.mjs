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
