// Dark strokes on light paper. All working buffers are private to this pass.
function threshold(data, w, h, offset) {
  const stride = w + 1;
  const sums = new Uint32Array(stride * (h + 1));
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, j = 4 * i;
      const luma = (77 * data[j] + 150 * data[j+1] + 29 * data[j+2]) / 256;
      gray[i] = Math.round(255 - (255 - luma) * data[j+3] / 255);
      row += gray[i];
      sums[(y+1)*stride+x+1] = row + sums[y*stride+x+1];
    }
  }
  const ink = new Uint8Array(gray.length);
  for (let y = 0; y < h; y++) {
    const top = Math.max(0, y-16), bottom = Math.min(h, y+17);
    for (let x = 0; x < w; x++) {
      const left = Math.max(0, x-16), right = Math.min(w, x+17);
      const sum = sums[bottom*stride+right] - sums[top*stride+right]
        - sums[bottom*stride+left] + sums[top*stride+left];
      const i = y*w+x;
      ink[i] = gray[i] + offset < sum / ((bottom-top)*(right-left)) || gray[i] < 48;
    }
  }
  return ink;
}

// Eight-connected strokes and four-connected paper keep diagonal walls sealed.
function components(ink, w, h, foreground, minimum) {
  const visited = new Uint8Array(ink.length);
  const queue = new Int32Array(ink.length);
  let count = 0;
  for (let start = 0; start < ink.length; start++) {
    if (visited[start] || ink[start] !== foreground) continue;
    let size = 1, border = false;
    visited[start] = 1;
    queue[0] = start;
    for (let head = 0; head < size; head++) {
      const i = queue[head], x = i % w, y = Math.floor(i/w);
      if (!x || !y || x === w-1 || y === h-1) border = true;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!foreground && dx && dy) continue;
          if (x+dx < 0 || x+dx >= w || y+dy < 0 || y+dy >= h) continue;
          const j = i + dx + dy*w;
          if (!visited[j] && ink[j] === foreground) {
            visited[j] = 1;
            queue[size++] = j;
          }
        }
      }
    }
    if (foreground ? size < minimum : !border) {
      count++;
      for (let k = 0; k < size; k++) {
        if (foreground) ink[queue[k]] = 0;
        else visited[queue[k]] = 2;
      }
    }
  }
  return { count, visited };
}

// Zhang-Suen thinning on a padded copy, including strokes at image edges.
function endpoints(ink, w, h) {
  const s = w + 2, a = new Uint8Array(s * (h+2));
  const active = new Int32Array(ink.length), remove = new Int32Array(ink.length);
  let n = 0;
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue;
    const j = i + 2*Math.floor(i/w) + s + 1;
    a[j] = 1;
    active[n++] = j;
  }
  const ring = [-s,1-s,1,s+1,s,s-1,-1,-s-1];
  let changed = true;
  for (let pass = 0; changed && pass < 48; pass++) {
    changed = false;
    for (let side = 0; side < 2; side++) {
      let length = 0;
      for (let k = 0; k < n; k++) {
        const i = active[k];
        if (!a[i]) continue;
        const N = a[i-s], E = a[i+1], S = a[i+s], W = a[i-1];
        if (side ? (N && W && (E || S)) : (E && S && (N || W))) continue;
        let neighbors = 0, transitions = 0, prev = a[i-s-1];
        for (const d of ring) {
          neighbors += a[i+d];
          if (!prev && a[i+d]) transitions++;
          prev = a[i+d];
        }
        if (neighbors >= 2 && neighbors <= 6 && transitions === 1) remove[length++] = i;
      }
      if (length) changed = true;
      for (let k = 0; k < length; k++) a[remove[k]] = 0;
    }
  }
  const ends = [];
  for (let k = 0; k < n; k++) {
    const i = active[k];
    if (!a[i]) continue;
    let neighbor = 0, degree = 0;
    for (const d of ring) if (a[i+d]) { degree++; neighbor = i+d; }
    if (degree === 1) {
      ends.push({ x:i%s-1, y:Math.floor(i/s)-1, dx:i%s-neighbor%s,
        dy:Math.floor(i/s)-Math.floor(neighbor/s) });
    }
  }
  return { ends, limited: changed };
}

