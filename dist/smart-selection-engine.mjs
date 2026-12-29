// Deterministic CPU segmentation. Input is borrowed and must stay immutable.
// Generators also allow a cooperative fallback when module workers are unavailable.
function finish(steps) {
  let step;
  do step = steps.next(); while (!step.done);
  return step.value;
}

export function* prepareSteps(data, width, height) {
  const n = width * height;
  if (![width, height].every(v => Number.isInteger(v) && v > 0 && v <= 8192) ||
      n > 4000000 || !(data instanceof Uint8ClampedArray) || data.length !== n * 4)
    throw new RangeError('Expected an RGBA image up to four megapixels.');
  const light = new Uint8Array(n);
  const texture = new Uint8Array(n);
  const horizontal = new Uint8Array(n);
  const vertical = new Uint8Array(n);
  // Directional edge cost includes chromatic transitions of equal luminance.
  function contrast(i, j) {
    const a = i * 4, b = j * 4;
    return (Math.abs(data[a]-data[b]) + Math.abs(data[a+1]-data[b+1]) +
      Math.abs(data[a+2]-data[b+2]) + Math.abs(light[i]-light[j])) >> 2;
  }
  for (let i = 0; i < n; i++) {
    if (!(i & 16383)) yield;
    const k = 4*i;
    light[i] = (77*data[k] + 150*data[k+1] + 29*data[k+2]) >> 8;
    if (i % width) horizontal[i] = contrast(i, i-1);
    if (i >= width) vertical[i] = contrast(i, i-width);
  }
  for (let i = 0; i < n; i++) {
    if (!(i & 16383)) yield;
    const x = i % width;
    const sum = horizontal[i] + vertical[i] + (x+1 < width ? horizontal[i+1] : 0) +
      (i+width < n ? vertical[i+width] : 0);
    texture[i] = sum >> 2;
  }
  return { data, width, height, light, texture, horizontal, vertical };
}

export function prepare(...args) {
  return finish(prepareSteps(...args));
}

export function select(features, options) {
  return finish(selectSteps(features, options));
}

