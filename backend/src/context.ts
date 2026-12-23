import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BACKEND_ROOT, type Config } from './config.ts';
import { createLogger, type Logger } from './lib/logger.ts';

export const VERSION: string = JSON.parse(readFileSync(path.join(BACKEND_ROOT, 'package.json'), 'utf8')).version;

export interface AppContext {
  config: Config;
  logger: Logger;
  close(): Promise<void>;
}

export async function createContext(config: Config, logger: Logger = createLogger(config.LOG_LEVEL)): Promise<AppContext> {
  return {
    config,
    logger,
    async close() {},
  };
}
