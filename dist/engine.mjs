import layers from './normals.mjs';

// Infer local surface normals from four pairs of contour distances.
// Scratch arrays are reused across pixels. A worker owns the model instance.
const features = new Float32Array(4);
const outputs = layers.map(({ bias }) => new Float32Array(bias.length));
export function normal(x, y, diagonal, reverse) {
  features[0] = x;
  features[1] = y;
  features[2] = diagonal;
  features[3] = reverse;
  let input = features;
  for (let l = 0; l < layers.length; l++) {
    const { weights, bias } = layers[l],
      output = outputs[l];
    for (let i = 0; i < bias.length; i++) {
      let sum = bias[i];
      for (let j = 0; j < input.length; j++) sum += input[j] * weights[i][j];
      output[i] = l === layers.length - 1 ? sum : Math.max(0, sum);
    }
    input = output;
  }
  const length = Math.hypot(...input) || 1;
  for (let i = 0; i < 3; i++) input[i] /= length;
  return input;
}

// Scan both ways along each axis in linear time. Features are invariant to scale.
function signedRatio(field, w, h, dx, dy) {
  const distances = new Uint16Array(field.length);
  const ratio = new Float32Array(field.length);
  const startY = dy < 0 ? h - 1 : 0,
    deltaY = dy < 0 ? -1 : 1,
    stride = dy * w + dx;
  for (let y = startY; y >= 0 && y < h; y += deltaY) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (field[i]) distances[i] = x < dx || (dy && y === startY) ? 1 : distances[i - stride] + 1;
    }
  }
  for (let y = h - 1 - startY; y >= 0 && y < h; y -= deltaY) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!field[i]) continue;
      const a = distances[i],
        b = (distances[i] = x + dx >= w || (dy && y === h - 1 - startY) ? 1 : distances[i + stride] + 1);
      ratio[i] = (a - b) / (a + b - 1);
    }
  }
  return ratio;
}

// Respect image borders, and avoid diagonal leaks between touching contours.
function flood(w, h, seeds, accepted) {
  const mask = new Uint8Array(w * h),
    queue = new Int32Array(w * h);
  let start = 0,
    end = 0;
  function visit(i) {
    if (!mask[i] && accepted(i)) {
      mask[i] = 255;
      queue[end++] = i;
    }
  }
  for (const i of seeds) visit(i);
  while (start < end) {
    const i = queue[start++];
    if (i >= w) visit(i - w);
    if (i < mask.length - w) visit(i + w);
    if (i % w) visit(i - 1);
    if (i % w < w - 1) visit(i + 1);
  }
  return mask;
}

export function pickArea(data, w, h, x, y, tolerance = 46) {
  if (x < 0 || y < 0 || x >= w || y >= h) throw new RangeError('Pick inside the canvas.');
  const i = y * w + x,
    k = i * 4;
  const r = data[k],
    g = data[k + 1],
    b = data[k + 2];
  // On saturated materials the same pigment can look very bright or very
  // dark. Measure hue in the chromatic plane independently of luminance.
  const u = 2 * r - g - b,
    v = Math.sqrt(3) * (g - b);
  const chroma = Math.hypot(u, v),
    colored = chroma > 85;
  const hueLimit = Math.cos(tolerance * 0.0095);
  return flood(w, h, [i], (p) => {
    const j = p * 4;
    if (colored) {
      const a = 2 * data[j] - data[j + 1] - data[j + 2],
        c = Math.sqrt(3) * (data[j + 1] - data[j + 2]);
      const strength = Math.hypot(a, c);
      const threshold = Math.max(25, Math.min(chroma * 0.55, 190 - tolerance * 2));
      if (strength > threshold && u * a + v * c >= chroma * strength * hueLimit) return true;
    }
    return (
      (data[j] - r) ** 2 + (data[j + 1] - g) ** 2 + (data[j + 2] - b) ** 2 <=
      (colored ? Math.min(tolerance, 28) : tolerance) ** 2 * 3
    );
  });
}

