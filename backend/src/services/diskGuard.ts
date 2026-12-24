import { AppError } from '../lib/errors.ts';
import type { Storage } from './storage.ts';

const MB = 1024 * 1024;

/** Refuses new uploads and jobs before the storage drive fills up or stored images pass their quota. */
export class DiskGuard {
  private readonly storage: Storage;
  private readonly minFreeBytes: number;
  private readonly quotaBytes: number;
  private readonly storedBytes: () => number;
  private cached: { at: number; free: number | null } | null = null;

  constructor(storage: Storage, minFreeMb: number, opts: { quotaMb?: number; storedBytes?: () => number } = {}) {
    this.storage = storage;
    this.minFreeBytes = minFreeMb * MB;
    this.quotaBytes = (opts.quotaMb ?? 0) * MB;
    this.storedBytes = opts.storedBytes ?? (() => 0);
  }

  async freeBytes(maxAgeMs = 5000): Promise<number | null> {
    if (!this.cached || Date.now() - this.cached.at > maxAgeMs)
      this.cached = { at: Date.now(), free: await this.storage.freeBytes() };
    return this.cached.free;
  }

  async check(): Promise<void> {
    if (this.quotaBytes > 0) {
      const stored = this.storedBytes();
      if (stored >= this.quotaBytes)
        throw new AppError(
          507,
          'STORAGE_QUOTA_EXCEEDED',
          `Stored images have reached the ${Math.round(this.quotaBytes / MB)} MB limit (MAX_STORAGE_MB). Delete or discard results, or wait for cleanup.`,
          { storedMb: Math.round(stored / MB), quotaMb: Math.round(this.quotaBytes / MB) },
        );
    }
    if (this.minFreeBytes === 0) return;
    const free = await this.freeBytes();
    if (free !== null && free < this.minFreeBytes)
      throw new AppError(
        507,
        'INSUFFICIENT_STORAGE',
        `Less than ${Math.round(this.minFreeBytes / MB)} MB free on the storage drive. Free some space and try again.`,
        { freeMb: Math.floor(free / MB) },
      );
  }
}