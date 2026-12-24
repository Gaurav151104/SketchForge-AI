export interface ProgressUpdate {
  step: number;
  total: number;
  phase: string;
}

export interface ProviderContext {
  /** Aborted on cancel, timeout or shutdown. Providers must stop work and reject promptly. */
  signal: AbortSignal;
  onProgress(update: ProgressUpdate): void;
}

export interface GenerationParams {
  prompt: string;
  negativePrompt: string | null;
  seed: number;
  steps: number;
  /** generate: ControlNet weight (silhouette adherence). edit: denoise strength. 0–1. */
  strength: number;
  /** generate: clean the sketch before ControlNet (providers that do not use the sketch as lines may ignore it). */
  cleanup?: boolean | undefined;
  /** generate: 'studio' for a plain light background, 'scene' to let the model choose. */
  background?: 'studio' | 'scene' | undefined;
}

export interface GenerateRequest extends GenerationParams {
  /** Opaque RGBA PNG of the sketch at width × height. */
  image: Buffer;
  width: number;
  height: number;
}

export interface EditRequest extends GenerateRequest {
  /** Single-channel PNG, same size as image: 255 editable, 0 protected. */
  mask: Buffer;
  /** 'restyle' keeps the selection's structure and changes colour or material; 'inpaint' repaints it freely. */
  editMode?: 'restyle' | 'inpaint' | undefined;
  /** Pre-tint the selection to a colour named in the prompt and refine it at reduced denoise (default true). */
  colorGuide?: boolean | undefined;
}

export interface ProviderOutput {
  /** Any image format Sharp can read. It is resized to the request size and composited by the caller. */
  image: Buffer;
}

export interface ProviderHealth {
  /** Ready to run jobs. */
  ok: boolean;
  /** The provider answered, even if not ready (e.g. models missing). Used to resume after outages. */
  reachable?: boolean;
  detail?: string;
  info?: Record<string, unknown>;
}

export interface ProviderDiagnostics {
  reachable: boolean;
  ready: boolean;
  summary: string;
  latencyMs?: number;
  details: Record<string, unknown>;
  recommendations: string[];
}

export interface ProviderCapabilities {
  generate: boolean;
  edit: boolean;
  /** Longest side the provider renders natively before the backend rescales. */
  maxSide: number;
  /** True when no image leaves this machine. */
  local: boolean;
}

export interface ImageProvider {
  readonly name: string;
  capabilities(): ProviderCapabilities;
  health(signal?: AbortSignal): Promise<ProviderHealth>;
  diagnostics(signal?: AbortSignal): Promise<ProviderDiagnostics>;
  generate(req: GenerateRequest, ctx: ProviderContext): Promise<ProviderOutput>;
  edit(req: EditRequest, ctx: ProviderContext): Promise<ProviderOutput>;
}

export class ProviderError extends Error {
  readonly code: string;
  /** Whether the queue may retry automatically (transient failures only). */
  readonly retryable: boolean;
  constructor(code: string, message: string, opts: { retryable?: boolean; cause?: unknown } = {}) {
    super(message, { cause: opts.cause });
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = opts.retryable ?? false;
  }
}

/** Resolves after ms, or rejects with the signal's reason when aborted. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
