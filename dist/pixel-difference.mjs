// Compare source RGBA bytes directly, including RGB under transparent pixels.
// Only the diagnostic output is composited against white and made opaque.
export function pixelDifference(before, after) {
  const { width, height, data: a } = before;
  const b = after.data;
  const total = width * height;
  if (width !== after.width || height !== after.height ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || !Number.isSafeInteger(total * 4)) {
    throw new RangeError('Images must have matching positive dimensions.');
  }
  for (const bytes of [a, b]) {
    if (!(bytes instanceof Uint8ClampedArray || bytes instanceof Uint8Array) ||
        bytes.length !== total * 4) {
      throw new TypeError('Expected four RGBA bytes per pixel.');
    }
  }

  const data = new Uint8ClampedArray(a.length);
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] ||
        a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      changed++;
      // Studio orange (#fa541f).
      data[i] = 250;
      data[i + 1] = 84;
      data[i + 2] = 31;
    } else {
      const luminance = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
      const gray = 232 - (255 - luminance) * (a[i + 3] / 255) * 0.62;
      data[i] = data[i + 1] = data[i + 2] = gray;
    }
    data[i + 3] = 255;
  }
  return { data, total, changed, unchanged: total - changed, percent: 100 * changed / total };
}