export function enclosed(data, w, h) {
  const light = new Uint8Array(w * h);
  const edges = [];
  for (let x = 0; x < w; x++) edges.push(x, w * (h - 1) + x);
  for (let y = 0; y < h; y++) edges.push(y * w, y * w + w - 1);
  for (let i = 0; i < light.length; i++) {
    const j = i * 4;
    light[i] = data[j] * 0.3 + data[j + 1] * 0.59 + data[j + 2] * 0.11 > 164 ? 255 : 0;
  }
  const outside = flood(w, h, edges, (i) => light[i]);
  for (let i = 0; i < light.length; i++) if (outside[i]) light[i] = 0;
  return light;
}

function smooth(values, w, h) {
  // Short separable blur suppresses steps caused by pixel-quantized contours.
  const tmp = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const x = i % w;
    tmp[i] =
      (values[i] * 2 + (x ? values[i - 1] : values[i]) + (x === w - 1 ? values[i] : values[i + 1])) *
      0.25;
  }
  for (let i = 0; i < tmp.length; i++) {
    values[i] =
      (tmp[i] * 2 + (i < w ? tmp[i] : tmp[i - w]) + (i + w >= tmp.length ? tmp[i] : tmp[i + w])) * 0.25;
  }
  return values;
}

export function finish({ data, w, h, mask, material, color }) {
  if (data.length !== w * h * 4 || (mask && mask.length !== w * h))
    throw Error('Unexpected canvas dimensions.');
  const region = mask || enclosed(data, w, h);
  if (!region.some(Boolean))
    throw Error(
      mask
        ? 'Select an area first.'
        : 'Close a dark outline first, or brush over the area you want to shade.',
    );
  const tint = material === 'tint';
  const axes = tint
    ? []
    : [
        [1, 0],
        [0, 1],
        [1, 1],
        [1, -1],
      ].map(([dx, dy]) => smooth(signedRatio(region, w, h, dx, dy), w, h));
  const out = data.slice();
  for (let i = 0; i < region.length; i++) {
    if (!region[i]) continue;
    const j = i * 4,
      weight = region[i] / 255;
    const light = (0.3 * data[j] + 0.59 * data[j + 1] + 0.11 * data[j + 2]) / 255;
    let brightness = 1,
      shine = 0;
    if (tint) {
      // Retain the source's small-scale tonal differences and highlights.
      const high = Math.max(data[j], data[j + 1], data[j + 2]) / 255;
      const low = Math.min(data[j], data[j + 1], data[j + 2]) / 255;
      const value = (high + low) * 0.5;
      brightness = Math.min(1, 0.08 + value * 1.65);
      shine = Math.max(0, (value - 0.55) * 335);
    } else {
      const [x, y, z] = normal(axes[0][i], axes[1][i], axes[2][i], axes[3][i]);
      const dot = Math.max(0, -0.42 * x - 0.58 * y + 0.695 * z);
      const half = Math.max(0, -0.23 * x - 0.32 * y + 0.919 * z);
      brightness = 0.34 + 0.77 * dot;
      shine = 84 * half ** 18 + 25 * (1 - z) ** 3;
      if (material === 'metal') {
        const sky = Math.sin(8 * y + 2 * x + 1.4 * z);
        brightness = 0.37 + dot * 0.35 + sky * 0.32;
        shine = 120 * Math.max(0, sky) ** 5 + 58 * half ** 3;
      } else if (material === 'fabric') {
        const row = Math.floor(i / w),
          col = i % w;
        const thread = Math.sin(col * 1.35 + row * 0.41) * Math.cos(row * 1.15 - col * 0.42);
        brightness += thread * 0.14;
        shine = 24 * half ** 4 + thread * 10;
      }
      if (mask) brightness *= 0.42 + 0.69 * light;
    }
    for (let c = 0; c < 3; c++) {
      const shade = Math.min(255, Math.max(0, color[c] * brightness + shine));
      out[j + c] = data[j + c] + weight * (shade - data[j + c]);
    }
  }
  return out;
}
