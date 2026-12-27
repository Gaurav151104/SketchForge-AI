export const formats = {
  wide: [1920, 1080], social: [1080, 1350], large: [3840, 2160], print: [2480, 3508],
};
export const stages = ['Original sketch', 'AI render', 'Final edit'];

export function validateSize(w, h) {
  if (![w, h].every(n => Number.isInteger(n) && n > 0 && n <= 8192) || w * h > 24000000)
    throw new Error('Choose an image up to 8192 px per side and 24 megapixels.');
}

// Read the encoded dimensions before allocating a full-size bitmap.
export function inspect(bytes, type) {
  const data = new DataView(bytes);
  const tag = (i, n) => String.fromCharCode(...new Uint8Array(bytes, i, n));
  const u8 = i => data.getUint8(i);
  const le = i => data.getUint16(i, true);
  let w, h;
  if (type === 'image/png' && tag(0, 8) === '\x89PNG\r\n\x1a\n' && tag(12, 4) === 'IHDR') {
    w = data.getUint32(16);
    h = data.getUint32(20);
  } else if (type === 'image/webp' && tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') {
    switch (tag(12, 4)) {
      case 'VP8 ':
        w = le(26) & 16383;
        h = le(28) & 16383;
        break;
      case 'VP8L':
        w = (le(21) & 16383) + 1;
        h = ((le(22) >> 6) | ((u8(24) & 15) << 10)) + 1;
        break;
      case 'VP8X':
        w = 1 + le(24) + u8(26) * 65536;
        h = 1 + le(27) + u8(29) * 65536;
    }
  } else if (type === 'image/jpeg' && data.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 8 < bytes.byteLength && u8(i) === 255) {
      while (u8(i) === 255) i++;
      const marker = u8(i++);
      if ([192, 193, 194].includes(marker)) {
        h = data.getUint16(i + 3);
        w = data.getUint16(i + 5);
        break;
      }
      const length = data.getUint16(i);
      if (length < 2 || marker === 218) break;
      i += length;
    }
  }
  if (!w || !h) throw new Error('Choose a valid PNG, JPEG or WebP file.');
  validateSize(w, h);
}

export function contain(w, h, x, y, width, height) {
  const scale = Math.min(width / w, height / h);
  return [x + (width - w * scale) / 2, y + (height - h * scale) / 2, w * scale, h * scale];
}

// Rank quantised colours by area. Prefer distinct shades before filling near duplicates.
export function palette(rgba) {
  const bins = new Map();
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const key = (rgba[i] >> 4) * 256 + (rgba[i+1] >> 4) * 16 + (rgba[i+2] >> 4);
    const bin = bins.get(key) ?? { count: 0, sum: [0, 0, 0] };
    bin.count++;
    for (let c = 0; c < 3; c++) bin.sum[c] += rgba[i+c];
    bins.set(key, bin);
  }
  const ranked = [...bins.values()].sort((a,b) => b.count - a.count)
    .map(({count, sum}) => sum.map(v => Math.round(v / count)));
  const result = [];
  for (const rgb of ranked) {
    if (result.every(prev => Math.hypot(...rgb.map((v,i) => v - prev[i])) >= 125)) result.push(rgb);
    if (result.length === 5) break;
  }
  for (const rgb of ranked) {
    if (result.length === 5) break;
    if (!result.includes(rgb)) result.push(rgb);
  }
  return result.map(rgb => '#' + rgb.map(v => v.toString(16).padStart(2,'0')).join('').toUpperCase());
}

