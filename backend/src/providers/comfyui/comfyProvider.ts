import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { isLoopbackHostname } from '../../config.ts';
import {
  ProviderError,
  type EditRequest,
  type GenerateRequest,
  type ImageProvider,
  type ProviderContext,
  type ProviderHealth,
  type ProviderOutput,
} from '../types.ts';
import { ComfyClient, type ComfyHistoryEntry } from './client.ts';
import { bindWorkflow, loadWorkflow, type BindingValue, type Workflow } from './workflow.ts';

export interface ComfyOptions {
  url: string;
  checkpoint: string;
  inpaintCheckpoint: string;
  controlnet: string;
  /** Long side of the render. 768 keeps SD 1.5 within 4 GB of VRAM. */
  maxSide: number;
  cfg: number;
  pollMs: number;
  workflowDir?: string;
}

const DEFAULT_NEGATIVE = 'blurry, low quality, distorted, deformed, watermark, text, signature';

/** Scales so the long side equals maxSide, with both sides multiples of 8 as SD latents require. */
export function renderSize(width: number, height: number, maxSide: number): { width: number; height: number } {
  const s = maxSide / Math.max(width, height);
  const r = (v: number) => Math.max(64, Math.round((v * s) / 8) * 8);
  return { width: r(width), height: r(height) };
}

function describeFailure(entry: ComfyHistoryEntry): string {
  for (const [type, data] of entry.status?.messages ?? []) {
    if (type === 'execution_interrupted') return 'ComfyUI interrupted the job.';
    if (type === 'execution_error') return failureMessage(data.exception_message);
  }
  return 'ComfyUI reported an error.';
}

function failureMessage(exception: unknown): string {
  const text = String(exception ?? 'unknown error').trim().slice(0, 300);
  const hint = /out of memory/i.test(text) ? ' Try fewer steps, or start ComfyUI with --lowvram.' : '';
  return `ComfyUI failed: ${text}.${hint}`;
}

/**
 * Runs the bundled workflows on a local ComfyUI server. Progress arrives over
 * ComfyUI's WebSocket; /history polling is the source of truth for completion,
 * so a dropped socket only costs progress updates.
 */
export class ComfyUIProvider implements ImageProvider {
  readonly name = 'comfyui';
  private readonly opts: ComfyOptions;
  private readonly generateWf: Workflow;
  private readonly inpaintWf: Workflow;

  constructor(opts: ComfyOptions) {
    this.opts = opts;
    this.generateWf = loadWorkflow('sketch-to-image', opts.workflowDir);
    this.inpaintWf = loadWorkflow('inpaint', opts.workflowDir);
  }

