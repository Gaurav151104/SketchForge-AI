// Document-space textures. Each render starts from the same unmodified RGBA buffer.
export const finishes = [
  // key, label, suggested dye, roughness, reflection, grain angle
  ['leather', 'Leather', '#9b482a', 46, 38, 10],
  ['suede', 'Suede', '#ae805b', 89, 16, 30],
  ['mesh', 'Air mesh', '#528474', 67, 21, 12],
  ['carbon', 'Carbon fibre', '#38414c', 28, 62, 45],
  ['rubber', 'Rubber', '#313337', 76, 20, 0],
  ['brushed', 'Brushed aluminium', '#a7abb4', 34, 79, 0],
  ['denim', 'Denim', '#35517b', 78, 15, 12],
  ['canvas', 'Canvas', '#bea381', 81, 13, 0],
  ['gloss', 'Gloss plastic', '#c53630', 12, 86, 0],
  ['matte', 'Matte plastic', '#c4bcb0', 68, 27, 0],
];
export const parameters = [
  ['strength', 'Texture', 0, 100, '%'],
  ['scale', 'Scale', 50, 250, '%'],
  ['angle', 'Grain direction', -90, 90, '°'],
  ['rough', 'Roughness', 0, 100, '%'],
  ['reflect', 'Reflectivity', 0, 100, '%'],
  ['lamp', 'Light angle', -180, 180, '°'],
];
export function preset(key) {
  const row = finishes.find(r => r[0] === key);
  if (!row) throw Error('Unknown finish');
  const [id, , color, rough, reflect, angle] = row;
  return { id, color, rough, reflect, angle, strength: 80, scale: 100, lamp: -125 };
}
export function validate(recipe) {
  preset(recipe.id);
  if (!/^#[0-9a-f]{6}$/i.test(recipe.color)) throw Error('Use a six-digit hex color.');
  for (const [key, , min, max] of parameters) {
    if (!Number.isFinite(recipe[key]) || recipe[key] < min || recipe[key] > max)
      throw Error('Invalid ' + key);
  }
}
const limit = x => Math.max(0, Math.min(1, x));
const fract = x => x - Math.floor(x);
const tau = Math.PI * 2;

function grain(x, y) {
  let n = Math.imul(x, 1597334677) ^ Math.imul(y, 3812015801);
  n = Math.imul(n ^ (n >>> 16), 2246822519);
  return ((n ^ (n >>> 13)) >>> 0) / 4294967296 - 0.5;
}
function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y);
  let a = x - i, b = y - j;
  a *= a * (3 - 2 * a);
  b *= b * (3 - 2 * b);
  return (1 - b) * ((1 - a) * grain(i, j) + a * grain(i + 1, j)) +
         b * ((1 - a) * grain(i, j + 1) + a * grain(i + 1, j + 1));
}

// Distance between nearest and second-nearest seeded cells gives leather creases.
function pebble(x, y) {
  let near = 9, far = 9;
  const a = Math.floor(x), b = Math.floor(y);
  for (let i = a - 1; i <= a + 1; i++) {
    for (let j = b - 1; j <= b + 1; j++) {
      const u = i + 0.5 + 0.84 * grain(i, j) - x;
      const v = j + 0.5 + 0.84 * grain(j + 41, i) - y;
      const d = u * u + v * v;
      if (d < near) { far = near; near = d; }
      else if (d < far) far = d;
    }
  }
  return limit((far - near) * 7);
}
function pattern(id, u, v, n) {
  switch (id) {
    case 'leather':
      return (pebble(u / 6, v / 4.6) - 0.8) * 0.34 + 0.18 * n + noise(u / 15, v / 14) * 0.1;
    case 'suede':
      return 0.36 * n + noise(u / 3, v / 1.2) * 0.32 + noise(u / 15, v / 8) * 0.23;
    case 'mesh': {
      const dx = fract(u / 7 + Math.floor(v / 6) * 0.5) - 0.5, dy = fract(v / 6) - 0.5;
      const d = dx * dx + 0.68 * dy * dy;
      return 0.14 - 0.96 * limit((0.098 - d) * 22) + 0.14 * Math.cos(34 * d) + n * 0.17;
    }
    case 'carbon': {
      const a = u / 6, b = v / 6;
      const horizontal = ((Math.floor(a) - Math.floor(b)) & 3) < 2;
      const t = horizontal ? b : a;
      return (horizontal ? 0.18 : -0.21) - 0.22 * Math.cos(tau * t) +
        0.08 * Math.sin(3 * tau * t) + n * 0.08;
    }
    case 'rubber': return 0.17 * n - 0.16 * Math.max(0, n * 3 - 0.9) + noise(u / 3, v / 3) * 0.07;
    case 'brushed': return 0.48 * noise(u / 38, v) + 0.22 * noise(u / 11, v * 1.6) + 0.08 * n;
    case 'denim': {
      const twill = Math.cos((u + v) * tau / 5.6);
      return 0.27 * twill + 0.18 * Math.sin(u * 2.5) + 0.29 * n + noise(u, v / 17) * 0.21;
    }
    case 'canvas': {
      const a = Math.cos(u * tau / 4.3), b = Math.cos(v * tau / 4.3);
      return 0.29 * a * b + 0.13 * (a + b) + 0.26 * n;
    }
    case 'gloss': return 0.028 * noise(u / 6, v / 2) + n * 0.018;
    case 'matte': return 0.11 * n + 0.06 * noise(u / 2, v / 2);
  }
}