export function frames(layout, portrait, w, h) {
  const gap = 18;
  if (layout === 'comparison') {
    const col = (w - 2 * gap) / 3;
    return [0,1,2].map(i => [i * (col + gap), 0, col, h]);
  }
  if (layout === 'showcase' && !portrait) {
    const side = w * .235, half = (h - gap) / 2;
    return [[w-side,0,side,half], [w-side,half+gap,side,half], [0,0,w-side-gap,h]];
  }
  if (portrait) {
    const small = Math.round(h * (layout === 'showcase' ? .26 : .36));
    const half = (w - gap) / 2;
    const first = layout === 'showcase';
    return [
      [0, first ? h-small : 0, half, small],
      [half+gap, first ? h-small : 0, half, small],
      [0, first ? 0 : small+gap, w, h-small-gap],
    ];
  }
  const left = w * .32, half = (h - gap) / 2;
  return [[0,0,left,half], [0,half+gap,left,half], [left+gap,0,w-left-gap,h]];
}

export function drawBoard(canvas, { layout, format, images, colours, fields }) {
  const [width, height] = formats[format];
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  const tall = height > width;
  const W = tall ? 1000 : 1600;
  const H = W * height / width;
  const pad = tall ? 54 : 64, inner = W - pad * 2;
  const ink = '#191917', orange = '#fa541f';
  ctx.setTransform(width/W, 0, 0, width/W, 0, 0);
  ctx.imageSmoothingQuality = 'high';
  const box = (x,y,w,h,colour) => {
    ctx.fillStyle = colour;
    ctx.fillRect(x,y,w,h);
  };
  function label(value,x,y,max,size,font = 'Mono, monospace', colour = ink) {
    ctx.fillStyle = colour;
    ctx.font = size + 'px ' + font;
    ctx.fillText(value,x,y,max);
  }
  function paragraph(value,x,y,max) {
    ctx.font = '21px Inter, sans-serif';
    let line = '', row = 0;
    for (const word of value.trim().split(/\s+/)) {
      const next = line ? line + ' ' + word : word;
      if (line && row < 3 && ctx.measureText(next).width > max) {
        label(line,x,y + row++ * 27,max,21,'Inter, sans-serif');
        line = word;
      } else line = next;
    }
    label(line,x,y + row * 27,max,21,'Inter, sans-serif');
  }
  box(0,0,W,H,'#f9f8f4');
  box(pad,42,40,6,orange);
  label((fields.category || 'Product design').toUpperCase(),pad+54,53,inner*.6,19);
  label('SketchForge AI',W-pad-168,54,168,24,'Display, sans-serif');
  label(fields.title || 'Untitled project',pad,132,inner*.66,76,'Display, sans-serif');
  label(fields.designer,pad+inner*.70,126,inner*.30,25,'Inter, sans-serif');

  const footer = H - (tall ? 290 : 195);
  const areas = frames(layout,tall,inner,footer - 188);
  areas.forEach(([left,top,w,h],i) => {
    const x = pad + left, y = 164 + top;
    box(x,y,w,h,'white');
    box(x,y,w,3,i === 2 ? orange : ink);
    label('0' + (i+1) + '  /  ' + stages[i].toUpperCase(),x+16,y+30,w-32,17);
    const image = images[i];
    if (image) ctx.drawImage(image,...contain(image.width,image.height,x+12,y+40,w-24,h-52));
    else {
      const cx = x+w/2, cy = y+h/2+12;
      box(cx-14,cy-1,28,2,'#bbb9b2');
      box(cx-1,cy-14,2,28,'#bbb9b2');
    }
  });

  box(pad,footer,inner,1,'#aaa9a3');
  const split = inner * (tall ? .60 : .43);
  label('DESIGN NOTES',pad,footer+32,split,17);
  paragraph(fields.description,pad,footer+66,split-32);
  label('MATERIALS & COLOURS',pad+split,footer+32,inner-split,17);
  paragraph(fields.materials,pad+split,footer+66,tall ? inner-split : inner*.245);
  const span = tall ? inner : inner*.28;
  const x = W-pad-span, y = tall ? H-100 : footer+24;
  label('FINAL PALETTE',x,y+8,span,17);
  colours.forEach((hex,i) => {
    const step = span/5;
    box(x+i*step,y+22,step-4,34,hex);
    label(hex,x+i*step,y+79,step-4,17);
  });
}
