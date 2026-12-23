import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BACKEND_ROOT, type Config } from './config.ts';
import { openDatabase, type Db } from './db/connection.ts';
import { AssetRepository } from './db/repositories/assets.ts';
import { createLogger, type Logger } from './lib/logger.ts';
import { AssetService } from './services/assets.ts';
import { Storage } from './services/storage.ts';

export const VERSION: string = JSON.parse(readFileSync(path.join(BACKEND_ROOT, 'package.json'), 'utf8')).version;

export interface AppContext {
  config: Config;
  logger: Logger;
  db: Db;
  storage: Storage;
  assets: AssetService;
  close(): Promise<void>;
}

export async function createContext(config: Config, logger: Logger = createLogger(config.LOG_LEVEL)): Promise<AppContext> {
  const db = openDatabase(path.join(config.DATA_DIR, 'sketchforge.db'));
  const storage = new Storage(config.STORAGE_DIR);
  await storage.init();
  const assets = new AssetService(new AssetRepository(db), storage);
  return {
    config,
    logger,
    db,
    storage,
    assets,
    async close() {
      db.close();
    },
  };
}
