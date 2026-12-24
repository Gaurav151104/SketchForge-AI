import type { Server } from 'node:http';
import express, { type Express } from 'express';
import type { AppContext } from './context.ts';
import { errorHandler, notFoundHandler } from './middleware/errors.ts';
import { apiToken, handlerTimeout, localOnly, rateLimit, requireJsonBodies, securityHeaders } from './middleware/security.ts';
import { assetRoutes } from './routes/assets.ts';
import { healthRoutes } from './routes/health.ts';
import { jobRoutes } from './routes/jobs.ts';

/** Largest JSON body accepted. A job request is well under 4 KB. */
export const JSON_LIMIT = '32kb';

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('query parser', 'simple');
  app.set('trust proxy', false);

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
  app.use(rateLimit({ windowMs: 60_000, max: ctx.config.RATE_LIMIT_PER_MIN }));
  app.use(apiToken(ctx.config.API_TOKEN));
  app.use(handlerTimeout(ctx.config.REQUEST_TIMEOUT_MS, (req) => req.method === 'GET' && req.path.endsWith('/events')));
  app.use(requireJsonBodies(['/api/assets']));
  app.use(express.json({ limit: JSON_LIMIT, strict: true }));

  const api = express.Router();
  api.use(healthRoutes(ctx));
  api.use(assetRoutes(ctx));
  api.use(jobRoutes(ctx));
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler(ctx.logger, ctx.config.MAX_UPLOAD_MB));
  return app;
}

/**
 * Socket-level limits against slow or abusive clients. Uploads are local and small, so a
 * request must arrive within these times; SSE streams are long-lived responses and unaffected.
 */
export function configureServer(server: Server): Server {
  server.headersTimeout = 20_000;
  server.requestTimeout = 120_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;
  server.maxRequestsPerSocket = 1000;
  return server;
}
