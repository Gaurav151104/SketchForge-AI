import sharp from 'sharp';
import { encodeRgba, readMask, readRgba, type Rgba } from '../../services/images.ts';
import {
  ProviderError,
  sleep,
  type EditRequest,
  type GenerateRequest,
  type ImageProvider,
  type ProviderContext,
  type ProviderOutput,
} from '../types.ts';

const STEPS = 8;

/** Seed → a saturated RGB colour, so different seeds give visibly different mocks. */
export function seedColor(seed: number): [number, number, number] {
  const h = ((seed * 137.508) % 360) / 60;
  const s = 0.55,
    l = 0.52;
  const c = (1 - Math.abs(2 * l - 1)) * s,
    x = c * (1 - Math.abs((h % 2) - 1)),
    m = l - c / 2;
  const [r, g, b] =
    h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((v) => Math.round((v + m) * 255)) as [number, number, number];
}

const badge = (width: number) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="44">` +
      `<rect x="12" y="12" width="168" height="26" rx="5" fill="#111" fill-opacity="0.78"/>` +
      `<text x="96" y="30" font-family="sans-serif" font-size="13" font-weight="700" fill="#fff" text-anchor="middle">MOCK PREVIEW</text>` +
      `</svg>`,
  );

/**
 * Stand-in for a diffusion model. Uses Sharp only, needs no GPU, and is
 * deterministic for a given seed. Generated images carry a visible MOCK badge;
 * edited regions carry a diagonal hatch, so mock output is never mistaken for AI output.
 */
export class MockProvider implements ImageProvider {
  readonly name = 'mock';
  private readonly stepMs: number;
  private readonly failRate: number;
  constructor(opts: { stepMs: number; failRate: number }) {
    this.stepMs = opts.stepMs;
    this.failRate = opts.failRate;
  }

  capabilities() {
    return { generate: true, edit: true, maxSide: 1200, local: true };
  }

  async health() {
    return { ok: true, reachable: true, detail: 'Mock provider (no GPU). Results are labelled MOCK.' };
  }

  async diagnostics() {
    return {
      reachable: true,
      ready: true,
      summary: 'Mock provider: no GPU or model is used and results are labelled MOCK.',
      details: { stepMs: this.stepMs, failRate: this.failRate },
      recommendations: this.failRate > 0 ? ['MOCK_FAIL_RATE is above 0, so some jobs fail on purpose.'] : [],
    };
  }

  private async simulate(ctx: ProviderContext): Promise<void> {
    for (let step = 1; step <= STEPS; step++) {
      await sleep(this.stepMs, ctx.signal);
      ctx.onProgress({ step, total: STEPS, phase: 'sampling' });
    }
    if (this.failRate > 0 && Math.random() < this.failRate)
      throw new ProviderError('MOCK_FAILURE', 'Simulated provider failure (MOCK_FAIL_RATE).', { retryable: true });
  }

  async generate(req: GenerateRequest, ctx: ProviderContext): Promise<ProviderOutput> {
    await this.simulate(ctx);
    const src = await readRgba(req.image);
    const [cr, cg, cb] = seedColor(req.seed);
    const out: Rgba = { data: Buffer.alloc(src.data.length), width: src.width, height: src.height };
    const mix = 0.25 + 0.5 * req.strength;
    for (let y = 0; y < src.height; y++) {
      const shade = 1 - 0.18 * (y / src.height);
      for (let x = 0; x < src.width; x++) {
        const i = (y * src.width + x) * 4;
        const lum = (0.3 * src.data[i]! + 0.59 * src.data[i + 1]! + 0.11 * src.data[i + 2]!) / 255;
        out.data[i] = Math.round((255 + (cr - 255) * mix) * shade * lum);
        out.data[i + 1] = Math.round((255 + (cg - 255) * mix) * shade * lum);
        out.data[i + 2] = Math.round((255 + (cb - 255) * mix) * shade * lum);
        out.data[i + 3] = 255;
      }
    }
    const png = await encodeRgba(out);
    try {
      return { image: await sharp(png).composite([{ input: badge(src.width), top: 0, left: 0 }]).png().toBuffer() };
    } catch {
      return { image: png }; // No usable font renderer: the result is still a valid mock.
    }
  }

  async edit(req: EditRequest, ctx: ProviderContext): Promise<ProviderOutput> {
    await this.simulate(ctx);
    const src = await readRgba(req.image);
    const mask = await readMask(req.mask);
    const color = seedColor(req.seed);
    const out = Buffer.from(src.data);
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) continue;
      const i = p * 4;
      // Same idea as the studio's Tint: keep the source's tonal detail, swap the hue.
      const hi = Math.max(src.data[i]!, src.data[i + 1]!, src.data[i + 2]!) / 255;
      const lo = Math.min(src.data[i]!, src.data[i + 1]!, src.data[i + 2]!) / 255;
      const value = (hi + lo) / 2;
      let brightness = Math.min(1, 0.08 + value * 1.65);
      const shine = Math.max(0, (value - 0.55) * 335);
      const x = p % src.width,
        y = Math.floor(p / src.width);
      if ((x + y) % 18 < 2) brightness *= 0.8;
      for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.max(0, Math.round(color[c]! * brightness + shine)));
    }
    return { image: await encodeRgba({ data: out, width: src.width, height: src.height }) };
  }
}