export function surface(image, mask) {
  const { width: w, height: h, data } = image;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 ||
      data.length !== w * h * 4 || mask.length !== w * h || !(mask instanceof Uint8Array))
    throw Error('The selection and canvas must have matching dimensions.');
  let x0 = w, y0 = h, x1 = -1, y1 = -1, total = 0, light = 0;
  const lum = j => (data[j] * 0.28 + data[j+1] * 0.58 + data[j+2] * 0.14) / 255;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || !data[i * 4 + 3]) continue;
    const x = i % w, y = Math.floor(i / w);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    light += lum(i * 4) * mask[i]; total += mask[i];
  }
  if (!total) throw Error('Select a visible part of the design first.');
  const mean = Math.max(0.14, light / total);
  const bounds = { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  function render(recipe) {
    validate(recipe);
    const { id, color, scale, angle, reflect, rough, strength, lamp } = recipe;
    const dye = color.slice(1).match(/../g).map(c => parseInt(c, 16));
    const cos = Math.cos(angle * tau / 360) * 100 / scale;
    const sin = Math.sin(angle * tau / 360) * 100 / scale;
    const lx = Math.cos(lamp * tau / 360), ly = Math.sin(lamp * tau / 360);
    const gloss = 1 - rough / 100, spec = reflect / 100;
    const out = data.slice();
    let changed = 0;
    for (let y = y0; y <= y1; y++) {
      const ny = 2 * (y - y0 + 0.5) / bounds.height - 1;
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x, j = i * 4;
        if (!mask[i] || !data[j+3]) continue;
        const nx = 2 * (x - x0 + 0.5) / bounds.width - 1;
        const u = x * cos + y * sin, v = y * cos - x * sin;
        const fleck = grain(Math.floor(u * 1.3), Math.floor(v * 1.3));
        const texture = pattern(id, u, v, fleck) * strength / 100;
        const facing = nx * lx + ny * ly;
        const across = nx * ly - ny * lx;
        const l = lum(j);
        // Preserve highlights and seams in the source, even with a dark dye.
        const relief = 0.22 + 0.78 * Math.min(1.55, (l + 0.07) / (mean + 0.07));
        const diffuse = (0.92 + facing * 0.19 - 0.076 * (nx * nx + ny * ny)) * relief;
        const band = facing - 0.37 + texture * 0.16;
        const spread = id === 'brushed' ? 0.09 : 0.5;
        const highlight = Math.exp(-(band * band + spread * across * across) * (2 + 30 * gloss * gloss));
        const shine = spec * (highlight * (28 + 176 * gloss) + 135 * Math.max(0, l - mean)) * relief;
        const modulation = Math.max(0.05, 1 + texture);
        for (let k = j; k < j+3; k++) {
          const tone = (dye[k-j] * diffuse + shine + 6 * rough / 100) * modulation;
          out[k] = data[k] + (Math.min(255, Math.max(0, tone)) - data[k]) * mask[i] / 255;
        }
        if (out[j] !== data[j] || out[j+1] !== data[j+1] || out[j+2] !== data[j+2]) changed++;
      }
    }
    return { pixels: out, changed };
  }
  return { bounds, render };
}