export function* selectSteps(features, { points, sensitivity = 50 }) {
  const { data, width: w, height: h, light, texture, horizontal, vertical } = features;
  const n = w*h;
  if (!Number.isFinite(sensitivity) || sensitivity < 0 || sensitivity > 100)
    throw new RangeError('Sensitivity must be 0–100.');
  if (!Array.isArray(points) || !points.length || points.length > 16)
    throw new RangeError('Use 1–16 points.');
  const seeds = new Map();
  for (const { x, y, negative = false } of points) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= w || y < 0 || y >= h)
      throw new RangeError('Point outside image.');
    const i = y*w+x;
    if (!data[4*i+3]) throw new Error('Choose a visible pixel.');
    seeds.set(i, negative);
  }
  const positive = [], negative = [];
  for (const [i, exclude] of seeds) (exclude ? negative : positive).push(i);
  if (!positive.length) throw new Error('Keep at least one positive point.');

  const mask = new Uint8Array(n);
  const queue = new Uint32Array(n);
  const visited = new Uint8Array(n);
  const directions = [-1, 1, -w, w];
  const valid = (p, d) => d === 0 ? p%w > 0 : d === 1 ? p%w < w-1 : d === 2 ? p >= w : p+w < n;
  const edge = (p,q,d) => d < 2 ? horizontal[Math.max(p,q)] : vertical[Math.max(p,q)];
  // A small patch estimates local texture. The clicked pixel anchors colour
  // so a thin wire is not outvoted by surrounding background.
  let pass = 0, first = n, last = -1;
  for (const seed of positive) {
    pass++;
    const start = seed*4;
    const sx = seed%w, sy = Math.floor(seed/w);
    let noise = 0, samples = 0;
    for (let y=Math.max(0,sy-2); y<=Math.min(h-1,sy+2); y++) {
      for (let x=Math.max(0,sx-2); x<=Math.min(w-1,sx+2); x++) {
        noise += Math.min(32,texture[y*w+x]);
        samples++;
      }
    }
    noise /= samples;
    const limit = 7 + sensitivity*.64 + Math.min(5, noise*.5);
    const step = 1 + sensitivity*.11 + Math.min(25,noise*1.45);
    const chroma = Math.max(data[start], data[start+1], data[start+2]) -
      Math.min(data[start], data[start+1], data[start+2]);
    const saturated = chroma > 38;
    const u = 2*data[start]-data[start+1]-data[start+2];
    const v = 1.732*(data[start+1]-data[start+2]);
    const seedStrength = Math.sqrt(u*u+v*v);
    const hueGate = Math.cos(.009*sensitivity)*seedStrength;
    let tail = 1;
    queue[0] = seed;
    visited[seed] = pass;
    mask[seed] = 255;
    for (let head=0; head<tail; head++) {
      if (!(head & 8191)) yield;
      const p = queue[head];
      if (p < first) first = p;
      if (p > last) last = p;
      for (let d=0; d<4; d++) {
        if (!valid(p,d)) continue;
        const q = p+directions[d], k = q*4;
        if (visited[q] === pass || !data[k+3]) continue;
        // Retry a failed edge from another direction, but cache colour rejection.
        if (edge(p,q,d) > step + Math.min(14,texture[p]*.4) + (saturated ? 22 : 0)) continue;
        // Reject sustained ramps across a blurred seam even if each immediate
        // step is small. Use only on smooth patches to preserve woven texture.
        if (!saturated && noise < 8 && valid(p,d^1) && valid(q,d) &&
            Math.abs(light[p-directions[d]]-light[q+directions[d]]) > step*2.6 + 6) continue;
        visited[q] = pass;
        const delta = light[q]-light[seed];
        const colour = Math.abs(data[k]-data[start]-delta) +
          Math.abs(data[k+1]-data[start+1]-delta) + Math.abs(data[k+2]-data[start+2]-delta);
        let matches = colour*.35 + Math.abs(delta)*.85 + Math.abs(texture[q]-noise)*.24 <= limit;
        if (saturated) {
          const a = 2*data[k]-data[k+1]-data[k+2], b = 1.732*(data[k+1]-data[k+2]);
          const strength = Math.sqrt(a*a+b*b);
          matches = (strength > Math.max(28,Math.min(92,seedStrength*.45)) &&
            a*u+b*v > hueGate*strength) || colour*.48 + Math.abs(delta) < limit*.65;
        }
        if (!matches) continue;
        mask[q] = 255;
        queue[tail++] = q;
      }
    }
  }

  // A negative seed outside the proposed region is deliberately a no-op.
  // Inside, simultaneous waves partition only connected candidate pixels.
  if (negative.length) visited.fill(0);
  let tail = 0;
  if (negative.length) {
    for (const p of [...negative,...positive]) {
      if (!mask[p]) continue;
      queue[tail++] = p;
      visited[p] = seeds.get(p) ? 2 : 1;
    }
    for (let head=0; head<tail; head++) {
      if (!(head & 8191)) yield;
      const p = queue[head];
      if (visited[p] === 2) mask[p] = 0;
      for (let d=0; d<4; d++) {
        const q = p+directions[d];
        if (valid(p,d) && mask[q] && !visited[q]) {
          visited[q] = visited[p];
          queue[tail++] = q;
        }
      }
    }
  }
  // One synchronous topology pass. Preserve two-neighbour lines and explicit
  // prompts. Fill isolated pinholes only on low-contrast opaque interiors.
  visited.fill(0);
  visited.set(mask.subarray(first,last+1),first);
  for (let p=Math.max(w,first); p<=Math.min(last,n-w-1); p++) {
    if (!((p-first) & 16383)) yield;
    if (p%w === 0 || p%w === w-1 || seeds.has(p)) continue;
    const count = mask[p-1]+mask[p+1]+mask[p-w]+mask[p+w];
    if (mask[p] && count <= 255) visited[p] = 0;
    if (!mask[p] && count === 1020 && texture[p] < 24 && data[4*p+3] === 255) visited[p] = 255;
  }
  mask.fill(0);
  let rim = 0, weak = 0, border = false, components = 0, selected = 0;
  // Reconstruct only seeded components and measure their exposed edges.
  for (const seed of positive) {
    if (mask[seed]) continue;
    components++;
    mask[seed] = 255;
    queue[0] = seed;
    tail = 1;
    for (let head=0; head<tail; head++) {
      if (!(head & 8191)) yield;
      const p = queue[head];
      for (let d=0; d<4; d++) {
        if (!valid(p,d)) { border = true; continue; }
        const q = p+directions[d];
        if (!visited[q]) {
          rim++;
          if (edge(p,q,d) < 8) weak++;
        } else if (!mask[q]) {
          mask[q] = 255;
          queue[tail++] = q;
        }
      }
    }
    selected += tail;
  }
  const warnings = [];
  if (selected/n > .65) warnings.push('Over 65% selected. Check for background spill.');
  if (border) warnings.push('Touches the image edge.');
  if (selected < 32) warnings.push('Tiny region. Try higher sensitivity.');
  if (rim && weak/rim > .45) warnings.push('Low contrast along much of the boundary. Inspect the outline.');
  if (components > 1) warnings.push(components + ' separate regions. Check the gaps.');
  return { mask, selected, components, warnings };
}
