import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';
import { loadConfig, type Config } from './config.ts';
import { createContext, VERSION } from './context.ts';
import { createLogger } from './lib/logger.ts';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const logger = createLogger(config.LOG_LEVEL);
process.on('unhandledRejection', (reason) => logger.error('Unhandled rejection', { err: String((reason as Error)?.stack ?? reason) }));

const ctx = await createContext(config, { logger });
const server = createApp(ctx).listen(config.PORT, config.HOST, async () => {
  const { port } = server.address() as AddressInfo;
  const health = await ctx.provider.health(AbortSignal.timeout(3000)).catch(() => ({ ok: false, detail: 'unknown' }));
  logger.info('SketchForge backend listening', {
    url: `http://${config.HOST}:${port}/api`,
    version: VERSION,
    provider: ctx.provider.name,
    providerOk: health.ok,
    providerDetail: health.detail,
  });
});
// Uploads are local and small; SSE streams are long-lived responses, which these limits do not affect.
server.headersTimeout = 20_000;
server.requestTimeout = 120_000;
server.keepAliveTimeout = 5_000;
server.on('error', (err) => {
  logger.error('Server failed to start', { err: String(err) });
  process.exit(1);
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info('Shutting down', { signal });
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close();
  server.closeIdleConnections();
  await ctx.close(); // requeues a running job and ends SSE streams
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
