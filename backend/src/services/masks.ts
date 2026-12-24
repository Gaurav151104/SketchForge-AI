import type { Rgba } from './images.ts';

export interface Region {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Tight bounding box of nonzero mask pixels, or null for an empty mask. */
export function maskBounds(mask: Uint8Array, width: number, height: number): Region | null {
  let minX = width,
    minY = height,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!mask[row + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * Grows a region by `pad` pixels of context on each side and to at least
 * `minSide`, staying inside the canvas. Context around the selection helps a
 * model match lighting and style at the seam.
 */
export function expandRegion(r: Region, pad: number, width: number, height: number, minSide = 128): Region {
  const grow = (start: number, size: number, limit: number): [number, number] => {
    let lo = start - pad,
      hi = start + size + pad;
    const short = Math.min(limit, minSide) - (hi - lo);
    if (short > 0) {
      lo -= Math.ceil(short / 2);
      hi += Math.floor(short / 2);
    }
    if (lo < 0) {
      hi -= lo;
      lo = 0;
    }
    if (hi > limit) {
      lo -= hi - limit;
      hi = limit;
    }
    return [Math.max(0, lo), hi];
  };
  const [left, right] = grow(r.left, r.width, width);
  const [top, bottom] = grow(r.top, r.height, height);
  return { left, top, width: right - left, height: bottom - top };
}

export function cropRgba(img: Rgba, r: Region): Rgba {
  const data = Buffer.alloc(r.width * r.height * 4);
  for (let y = 0; y < r.height; y++) {
    const src = ((r.top + y) * img.width + r.left) * 4;
    img.data.copy(data, y * r.width * 4, src, src + r.width * 4);
  }
  return { data, width: r.width, height: r.height };
}

export function cropMask(mask: Uint8Array, width: number, r: Region): Uint8Array {
  const out = new Uint8Array(r.width * r.height);
  for (let y = 0; y < r.height; y++) {
    const src = (r.top + y) * width + r.left;
    out.set(mask.subarray(src, src + r.width), y * r.width);
  }
  return out;
}

/** Copies patch into target at (left, top), in place. */
export function pasteRgba(target: Rgba, patch: Rgba, left: number, top: number): void {
  if (left < 0 || top < 0 || left + patch.width > target.width || top + patch.height > target.height)
    throw new RangeError('Patch does not fit inside the target.');
  for (let y = 0; y < patch.height; y++) {
    const dst = ((top + y) * target.width + left) * 4;
    patch.data.copy(target.data, dst, y * patch.width * 4, (y + 1) * patch.width * 4);
  }
}