// Pair nearby facing tips once. Never bridge across intervening strokes.
function faces(tip, x, y) {
  const dot = x*tip.dx + y*tip.dy;
  return dot > 0 && 2*dot*dot >= (x*x+y*y)*(tip.dx*tip.dx+tip.dy*tip.dy);
}

function gaps(ends, ink, w) {
  const index = new Map(), pairs = [];
  for (const tip of ends) index.set(tip.y*w+tip.x, tip);
  for (const a of ends) {
    if (!index.delete(a.y*w+a.x)) continue;
    let best = 257, match;
    for (let y = -16; y <= 16; y++) for (let x = -16; x <= 16; x++) {
      const distance = x*x+y*y;
      if (distance >= best || !faces(a,x,y) || a.x+x < 0 || a.x+x >= w) continue;
      const b = index.get((a.y+y)*w+a.x+x);
      if (!b || !faces(b,-x,-y)) continue;
      const path = [], steps = Math.max(Math.abs(x), Math.abs(y));
      for (let t = 1; t < steps; t++) {
        path.push(Math.round(a.y+y*t/steps)*w + Math.round(a.x+x*t/steps));
      }
      // Thinned endpoints can sit inside a thick stroke. Trim both caps.
      while (path.length && ink[path[0]]) path.shift();
      while (path.length && ink[path.at(-1)]) path.pop();
      const span = path.length * Math.sqrt(distance) / steps;
      if (span > 0 && span <= 8 && path.every(i => !ink[i])) {
        best = distance;
        match = { a, b, path };
      }
    }
    if (match) {
      pairs.push(match);
      index.delete(match.b.y*w+match.b.x);
    }
  }
  return pairs;
}

export function inspect(data, w, h, { offset = 12, clean = true, repair = false } = {}) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 ||
      w*h > 1200*800 || data.length !== w*h*4) throw Error('Invalid image dimensions');
  const ink = threshold(data, w, h, offset);
  const removed = clean ? components(ink, w, h, 1, 6).count : 0;
  let left = w, top = h, right = -1, bottom = -1, pixels = 0;
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue;
    const x = i%w, y = Math.floor(i/w);
    pixels++;
    left = Math.min(left,x);
    right = Math.max(right,x);
    top = Math.min(top,y);
    bottom = Math.max(bottom,y);
  }
  const dense = pixels > ink.length * 0.45;
  const initial = dense ? { ends:[], limited:true } : endpoints(ink,w,h);
  const limited = initial.limited || initial.ends.length > 5000;
  const pairs = limited ? [] : gaps(initial.ends,ink,w);
  if (repair) for (const pair of pairs) for (const i of pair.path) ink[i] = 1;
  const final = repair && pairs.length ? endpoints(ink,w,h) : initial;
  const regions = components(ink,w,h,0);
  const bounds = pixels ? { left, top, width:right-left+1, height:bottom-top+1 } : null;
  const clipped = left === 0 || top === 0 || right === w-1 || bottom === h-1;
  let advice = 'Enclosed areas found with no open ends detected. Check the preview for lost details.';
  if (!pixels) advice = 'No strokes detected. Try a lighter threshold or a clearer scan.';
  else if (limited) advice = 'Dense or complex input. Endpoint analysis is limited and repair is disabled.';
  else if (clipped) advice = 'Ink touches the edge. Check for clipped strokes before export.';
  else if (!regions.count) advice = 'No enclosed areas found. Check the orange endpoints before filling.';
  else if (final.ends.length) advice = 'Open ends remain. Check whether they are intentional details.';
  return { ink, paper:regions.visited, closed:regions.count, ends:final.ends, pairs,
    removed, bounds, advice, limited, clipped };
}

export function frame(bounds, width, height) {
  if (!bounds) return [0,0,width,height];
  const scale = 0.9 * Math.min(width/bounds.width, height/bounds.height);
  return [width/2-(bounds.left+bounds.width/2)*scale,
    height/2-(bounds.top+bounds.height/2)*scale,width*scale,height*scale];
}
