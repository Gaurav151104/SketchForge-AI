import { AppError } from '../lib/errors.ts';
import type { Storage } from './storage.ts';

/** Refuses new uploads and jobs before the storage drive fills up. */
export class DiskGuard {
  private readonly storage: Storage;
  private readonly minFreeBytes: number;
  private cached: { at: number; free: number | null } | null = null;

  constructor(storage: Storage, minFreeMb: number) {
    this.storage = storage;
    this.minFreeBytes = minFreeMb * 1024 * 1024;
  }

  async freeBytes(maxAgeMs = 5000): Promise<number | null> {
    if (!this.cached || Date.now() - this.cached.at > maxAgeMs)
      this.cached = { at: Date.now(), free: await this.storage.freeBytes() };
    return this.cached.free;
  }

  async check(): Promise<void> {
    if (this.minFreeBytes === 0) return;
    const free = await this.freeBytes();
    if (free !== null && free < this.minFreeBytes)
      throw new AppError(
        507,
        'INSUFFICIENT_STORAGE',
        `Less than ${Math.round(this.minFreeBytes / 1048576)} MB free on the storage drive. Free some space and try again.`,
        { freeMb: Math.floor(free / 1048576) },
      );
  }
}
