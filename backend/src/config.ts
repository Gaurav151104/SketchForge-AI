import path from 'node:path';
import { z } from 'zod';

export const BACKEND_ROOT = path.resolve(import.meta.dirname, '..');

/** The studio works on a fixed canvas. Every asset is registered in these coordinates. */
export const CANVAS = { width: 1200, height: 800 } as const;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase()) || /^127(\.\d{1,3}){3}$/.test(hostname);
}

const bool = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');
const csv = z.string().transform((v) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);
const dir = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((v) => path.resolve(BACKEND_ROOT, v));

const schema = z
  .object({
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(0).max(65535).default(8787),
    ALLOWED_ORIGINS: csv.default(['http://127.0.0.1:4173', 'http://localhost:4173']),
    PROVIDER: z.enum(['mock', 'comfyui']).default('mock'),
    DATA_DIR: dir('./data'),
    STORAGE_DIR: dir('./storage'),
    MAX_UPLOAD_MB: z.coerce.number().positive().max(64).default(15),
    MAX_QUEUE: z.coerce.number().int().min(1).max(500).default(20),
    JOB_TIMEOUT_MS: z.coerce.number().int().min(1000).default(600_000),
    JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(2),
    RETRY_DELAY_MS: z.coerce.number().int().min(0).max(300_000).default(3000),
    /** After an outage-type failure, wait up to this long for the provider to answer before retrying. */
    PROVIDER_RECOVERY_WAIT_MS: z.coerce.number().int().min(0).max(3_600_000).default(60_000),
    JOB_RETENTION_DAYS: z.coerce.number().positive().default(7),
    UNUSED_ASSET_GRACE_HOURS: z.coerce.number().positive().default(24),
    MOCK_STEP_MS: z.coerce.number().int().min(0).max(60_000).default(200),
    MOCK_FAIL_RATE: z.coerce.number().min(0).max(1).default(0),
    COMFYUI_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8188'),
    ALLOW_REMOTE_COMFYUI: bool,
    COMFYUI_CHECKPOINT: z.string().min(1).default('v1-5-pruned-emaonly-fp16.safetensors'),
    COMFYUI_INPAINT_CHECKPOINT: z.string().min(1).default('sd-v1-5-inpainting.ckpt'),
    COMFYUI_CONTROLNET: z.string().min(1).default('control_v11p_sd15_lineart_fp16.safetensors'),
    COMFYUI_MAX_SIDE: z.coerce.number().int().min(256).max(2048).default(768),
    COMFYUI_CFG: z.coerce.number().min(1).max(30).default(7),
    COMFYUI_POLL_MS: z.coerce.number().int().min(50).default(1000),
    /** How long ComfyUI may be unreachable mid-job (e.g. a restart) before the attempt fails. */
    COMFYUI_POLL_ERROR_TOLERANCE_MS: z.coerce.number().int().min(0).default(15_000),
    /** How long a queued prompt may be missing from both /queue and /history before it counts as lost. */
    COMFYUI_LOST_JOB_GRACE_MS: z.coerce.number().int().min(0).default(10_000),
    /** Ask ComfyUI to unload models after each job. Saves RAM/VRAM between jobs, costs a reload. */
    COMFYUI_FREE_MEMORY_AFTER_JOB: bool,
    /** Uploads and new jobs are refused when the storage drive has less free space than this. */
    MIN_FREE_DISK_MB: z.coerce.number().int().min(0).default(1024),
    SHARP_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  })
  .superRefine((c, ctx) => {
    if (!isLoopbackHostname(c.HOST))
      ctx.addIssue({ code: 'custom', path: ['HOST'], message: 'HOST must be a loopback address.' });
    if (!c.ALLOW_REMOTE_COMFYUI && !isLoopbackHostname(new URL(c.COMFYUI_URL).hostname))
      ctx.addIssue({
        code: 'custom',
        path: ['COMFYUI_URL'],
        message: 'COMFYUI_URL must be loopback unless ALLOW_REMOTE_COMFYUI=true.',
      });
    for (const origin of c.ALLOWED_ORIGINS)
      if (!URL.canParse(origin) || new URL(origin).origin !== origin)
        ctx.addIssue({ code: 'custom', path: ['ALLOWED_ORIGINS'], message: `Invalid origin: ${origin}` });
  });

export type Config = z.output<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error('Invalid configuration:\n  ' + lines.join('\n  '));
  }
  return result.data;
}
