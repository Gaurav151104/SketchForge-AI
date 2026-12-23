import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createContext, VERSION } from './context.ts';
import { createLogger } from './lib/logger.ts';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const logger = createLogger(config.LOG_LEVEL);
const ctx = await createContext(config, { logger });
const server = createApp(ctx).listen(config.PORT, config.HOST, () => {
  const { port } = server.address() as AddressInfo;
  logger.info('SketchForge backend listening', { url: `http://${config.HOST}:${port}/api`, version: VERSION });
});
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
  await ctx.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
