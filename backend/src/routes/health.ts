import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { CANVAS } from '../config.ts';
import { VERSION, type AppContext } from '../context.ts';
import { redactDeep } from '../lib/redact.ts';

const MB = 1048576;
const toMb = (bytes: number | null | undefined) => (typeof bytes === 'number' ? Math.round(bytes / MB) : null);

export function healthRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, version: VERSION });
  });

  router.get('/status', async (_req, res) => {
    const health = await ctx.provider
      .health(AbortSignal.timeout(3000))
      .catch((err: unknown) => ({ ok: false, reachable: false, detail: String((err as Error)?.message ?? err) }));
    res.json({
      version: VERSION,
      canvas: CANVAS,
      provider: { name: ctx.provider.name, ...redactDeep(health), capabilities: ctx.provider.capabilities() },
      queue: {
        queued: ctx.jobs.queuedIds().length,
        running: ctx.queue.runningJobId,
        waitingForProvider: ctx.queue.waitingForProvider,
        max: ctx.config.MAX_QUEUE,
      },
      limits: {
        maxUploadMb: ctx.config.MAX_UPLOAD_MB,
        maxPromptLength: 1000,
        maxSteps: 50,
        jobTimeoutMs: ctx.config.JOB_TIMEOUT_MS,
      },
    });
  });

  /**
   * One place to see why generation is not working: provider connectivity,
   * GPU and models, plus backend memory, disk and queue. No secrets or file paths.
   */
  router.get('/diagnostics', async (_req, res) => {
    const provider = await ctx.provider.diagnostics(AbortSignal.timeout(8000)).catch((err: unknown) => ({
      reachable: false,
      ready: false,
      summary: String((err as Error)?.message ?? err),
      details: {},
      recommendations: [] as string[],
    }));
    const mem = process.memoryUsage();
    const freeDisk = await ctx.disk.freeBytes(0);
    const dbFile = path.join(ctx.config.DATA_DIR, 'sketchforge.db');
    const dbBytes = (await Promise.all(['', '-wal'].map((s) => stat(dbFile + s).then((x) => x.size, () => 0)))).reduce((a, b) => a + b, 0);
    const backendRecommendations: string[] = [];
    const minFree = ctx.config.MIN_FREE_DISK_MB * MB;
    if (freeDisk !== null && freeDisk < minFree * 2)
      backendRecommendations.push(`Storage drive is low on space (${toMb(freeDisk)} MB free). Uploads stop below ${ctx.config.MIN_FREE_DISK_MB} MB.`);
    if (os.freemem() < 1024 * MB) backendRecommendations.push('Less than 1 GB of system RAM is free. Close other programs before generating.');

    res.json({
      version: VERSION,
      uptimeS: Math.round((Date.now() - ctx.startedAt) / 1000),
      runtime: { node: process.version, platform: process.platform, arch: process.arch },
      // Provider output can carry local paths (ComfyUI's argv, error text). Clients see them redacted.
      provider: { name: ctx.provider.name, capabilities: ctx.provider.capabilities(), ...redactDeep(provider) },
      backend: {
        memoryMb: { rss: toMb(mem.rss), heapUsed: toMb(mem.heapUsed), external: toMb(mem.external), arrayBuffers: toMb(mem.arrayBuffers) },
        system: { totalMemMb: toMb(os.totalmem()), freeMemMb: toMb(os.freemem()), cpus: os.cpus().length },
        storage: { storedMb: toMb(ctx.assets.storedBytes()), freeDiskMb: toMb(freeDisk), minFreeDiskMb: ctx.config.MIN_FREE_DISK_MB, databaseMb: toMb(dbBytes) },
        queue: {
          queued: ctx.jobs.queuedIds().length,
          running: ctx.queue.runningJobId,
          waitingForProvider: ctx.queue.waitingForProvider,
          streams: ctx.broker.subscriberCount(),
        },
      },
      recommendations: [...redactDeep(provider.recommendations), ...backendRecommendations],
    });
  });

  router.get('/providers', (_req, res) => {
    res.json({
      active: ctx.provider.name,
      available: [
        { name: 'mock', description: 'Sharp-only stand-in. No GPU, labelled output.' },
        { name: 'comfyui', description: 'Local ComfyUI server through its HTTP and WebSocket API.' },
      ],
      capabilities: ctx.provider.capabilities(),
    });
  });

  return router;
}