  capabilities() {
    return { generate: true, edit: true, maxSide: this.opts.maxSide, local: isLoopbackHostname(new URL(this.opts.url).hostname) };
  }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const client = new ComfyClient(this.opts.url, 'sketchforge-health');
    try {
      const stats = await client.systemStats(signal);
      const [checkpoints, controlnets] = await Promise.all([
        client.optionsFor('CheckpointLoaderSimple', 'ckpt_name', signal),
        client.optionsFor('ControlNetLoader', 'control_net_name', signal),
      ]);
      const missing = [
        ...[this.opts.checkpoint, this.opts.inpaintCheckpoint].filter((m) => !checkpoints.includes(m)),
        ...[this.opts.controlnet].filter((m) => !controlnets.includes(m)),
      ];
      const device = stats.devices?.[0] as { name?: string; vram_total?: number; vram_free?: number } | undefined;
      const mb = (b?: number) => (typeof b === 'number' ? Math.round(b / 1048576) : undefined);
      return {
        ok: missing.length === 0,
        detail: missing.length ? `ComfyUI is running but these models are missing: ${missing.join(', ')}.` : 'ComfyUI is ready.',
        info: {
          version: stats.system?.comfyui_version,
          device: device?.name,
          vramTotalMb: mb(device?.vram_total),
          vramFreeMb: mb(device?.vram_free),
        },
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async generate(req: GenerateRequest, ctx: ProviderContext): Promise<ProviderOutput> {
    const size = renderSize(req.width, req.height, this.opts.maxSide);
    const image = await sharp(req.image).resize(size.width, size.height, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
    return {
      image: await this.execute(
        this.generateWf,
        {
          ...this.common(req),
          checkpoint: this.opts.checkpoint,
          controlnet: this.opts.controlnet,
          width: size.width,
          height: size.height,
        },
        { image },
        ctx,
      ),
    };
  }

  async edit(req: EditRequest, ctx: ProviderContext): Promise<ProviderOutput> {
    const size = renderSize(req.width, req.height, this.opts.maxSide);
    const image = await sharp(req.image).resize(size.width, size.height, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
    const mask = await sharp(req.mask).resize(size.width, size.height, { fit: 'fill', kernel: 'nearest' }).png().toBuffer();
    return {
      image: await this.execute(this.inpaintWf, { ...this.common(req), checkpoint: this.opts.inpaintCheckpoint }, { image, mask }, ctx),
    };
  }

  private common(req: GenerateRequest): Record<string, BindingValue> {
    return {
      prompt: req.prompt,
      negativePrompt: req.negativePrompt ?? DEFAULT_NEGATIVE,
      seed: req.seed,
      steps: req.steps,
      strength: req.strength,
      cfg: this.opts.cfg,
    };
  }

  private async execute(
    wf: Workflow,
    values: Record<string, BindingValue>,
    images: Record<string, Buffer>,
    ctx: ProviderContext,
  ): Promise<Buffer> {
    // One client id per job: every socket message on it belongs to this job.
    const client = new ComfyClient(this.opts.url, randomUUID());
    const state: { error: ProviderError | null; wake: () => void } = { error: null, wake: () => {} };
    const ws = client.connect((m) => {
      if (m.type === 'progress') {
        const step = Number(m.data?.value),
          total = Number(m.data?.max);
        if (Number.isFinite(step) && Number.isFinite(total) && total > 0) ctx.onProgress({ step, total, phase: 'sampling' });
      } else if (m.type === 'execution_error') {
        state.error = new ProviderError('PROVIDER_EXECUTION_FAILED', failureMessage(m.data?.exception_message));
        state.wake();
      } else if (m.type === 'execution_success' || m.type === 'execution_interrupted' || (m.type === 'executing' && m.data?.node === null)) {
        state.wake();
      }
    });

    let promptId: string | null = null;
    try {
      const names: Record<string, string> = {};
      for (const [key, data] of Object.entries(images))
        names[key] = await client.uploadImage(data, `${client.clientId}-${key}.png`, ctx.signal);
      promptId = await client.queuePrompt(bindWorkflow(wf, { ...values, ...names }), ctx.signal);
      ctx.onProgress({ step: 0, total: Number(values.steps) || 1, phase: 'queued' });

      for (;;) {
        if (state.error) throw state.error;
        const entry = await client.history(promptId, ctx.signal);
        if (entry) {
          if (entry.status?.status_str === 'error') throw new ProviderError('PROVIDER_EXECUTION_FAILED', describeFailure(entry));
          const ref = entry.outputs?.[wf.output]?.images?.[0];
          if (ref) return await client.view(ref, ctx.signal);
          if (entry.status?.completed)
            throw new ProviderError('PROVIDER_BAD_OUTPUT', 'ComfyUI finished without producing an image.', { retryable: true });
        }
        await this.waitForNews(state, ctx.signal);
      }
    } catch (err) {
      if (promptId && ctx.signal.aborted) await client.cancel(promptId);
      throw err;
    } finally {
      ws?.close();
    }
  }

  /** Waits for a socket event or the poll interval, whichever comes first. */
  private waitForNews(state: { wake: () => void }, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        state.wake = () => {};
        resolve();
      };
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(done, this.opts.pollMs);
      state.wake = done;
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}
