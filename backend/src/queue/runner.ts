import { CANVAS } from '../config.ts';
import type { Job } from '../db/repositories/jobs.ts';
import { AppError } from '../lib/errors.ts';
import { ProviderError, type ImageProvider, type ProviderContext } from '../providers/types.ts';
import type { AssetService } from '../services/assets.ts';
import { decodeProviderImage, encodeRgba, readRgba, type Rgba } from '../services/images.ts';

/** Executes one claimed job against the provider and stores the result. Returns the result asset id. */
export class JobRunner {
  protected readonly assets: AssetService;
  protected readonly provider: ImageProvider;
  constructor(assets: AssetService, provider: ImageProvider) {
    this.assets = assets;
    this.provider = provider;
  }

  async run(job: Job, ctx: ProviderContext): Promise<string> {
    const input = this.assets.repo.get(job.inputAssetId);
    if (!input) throw new AppError(410, 'INPUT_MISSING', 'The input image is no longer stored. Upload it again.');
    const png = await this.assets.read(input);
    const base = await readRgba(png);
    const result = job.type === 'generate' ? await this.generate(job, png, ctx) : await this.edit(job, base, ctx);
    ctx.signal.throwIfAborted();
    if (result.data.equals(base.data))
      throw new ProviderError('RESULT_UNCHANGED', 'The provider returned the input unchanged.');
    const { asset } = await this.assets.store('result', await encodeRgba(result), result.width, result.height);
    return asset.id;
  }

  private async generate(job: Job, png: Buffer, ctx: ProviderContext): Promise<Rgba> {
    const out = await this.provider.generate(
      { ...job.params, prompt: job.prompt, negativePrompt: job.negativePrompt, image: png, ...CANVAS },
      ctx,
    );
    return this.decode(out.image, CANVAS.width, CANVAS.height);
  }

  protected async edit(_job: Job, _base: Rgba, _ctx: ProviderContext): Promise<Rgba> {
    throw new AppError(501, 'NOT_IMPLEMENTED', 'Edit jobs are not available yet.');
  }

  protected async decode(image: Buffer, width: number, height: number): Promise<Rgba> {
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
