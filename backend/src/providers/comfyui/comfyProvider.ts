import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { isLoopbackHostname } from '../../config.ts';
import {
  ProviderError,
  type EditRequest,
  type GenerateRequest,
  type ImageProvider,
  type ProviderContext,
  type ProviderDiagnostics,
  type ProviderHealth,
  type ProviderOutput,
} from '../types.ts';
import { lockChroma, parseColour, productSelection, tintSelection } from '../../services/colorGuide.ts';
import { cleanSketch } from '../../services/sketchCleanup.ts';
import { ComfyClient, ComfyUnavailableError, type ComfyHistoryEntry } from './client.ts';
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
  /** Mid-job outage tolerated before the attempt fails (ms). */
  pollErrorToleranceMs?: number;
  /** A prompt missing from both /queue and /history this long is treated as lost (ms). */
  lostJobGraceMs?: number;
  freeMemoryAfterJob?: boolean;
  /** Denoise for a colour-guided edit at strength 1 (the selection is pre-tinted, so it need not be redrawn from noise). */
  colorGuideDenoise?: number;
  workflowDir?: string;
}

export const DEFAULT_COLOR_GUIDE_DENOISE = 0.55;

const DEFAULT_NEGATIVE = 'blurry, low quality, distorted, deformed, watermark, text, signature';
const LOW_VRAM_MB = 6144;

/**
 * The SD 1.5 inpainting model leans on the pixels around the selection: asked for an orange sole on a
 * white-and-navy shoe, it repaints the sole white again. Weighting the request a little (1.3; 1.5
 * starts to smear) makes it follow the prompt while the context still sets lighting and shape.
 */
export const EDIT_PROMPT_WEIGHT = 1.3;

/** Wraps a prompt in ComfyUI weight syntax. Unbalanced brackets are escaped so they cannot end the group early. */
export function emphasize(prompt: string, weight = EDIT_PROMPT_WEIGHT): string {
  let depth = 0;
  for (const ch of prompt.replace(/\\[()]/g, '')) {
    if (ch === '(') depth++;
    else if (ch === ')' && --depth < 0) break;
  }
  const text = depth === 0 ? prompt : prompt.replace(/(?<!\\)([()])/g, '\\$1');
  return `(${text}:${weight})`;
}

/** Scales so the long side equals maxSide, with both sides multiples of 8 as SD latents require. */
export function renderSize(width: number, height: number, maxSide: number): { width: number; height: number } {
  const s = maxSide / Math.max(width, height);
  const r = (v: number) => Math.max(64, Math.round((v * s) / 8) * 8);
  return { width: r(width), height: r(height) };
}

/**
 * Render size for an edit crop: the same pixel count as a full 3:2 render at maxSide, so a long
 * thin selection (a sole, a car body) gets as many pixels as a generation instead of being squeezed
 * to maxSide on its long side. The long side is capped at 4/3 · maxSide, which SD 1.5 still
 * composes well and which costs the same VRAM as a generation.
 */
export function editRenderSize(width: number, height: number, maxSide: number): { width: number; height: number } {
  const budget = (maxSide * maxSide * 2) / 3;
  const s = Math.min(Math.sqrt(budget / (width * height)), ((maxSide * 4) / 3) / Math.max(width, height));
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
  const hint = /out of memory/i.test(text)
    ? ' Try fewer steps, a smaller COMFYUI_MAX_SIDE, or start ComfyUI with --lowvram.'
    : '';
  return `ComfyUI failed: ${text}.${hint}`;
}

/** Grey for the drawing's region on the studio page: neutral, so it biases neither light nor dark products. */
export const STUDIO_OBJECT_GREY = 128;

/**
 * The cleaned sketch (faint construction lines removed) and the studio start page at render size:
 * white where the page is, neutral grey where the drawing is, softened at the edge. Both are null
 * when the input does not look like a line drawing.
 */
