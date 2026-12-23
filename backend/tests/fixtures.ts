import sharp from 'sharp';
import { CANVAS } from '../src/config.ts';
import type { TestServer } from './helpers.ts';

const { width: W, height: H } = CANVAS;

/** A dark ellipse outline on white paper, like a studio sketch. */
export function sketchRgba(): Buffer {
  const data = Buffer.alloc(W * H * 4, 255);
  const cx = W / 2,
    cy = H / 2,
    rx = 300,
    ry = 200;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const d = Math.abs(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 - 1);
      if (d < 0.02) data.fill(20, (y * W + x) * 4, (y * W + x) * 4 + 3);
    }
  return data;
}

export const rgbaToPng = (data: Buffer, width = W, height = H) =>
  sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();

export const sketchPng = () => rgbaToPng(sketchRgba());

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Black (protected) canvas with a white (editable) rectangle. */
export function maskPng(rect: Rect, opts: { width?: number; height?: number } = {}): Promise<Buffer> {
  const width = opts.width ?? W,
    height = opts.height ?? H;
  const data = Buffer.alloc(width * height * 3, 0);
  for (let y = rect.top; y < rect.top + rect.height; y++)
    for (let x = rect.left; x < rect.left + rect.width; x++) data.fill(255, (y * width + x) * 3, (y * width + x) * 3 + 3);
  return sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

export const solidPng = (width: number, height: number, background = '#ffffff') =>
  sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();

export function postJson(srv: TestServer, pathname: string, body: unknown = {}) {
  return srv.fetch(pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Uploads the ellipse sketch and returns its asset id. */
export async function uploadSketch(srv: TestServer): Promise<string> {
  return ((await (await upload(srv, 'sketch', await sketchPng())).json()) as { id: string }).id;
}

export async function createJob(srv: TestServer, body: Record<string, unknown>): Promise<any> {
  const res = await postJson(srv, '/api/jobs', { type: 'generate', prompt: 'a satin desk lamp', ...body });
  const json = await res.json();
  if (res.status !== 202) throw new Error(`createJob ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

export function upload(srv: TestServer, kind: string, data: Buffer, type = 'image/png', name = 'file.png') {
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', new Blob([new Uint8Array(data)], { type }), name);
  return srv.fetch('/api/assets', { method: 'POST', body: form });
}
