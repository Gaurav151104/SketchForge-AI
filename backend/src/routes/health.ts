import { Router } from 'express';
import { CANVAS } from '../config.ts';
import { VERSION, type AppContext } from '../context.ts';

export function healthRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, version: VERSION });
  });

  router.get('/status', async (_req, res) => {
    const health = await ctx.provider
      .health(AbortSignal.timeout(3000))
      .catch((err: unknown) => ({ ok: false, detail: String((err as Error)?.message ?? err) }));
    res.json({
      version: VERSION,
      canvas: CANVAS,
      provider: { name: ctx.provider.name, ...health, capabilities: ctx.provider.capabilities() },
      queue: {
        queued: ctx.jobs.queuedIds().length,
        running: ctx.queue.runningJobId,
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