export async function prepareSketch(
  png: Buffer,
  size: { width: number; height: number },
): Promise<{ cleaned: Buffer | null; page: Buffer | null }> {
  const { data, info } = await sharp(png).flatten({ background: '#ffffff' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { image, applied, object } = cleanSketch(data, info.width, info.height);
  if (!applied || !object) return { cleaned: null, page: null };
  const raw = { raw: { width: info.width, height: info.height, channels: 1 as const } };
  const page = Buffer.alloc(info.width * info.height, 255);
  for (let i = 0; i < page.length; i++) if (object[i]) page[i] = STUDIO_OBJECT_GREY;
  return {
    cleaned: await sharp(Buffer.from(image.buffer, image.byteOffset, image.byteLength), raw).png().toBuffer(),
    page: await sharp(page, raw)
      .blur(Math.max(1, Math.round(Math.max(info.width, info.height) / 150)))
      .resize(size.width, size.height, { fit: 'fill' })
      .toColourspace('srgb')
      .png()
      .toBuffer(),
  };
}

/** Errors worth riding out while ComfyUI restarts or is briefly busy. */
const transient = (err: unknown) =>
  err instanceof ComfyUnavailableError || (err instanceof ProviderError && err.code === 'PROVIDER_HTTP_ERROR' && err.retryable);

const mb = (b: unknown) => (typeof b === 'number' ? Math.round(b / 1048576) : undefined);

/**
 * Runs the bundled workflows on a local ComfyUI server. Progress arrives over
 * ComfyUI's WebSocket; /history polling is the source of truth for completion,
 * so a dropped socket only costs progress updates. Short outages mid-job are
 * tolerated, and a prompt ComfyUI forgot (e.g. after a restart) is detected
 * instead of waiting for the job timeout.
 */
export class ComfyUIProvider implements ImageProvider {
  readonly name = 'comfyui';
  private readonly opts: Required<Omit<ComfyOptions, 'workflowDir'>>;
  private readonly workflows: Workflow[];
  private readonly generateWf: Workflow;
  private readonly studioWf: Workflow;
  private readonly inpaintWf: Workflow;
  private readonly restyleWf: Workflow;
  private last: { at: string; ok: boolean; code?: string; message?: string; durationMs: number } | null = null;

  constructor(opts: ComfyOptions) {
    this.opts = { pollErrorToleranceMs: 15_000, lostJobGraceMs: 10_000, freeMemoryAfterJob: false, colorGuideDenoise: DEFAULT_COLOR_GUIDE_DENOISE, ...opts };
    this.generateWf = loadWorkflow('sketch-to-image', opts.workflowDir);
    this.studioWf = loadWorkflow('sketch-to-image-studio', opts.workflowDir);
    this.inpaintWf = loadWorkflow('inpaint', opts.workflowDir);
    this.restyleWf = loadWorkflow('restyle', opts.workflowDir);
    this.workflows = [this.generateWf, this.studioWf, this.inpaintWf, this.restyleWf];
  }

  capabilities() {
    return { generate: true, edit: true, maxSide: this.opts.maxSide, local: isLoopbackHostname(new URL(this.opts.url).hostname) };
  }

  private async missingModels(client: ComfyClient, signal?: AbortSignal): Promise<string[]> {
    const [checkpoints, controlnets] = await Promise.all([
      client.optionsFor('CheckpointLoaderSimple', 'ckpt_name', signal),
      client.optionsFor('ControlNetLoader', 'control_net_name', signal),
    ]);
    return [
      ...[this.opts.checkpoint, this.opts.inpaintCheckpoint].filter((m) => !checkpoints.includes(m)),
      ...[this.opts.controlnet].filter((m) => !controlnets.includes(m)),
    ];
  }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const client = new ComfyClient(this.opts.url, 'sketchforge-health', 5000);
    try {
      const stats = await client.systemStats(signal);
      const missing = await this.missingModels(client, signal);
      const device = stats.devices?.[0] as { name?: string; vram_total?: number; vram_free?: number } | undefined;
      return {
        ok: missing.length === 0,
        reachable: true,
        detail: missing.length ? `ComfyUI is running but these models are missing: ${missing.join(', ')}.` : 'ComfyUI is ready.',
        info: {
          version: stats.system?.comfyui_version,
          device: device?.name,
          vramTotalMb: mb(device?.vram_total),
          vramFreeMb: mb(device?.vram_free),
        },
      };
    } catch (err) {
      return { ok: false, reachable: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Everything needed to tell why ComfyUI is not producing images, with concrete fixes. */
  async diagnostics(signal?: AbortSignal): Promise<ProviderDiagnostics> {
    const client = new ComfyClient(this.opts.url, 'sketchforge-diagnostics', 5000);
    const recommendations: string[] = [];
    const details: Record<string, unknown> = {
      url: this.opts.url,
      models: { checkpoint: this.opts.checkpoint, inpaintCheckpoint: this.opts.inpaintCheckpoint, controlnet: this.opts.controlnet },
      renderMaxSide: this.opts.maxSide,
      freeMemoryAfterJob: this.opts.freeMemoryAfterJob,
      lastJob: this.last,
    };
    let latencyMs: number;
    let stats: Awaited<ReturnType<ComfyClient['systemStats']>>;
    try {
      const start = performance.now();
      stats = await client.systemStats(signal);
      latencyMs = Math.round(performance.now() - start);
    } catch (err) {
      const problem = err instanceof ComfyUnavailableError ? err.problem : 'network';
      details.problem = problem;
      if (problem === 'refused')
        recommendations.push('Start ComfyUI: python main.py --listen 127.0.0.1 --port 8188 --lowvram --preview-method none');
      else if (problem === 'timeout')
        recommendations.push('ComfyUI is slow to answer. Wait for model loading to finish, or restart it if it ran out of memory.');
      else recommendations.push('Check COMFYUI_URL and that ComfyUI is running on this machine.');
      return {
        reachable: false,
        ready: false,
        summary: err instanceof Error ? err.message : String(err),
        details,
        recommendations,
      };
    }

    const system = (stats.system ?? {}) as Record<string, unknown>;
    const device = (stats.devices?.[0] ?? {}) as Record<string, unknown>;
    const argv = Array.isArray(system.argv) ? system.argv.map(String) : [];
    const vramTotalMb = mb(device.vram_total);
    details.comfyui = { version: system.comfyui_version, python: system.python_version, os: system.os, argv };
    details.device = { name: device.name, type: device.type, vramTotalMb, vramFreeMb: mb(device.vram_free) };
    details.ram = { totalMb: mb(system.ram_total), freeMb: mb(system.ram_free) };

    const [missingModels, missingNodes, queue] = await Promise.all([
      this.missingModels(client, signal).catch(() => null),
      this.missingNodes(client, signal).catch(() => null),
      client.queueState(signal).catch(() => null),
    ]);
    details.missingModels = missingModels;
    details.missingNodes = missingNodes;
    details.queue = queue && { running: queue.running.length, pending: queue.pending.length };

    if (missingModels?.length)
      recommendations.push(`Add the missing models to ComfyUI or change the COMFYUI_* names: ${missingModels.join(', ')}.`);
    if (missingNodes?.length)
      recommendations.push(`Update ComfyUI. These node types are unavailable: ${missingNodes.join(', ')}.`);
    if (device.type === 'cpu') recommendations.push('ComfyUI is running on the CPU. Generation will take many minutes per image.');
    if (vramTotalMb !== undefined && vramTotalMb < LOW_VRAM_MB) {
      if (!argv.some((a) => a === '--lowvram' || a === '--novram'))
        recommendations.push(`Only ${vramTotalMb} MB of VRAM: restart ComfyUI with --lowvram.`);
      if (this.opts.maxSide > 768) recommendations.push('Set COMFYUI_MAX_SIDE=768 or lower for GPUs with less than 6 GB.');
    }
    const ramFreeMb = mb(system.ram_free);
    if (ramFreeMb !== undefined && ramFreeMb < 2048 && !this.opts.freeMemoryAfterJob)
      recommendations.push('Less than 2 GB of RAM free: set COMFYUI_FREE_MEMORY_AFTER_JOB=true or close other programs.');

    const ready = missingModels?.length === 0 && missingNodes?.length === 0;
    return {
      reachable: true,
      ready,
      latencyMs,
      summary: ready ? 'ComfyUI is ready.' : 'ComfyUI is running but not ready for SketchForge workflows.',
      details,
      recommendations,
    };
  }

  /** Node types the bundled workflows use that this ComfyUI does not provide. */
  private async missingNodes(client: ComfyClient, signal?: AbortSignal): Promise<string[]> {
    const classes = [...new Set(this.workflows.flatMap((wf) => Object.values(wf.graph).map((n) => n.class_type)))];
    const present = await Promise.all(classes.map((c) => client.hasNode(c, signal)));
    return classes.filter((_, i) => !present[i]);
  }

  async generate(req: GenerateRequest, ctx: ProviderContext): Promise<ProviderOutput> {
    const size = renderSize(req.width, req.height, this.opts.maxSide);
    const prepared = await prepareSketch(req.image, size);
    const sketch = req.cleanup === false || !prepared.cleaned ? req.image : prepared.cleaned;
    const image = await sharp(sketch).resize(size.width, size.height, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
    const common = { ...this.common(req), checkpoint: this.opts.checkpoint, controlnet: this.opts.controlnet };
    // Studio needs to know where the drawing is. Without a recognisable drawing (a photo, say) it would
    // only wash out the colours, so such inputs render as a scene.
    const studio = req.background !== 'scene' && prepared.page !== null;
    return {
      image: studio
        ? await this.execute(this.studioWf, common, { image, page: prepared.page! }, ctx)
        : await this.execute(this.generateWf, { ...common, width: size.width, height: size.height }, { image }, ctx),
    };
  }

  async edit(req: EditRequest, ctx: ProviderContext): Promise<ProviderOutput> {
    const size = editRenderSize(req.width, req.height, this.opts.maxSide);
    const mask = await sharp(req.mask).resize(size.width, size.height, { fit: 'fill', kernel: 'nearest' }).png().toBuffer();
    const maskBytes = await sharp(mask).extractChannel(0).raw().toBuffer();
    // A colour named in the prompt is painted into the selection first (brightness detail kept), so the
    // model refines the right colour instead of guessing it from noise and the surrounding context.
    const target = req.colorGuide === false ? null : parseColour(req.prompt);
    const crop = await sharp(req.image).resize(size.width, size.height, { fit: 'fill', kernel: 'lanczos3' }).ensureAlpha().raw().toBuffer();
    // Only the product is tinted and corrected: backdrop the mask happens to cover stays as it is.
    const guided = target ? productSelection(crop, maskBytes, size.width, size.height) : maskBytes;
    if (target) tintSelection(crop, guided, target.rgb, size.width, size.height);
    const image = await sharp(crop, { raw: { ...size, channels: 4 } }).png().toBuffer();
    const strength = target ? req.strength * this.opts.colorGuideDenoise : req.strength;
    const values = { ...this.common(req), strength, prompt: emphasize(req.prompt) };
    const out =
      req.editMode === 'inpaint'
        ? await this.execute(this.inpaintWf, { ...values, checkpoint: this.opts.inpaintCheckpoint }, { image, mask }, ctx)
        : await this.execute(
            this.restyleWf,
            { ...values, checkpoint: this.opts.checkpoint, controlnet: this.opts.controlnet },
            { image, mask },
            ctx,
          );
    if (!target) return { image: out };
    // If the render still drifted from the requested colour, pull its average chroma back. Luma is kept.
    const rendered = await sharp(out).resize(size.width, size.height, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
    lockChroma(rendered, guided, target.rgb);
    return { image: await sharp(rendered, { raw: { ...size, channels: 4 } }).png().toBuffer() };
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
    const started = performance.now();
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
      const image = await this.awaitResult(client, wf, promptId, state, ctx.signal);
      this.last = { at: new Date().toISOString(), ok: true, durationMs: Math.round(performance.now() - started) };
      return image;
    } catch (err) {
      if (promptId && ctx.signal.aborted) await client.cancel(promptId);
      if (!ctx.signal.aborted)
        this.last = {
          at: new Date().toISOString(),
          ok: false,
          code: err instanceof ProviderError ? err.code : 'INTERNAL',
          message: err instanceof Error ? err.message : String(err),
          durationMs: Math.round(performance.now() - started),
        };
      throw err;
    } finally {
      ws?.close();
      if (this.opts.freeMemoryAfterJob) await client.free();
    }
  }

  private async awaitResult(
    client: ComfyClient,
    wf: Workflow,
    promptId: string,
    state: { error: ProviderError | null; wake: () => void },
    signal: AbortSignal,
  ): Promise<Buffer> {
    let failingSince: number | null = null;
    let missingSince: number | null = null;
    for (;;) {
      if (state.error) throw state.error;
      try {
        const entry = await client.history(promptId, signal);
        if (entry) {
          if (entry.status?.status_str === 'error') throw new ProviderError('PROVIDER_EXECUTION_FAILED', describeFailure(entry));
          const ref = entry.outputs?.[wf.output]?.images?.[0];
          if (ref) return await client.view(ref, signal);
          if (entry.status?.completed)
            throw new ProviderError('PROVIDER_BAD_OUTPUT', 'ComfyUI finished without producing an image.', { retryable: true });
          missingSince = null;
        } else {
          // An older or customised ComfyUI without a usable /queue simply skips lost-job detection.
          const queue = await client.queueState(signal).catch((err: unknown) => {
            if (transient(err) || signal.aborted) throw err;
            return null;
          });
          if (!queue || queue.running.includes(promptId) || queue.pending.includes(promptId)) {
            missingSince = null;
          } else {
            // A prompt that just finished can be missing from both for one poll; allow a grace period.
            missingSince ??= Date.now();
            if (Date.now() - missingSince >= this.opts.lostJobGraceMs)
              throw new ProviderError(
              'PROVIDER_LOST_JOB',
              'ComfyUI no longer knows about this job. It probably restarted. The job will be retried.',
                { retryable: true },
              );
          }
        }
        failingSince = null;
      } catch (err) {
        if (signal.aborted || !transient(err)) throw err;
        failingSince ??= Date.now();
        if (Date.now() - failingSince >= this.opts.pollErrorToleranceMs) throw err;
      }
      await this.waitForNews(state, signal);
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
