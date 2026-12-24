import { CANVAS } from '../config.ts';
import type { Job } from '../db/repositories/jobs.ts';
import { AppError } from '../lib/errors.ts';
import { ProviderError, type ImageProvider, type ProviderContext } from '../providers/types.ts';
import type { AssetService } from '../services/assets.ts';
import { compositeHard, protectedMismatches } from '../services/compositor.ts';
import { transferDetail } from '../services/detailTransfer.ts';
import { decodeProviderImage, encodeMask, encodeRgba, readMask, readRgba, type Rgba } from '../services/images.ts';
import { cropMask, cropRgba, expandRegion, maskBounds, pasteRgba } from '../services/masks.ts';

/** Context pixels sent around the selection so the model can match the surroundings. */
export const EDIT_CONTEXT_PX = 48;

/** Executes one claimed job against the provider and stores the result. Returns the result asset id. */
export class JobRunner {
  private readonly assets: AssetService;
  private readonly provider: ImageProvider;
  constructor(assets: AssetService, provider: ImageProvider) {
    this.assets = assets;
    this.provider = provider;
  }

  async run(job: Job, ctx: ProviderContext): Promise<string> {
    const png = await this.readAsset(job.inputAssetId);
    const base = await readRgba(png);
    const result = job.type === 'generate' ? await this.generate(job, png, ctx) : await this.edit(job, base, ctx);
    ctx.signal.throwIfAborted();
    if (result.data.equals(base.data))
      throw new ProviderError('RESULT_UNCHANGED', 'The provider returned the input unchanged.');
    const { asset } = await this.assets.store('result', await encodeRgba(result), result.width, result.height);
    return asset.id;
  }

  private async readAsset(id: string): Promise<Buffer> {
    const asset = this.assets.repo.get(id);
    if (!asset) throw new AppError(410, 'INPUT_MISSING', 'An input image is no longer stored. Upload it again.');
    return this.assets.read(asset);
  }

  private async generate(job: Job, png: Buffer, ctx: ProviderContext): Promise<Rgba> {
    const out = await this.provider.generate(
      { ...job.params, prompt: job.prompt, negativePrompt: job.negativePrompt, image: png, ...CANVAS },
      ctx,
    );
    return this.decode(out.image, CANVAS.width, CANVAS.height);
  }

  /**
   * Sends only the selection's bounding box (plus context) to the provider,
   * pastes the answer back and hard-composites it with the full mask, so every
   * protected pixel is byte-identical to the input.
   */
  private async edit(job: Job, base: Rgba, ctx: ProviderContext): Promise<Rgba> {
    const mask = await readMask(await this.readAsset(job.maskAssetId!));
    const bounds = maskBounds(mask, base.width, base.height);
    if (!bounds) throw new AppError(422, 'MASK_EMPTY', 'The mask has no editable pixels.');
    const region = expandRegion(bounds, EDIT_CONTEXT_PX, base.width, base.height);

    const out = await this.provider.edit(
      {
        ...job.params,
        prompt: job.prompt,
        negativePrompt: job.negativePrompt,
        image: await encodeRgba(cropRgba(base, region)),
        mask: await encodeMask(cropMask(mask, base.width, region), region.width, region.height),
        width: region.width,
        height: region.height,
      },
      ctx,
    );
    const patch = await this.decode(out.image, region.width, region.height);
    let candidate: Rgba = { data: Buffer.from(base.data), width: base.width, height: base.height };
    pasteRgba(candidate, patch, region.left, region.top);
    // Restores fine texture the low-resolution render lost. Changes pixels inside the region only;
    // the hard composite below still takes nothing but masked pixels from the candidate.
    candidate = transferDetail(base, candidate, region, job.params.detail ?? 0);

    const { image, changedPixels } = compositeHard(base, candidate, mask);
    if (changedPixels === 0) throw new ProviderError('RESULT_UNCHANGED', 'The selected pixels did not change.');
    if (protectedMismatches(base, image, mask) !== 0) throw new Error('Compositor changed protected pixels.');
    return image;
  }

  private async decode(image: Buffer, width: number, height: number): Promise<Rgba> {
    try {
      return await decodeProviderImage(image, width, height);
    } catch (err) {
      throw new ProviderError('PROVIDER_BAD_OUTPUT', 'The provider returned an unreadable image.', {
        retryable: true,
        cause: err,
      });
    }
  }
}
