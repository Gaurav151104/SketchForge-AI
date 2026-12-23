import express, { type Express } from 'express';
import type { AppContext } from './context.ts';
import { errorHandler, notFoundHandler } from './middleware/errors.ts';
import { localOnly, rateLimit, securityHeaders } from './middleware/security.ts';
import { assetRoutes } from './routes/assets.ts';
import { healthRoutes } from './routes/health.ts';
import { jobRoutes } from './routes/jobs.ts';

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('query parser', 'simple');

  app.use((req, res, next) => {
    const start = performance.now();
    res.on('finish', () =>
      ctx.logger.debug('request', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Math.round(performance.now() - start),
      }),
    );
    next();
  });
  app.use(securityHeaders);
  app.use(localOnly(ctx.config.ALLOWED_ORIGINS));
  app.use(rateLimit({ windowMs: 60_000, max: 600 }));
  app.use(express.json({ limit: '32kb' }));

  const api = express.Router();
  api.use(healthRoutes(ctx));
  api.use(assetRoutes(ctx));
  api.use(jobRoutes(ctx));
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler(ctx.logger, ctx.config.MAX_UPLOAD_MB));
  return app;
}
