// One reversible XOR patch per changed tile. Edits never mutate a version or its backing buffer.
const tile = 32;

export function diff(a, b, width, channels) {
  if (a === b) return [];
  if (a.length !== b.length || a.length % (width * channels)) throw Error('History size mismatch.');
  const height = a.length / width / channels;
  const patches = [];
  for (let y = 0; y < height; y += tile) {
    for (let x = 0; x < width; x += tile) {
      const span = Math.min(tile, width - x) * channels;
      const rows = Math.min(tile, height - y);
      const start = (y * width + x) * channels;
      let bytes;
      for (let row = 0; row < rows; row++) {
        const offset = start + row * width * channels;
        for (let k = 0; k < span; k++) {
          const delta = a[offset + k] ^ b[offset + k];
          if (delta) {
            bytes ??= new Uint8Array(rows * span);
            bytes[row * span + k] = delta;
          }
        }
      }
      if (bytes) patches.push({ start, span, bytes });
    }
  }
  return patches;
}

export function replay(data, patches, stride) {
  if (!patches.length) return data;
  const out = data.slice();
  for (const { start, span, bytes } of patches) {
    for (let j = 0; j < bytes.length; j += span) {
      const offset = start + (j / span) * stride;
      for (let k = 0; k < span; k++) out[offset + k] ^= bytes[j + k];
    }
  }
  return out;
}

const metadata = ({ empty, parent, feather }) => ({ empty, parent, feather });

export class History {
  past = [];
  future = [];

  record(prev, next) {
    const w = prev.image.width;
    const image = diff(prev.image.data, next.image.data, w, 4);
    const mask = diff(prev.mask, next.mask, w, 1);
    if (
      !image.length &&
      !mask.length &&
      prev.parent === next.parent &&
      prev.empty === next.empty &&
      prev.feather === next.feather
    )
      return;
    this.past.push({ image, mask, from: metadata(prev), to: metadata(next) });
    if (this.past.length > 12) this.past.shift();
    this.future.length = 0;
  }

  step(doc, redo = false) {
    const entry = (redo ? this.future : this.past).pop();
    if (!entry) return doc;
    (redo ? this.past : this.future).push(entry);
    const { width, height, data } = doc.image;
    return {
      ...doc,
      ...(redo ? entry.to : entry.from),
      image: entry.image.length
        ? new ImageData(replay(data, entry.image, width * 4), width, height)
        : doc.image,
      mask: replay(doc.mask, entry.mask, width),
    };
  }
}
