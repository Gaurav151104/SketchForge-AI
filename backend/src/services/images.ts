import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { CANVAS } from '../config.ts';
import { AppError } from '../lib/errors.ts';

// Keep libvips light: ComfyUI needs most of the 12 GB of RAM.
sharp.cache(false);
sharp.concurrency(2);

/** libvips worker threads per image operation (SHARP_CONCURRENCY). */
export function configureSharp(concurrency: number): void {
  sharp.concurrency(concurrency);
}

export const MAX_INPUT_PIXELS = 32_000_000;
const INPUT_FORMATS = new Set(['png', 'jpeg', 'webp']);

/** Raw 8-bit RGBA pixels. */
export interface Rgba {
  data: Buffer;
  width: number;
  height: number;
}

export const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

export type ImageFormat = 'png' | 'jpeg' | 'webp';

/**
 * Identifies PNG, JPEG and WebP from their signatures. Anything else (SVG, TIFF, GIF, HEIF,
 * PDF, HTML, ...) is refused before it reaches a decoder, so libvips only ever parses these three.
 */
export function sniffImage(data: Buffer): ImageFormat | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

const unsupported = () => new AppError(415, 'UNSUPPORTED_IMAGE', 'Upload a PNG, JPEG or WebP image.');

const open = (input: Buffer) => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });

/**
 * Reads the header only and rejects bad uploads before any pixels are decoded,
 * so a wrong-sized 32 MP image never costs 128 MB of RAM.
 */
async function inspect(input: Buffer): Promise<void> {
  const sniffed = sniffImage(input);
  if (!sniffed) throw unsupported();
  const meta = await sharp(input, { limitInputPixels: false })
    .metadata()
    .catch(() => {
      throw unsupported();
    });
  // The decoder must agree with the signature: a file cannot claim one format and be parsed as another.
  if (!meta.format || !INPUT_FORMATS.has(meta.format) || meta.format !== sniffed) throw unsupported();
  if ((meta.pages ?? 1) > 1) throw new AppError(415, 'UNSUPPORTED_IMAGE', 'Animated or multi-page images are not supported.');
  const width = meta.width ?? 0,
    height = meta.height ?? 0;
  if (width * height > MAX_INPUT_PIXELS) throw new AppError(413, 'IMAGE_TOO_LARGE', 'Images must be under 32 megapixels.');
  // EXIF orientations 5–8 rotate by 90°, swapping the displayed dimensions.
  const swap = (meta.orientation ?? 1) >= 5;
  requireCanvasSize({ width: swap ? height : width, height: swap ? width : height });
}

/** Decodes an untrusted upload to opaque RGBA, applying EXIF orientation like browsers do. */
async function decodeUpload(input: Buffer, background: string): Promise<Rgba> {
  await inspect(input);
  try {
    const { data, info } = await open(input)
      .rotate()
      .flatten({ background })
      .toColourspace('srgb')
      .ensureAlpha()
      .raw({ depth: 'uchar' })
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 4) throw new Error('Unexpected channel count');
    return { data, width: info.width, height: info.height };
  } catch {
    throw new AppError(422, 'IMAGE_DECODE_FAILED', 'The image could not be decoded.');
  }
}

function requireCanvasSize(img: { width: number; height: number }): void {
  if (img.width !== CANVAS.width || img.height !== CANVAS.height)
    throw new AppError(
      422,
      'CANVAS_SIZE_MISMATCH',
      `Images must be exactly ${CANVAS.width} × ${CANVAS.height} pixels, matching the studio canvas.`,
      { width: img.width, height: img.height },
    );
}

export function encodeRgba(img: Rgba): Promise<Buffer> {
  return sharp(img.data, { raw: { width: img.width, height: img.height, channels: 4 } })
    .png({ compressionLevel: 6, adaptiveFiltering: false })
    .toBuffer();
}

export function encodeMask(mask: Uint8Array, width: number, height: number): Promise<Buffer> {
  return sharp(Buffer.from(mask.buffer, mask.byteOffset, mask.byteLength), { raw: { width, height, channels: 1 } })
    .toColourspace('b-w')
    .png({ compressionLevel: 6, adaptiveFiltering: false })
    .toBuffer();
}

/**
 * Sketch, design or previous result: opaque RGBA on white. Re-encoding drops all
 * metadata (EXIF, GPS, ICC text chunks).
 */
export async function normalizeSketch(input: Buffer): Promise<{ png: Buffer; width: number; height: number }> {
  const img = await decodeUpload(input, '#ffffff');
  requireCanvasSize(img);
  return { png: await encodeRgba(img), width: img.width, height: img.height };
}

/**
 * Black-and-white selection mask as exported by the studio's Exchange panel:
 * white (red channel >= 128) is editable, black is protected. Transparent pixels
 * count as protected. Stored as a binary single-channel PNG.
 */
export async function normalizeMask(
  input: Buffer,
): Promise<{ png: Buffer; width: number; height: number; coverage: number }> {
  const img = await decodeUpload(input, '#000000');
  requireCanvasSize(img);
  const mask = new Uint8Array(img.width * img.height);
  let editable = 0;
  for (let i = 0; i < mask.length; i++) {
    if (img.data[i * 4]! >= 128) {
      mask[i] = 255;
      editable++;
    }
  }
  if (editable === 0) throw new AppError(422, 'MASK_EMPTY', 'The mask has no editable (white) pixels.');
  return {
    png: await encodeMask(mask, img.width, img.height),
    width: img.width,
    height: img.height,
    coverage: editable / mask.length,
  };
}

/** Reads a stored (already normalized) image. */
export async function readRgba(png: Buffer): Promise<Rgba> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Reads a stored binary mask as one byte per pixel (0 or 255). */
export async function readMask(png: Buffer): Promise<Uint8Array> {
  const { data } = await sharp(png).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** Converts whatever a provider returned into opaque RGBA at the requested size. */
export async function decodeProviderImage(input: Buffer, width: number, height: number): Promise<Rgba> {
  if (!sniffImage(input)) throw new AppError(502, 'PROVIDER_BAD_OUTPUT', 'The provider returned something that is not a PNG, JPEG or WebP image.');
  const { data, info } = await open(input)
    .resize(width, height, { fit: 'fill', kernel: 'lanczos3' })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .ensureAlpha()
    .raw({ depth: 'uchar' })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

export function thumbnail(png: Buffer): Promise<Buffer> {
  return sharp(png).resize(300, 200, { fit: 'inside' }).webp({ quality: 80 }).toBuffer();
}
