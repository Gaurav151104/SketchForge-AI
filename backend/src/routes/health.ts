import { Router } from 'express';
import { CANVAS } from '../config.ts';
import { VERSION, type AppContext } from '../context.ts';

export function healthRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get('/health', (_req, res) => {
    res.json({ ok: true, version: VERSION });
  });
  router.get('/status', (_req, res) => {
    res.json({
      version: VERSION,
      canvas: CANVAS,
      limits: { maxUploadMb: ctx.config.MAX_UPLOAD_MB, maxQueue: ctx.config.MAX_QUEUE },
    });
  });
  return router;
}
