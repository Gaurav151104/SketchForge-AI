import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BACKEND_ROOT, type Config } from './config.ts';
import { openDatabase, type Db } from './db/connection.ts';
import { AssetRepository } from './db/repositories/assets.ts';
import { JobEventRepository } from './db/repositories/jobEvents.ts';
import { JobRepository } from './db/repositories/jobs.ts';
import { createLogger, type Logger } from './lib/logger.ts';
import { createProvider } from './providers/registry.ts';
import type { ImageProvider } from './providers/types.ts';
import { EventBroker } from './queue/eventBroker.ts';
import { JobQueue } from './queue/jobQueue.ts';
import { JobRunner } from './queue/runner.ts';
import { AssetService } from './services/assets.ts';
import { Cleanup } from './services/cleanup.ts';
import { DiskGuard } from './services/diskGuard.ts';
import { configureSharp } from './services/images.ts';
import { Storage } from './services/storage.ts';

export const VERSION: string = JSON.parse(readFileSync(path.join(BACKEND_ROOT, 'package.json'), 'utf8')).version;

export interface AppContext {
  config: Config;
  logger: Logger;
  db: Db;
  storage: Storage;
  assets: AssetService;
  jobs: JobRepository;
  broker: EventBroker;
  provider: ImageProvider;
  queue: JobQueue;
  cleanup: Cleanup;
  disk: DiskGuard;
  startedAt: number;
  close(): Promise<void>;
}

export interface ContextOptions {
  logger?: Logger;
  provider?: ImageProvider;
  /** Start the worker immediately (default true). */
  autoStart?: boolean;
}

export async function createContext(config: Config, opts: ContextOptions = {}): Promise<AppContext> {
  const logger = opts.logger ?? createLogger(config.LOG_LEVEL);
  configureSharp(config.SHARP_CONCURRENCY);
  const db = openDatabase(path.join(config.DATA_DIR, 'sketchforge.db'));
  const storage = new Storage(config.STORAGE_DIR);
  await storage.init();
  const assetRepo = new AssetRepository(db);
  const assets = new AssetService(assetRepo, storage);
  const jobs = new JobRepository(db);
  const broker = new EventBroker(new JobEventRepository(db), { maxStreams: config.MAX_SSE_STREAMS, maxPerJob: config.MAX_SSE_STREAMS_PER_JOB });
  const provider = opts.provider ?? createProvider(config, logger);
  const runner = new JobRunner(assets, provider);
  const queue = new JobQueue({ jobs, assets: assetRepo, broker, runner, provider, config, logger });
  const cleanup = new Cleanup(jobs, assets, config, logger);
  const disk = new DiskGuard(storage, config.MIN_FREE_DISK_MB, { quotaMb: config.MAX_STORAGE_MB, storedBytes: () => assets.storedBytes() });
  queue.recover();
  if (opts.autoStart !== false) {
    queue.start();
    cleanup.start();
  }

  let closed = false;
  return {
    config,
    logger,
    db,
    storage,
    assets,
    jobs,
    broker,
    provider,
    queue,
    cleanup,
    disk,
    startedAt: Date.now(),
    async close() {
      if (closed) return;
      closed = true;
      await cleanup.stop();
      await queue.stop();
      broker.closeAll();
      db.close();
    },
  };
}
