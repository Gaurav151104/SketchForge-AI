import type { Config } from '../config.ts';
import type { JobRepository } from '../db/repositories/jobs.ts';
import type { Logger } from '../lib/logger.ts';
import type { AssetService } from './assets.ts';

const HOUR = 3_600_000;
/** Results are stored a moment before their job row points at them; never collect one that young. */
const RESULT_GRACE_MS = 10 * 60_000;

/** Removes expired jobs, discarded candidates and uploads no job uses. */
export class Cleanup {
  private readonly jobs: JobRepository;
  private readonly assets: AssetService;
  private readonly config: Config;
  private readonly logger: Logger;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;

  constructor(jobs: JobRepository, assets: AssetService, config: Config, logger: Logger) {
    this.jobs = jobs;
    this.assets = assets;
    this.config = config;
    this.logger = logger;
  }

  async run(
    now = Date.now(),
  ): Promise<{ jobsDeleted: number; resultsReleased: number; assetsDeleted: number; orphanFilesDeleted: number }> {
    const jobsDeleted = this.jobs.deleteFinishedBefore(now - this.config.JOB_RETENTION_DAYS * 24 * HOUR);
    this.jobs.deleteCanceledRequestsBefore(now - this.config.JOB_RETENTION_DAYS * 24 * HOUR);
    const resultsReleased = this.jobs.releaseDiscardedResults();
    const stale = this.assets.repo.listUnreferenced(now - this.config.UNUSED_ASSET_GRACE_HOURS * HOUR, now - RESULT_GRACE_MS);
    for (const asset of stale) await this.assets.remove(asset);
    const orphanFilesDeleted = await this.assets.sweepOrphanFiles(now - HOUR);
    const summary = { jobsDeleted, resultsReleased, assetsDeleted: stale.length, orphanFilesDeleted };
    if (jobsDeleted || stale.length || orphanFilesDeleted) this.logger.info('Cleanup finished', summary);
    return summary;
  }

  start(intervalMs = HOUR): void {
    const tick = () => {
      if (this.running) return;
      this.running = this.run()
        .catch((err) => this.logger.error('Cleanup failed', { err: String(err) }))
        .finally(() => (this.running = null));
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }
}
