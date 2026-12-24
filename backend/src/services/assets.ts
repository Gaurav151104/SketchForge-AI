import { randomUUID } from 'node:crypto';
import type { Asset, AssetKind, AssetRepository } from '../db/repositories/assets.ts';
import { AppError } from '../lib/errors.ts';
import { KeyedMutex } from '../lib/keyedMutex.ts';
import { normalizeMask, normalizeSketch, sha256, thumbnail } from './images.ts';
import type { Storage } from './storage.ts';

export interface AssetView {
  id: string;
  kind: AssetKind;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  url: string;
  thumbnailUrl: string;
  createdAt: string;
}

export const assetView = (a: Asset): AssetView => ({
  id: a.id,
  kind: a.kind,
  width: a.width,
  height: a.height,
  bytes: a.bytes,
  sha256: a.sha256,
  url: `/api/assets/${a.id}`,
  thumbnailUrl: `/api/assets/${a.id}/thumbnail`,
  createdAt: new Date(a.createdAt).toISOString(),
});

export class AssetService {
  readonly repo: AssetRepository;
  private readonly storage: Storage;
  private readonly locks = new KeyedMutex();
  constructor(repo: AssetRepository, storage: Storage) {
    this.repo = repo;
    this.storage = storage;
  }

  /** Validates and normalizes an upload. Identical content returns the existing asset. */
  async ingest(kind: 'sketch' | 'mask', input: Buffer): Promise<{ asset: Asset; created: boolean; coverage?: number }> {
    if (kind === 'mask') {
      const { png, width, height, coverage } = await normalizeMask(input);
      return { ...(await this.store(kind, png, width, height)), coverage };
    }
    const { png, width, height } = await normalizeSketch(input);
    return this.store(kind, png, width, height);
  }

  /** Store and remove share a per-hash lock so a deletion can never unlink a file a new record points to. */
  store(kind: AssetKind, png: Buffer, width: number, height: number): Promise<{ asset: Asset; created: boolean }> {
    const hash = sha256(png);
    return this.locks.run(hash, () => this.storeLocked(kind, hash, png, width, height));
  }

  private async storeLocked(
    kind: AssetKind,
    hash: string,
    png: Buffer,
    width: number,
    height: number,
  ): Promise<{ asset: Asset; created: boolean }> {
    const existing = this.repo.findBySha(kind, hash);
    if (existing) return { asset: existing, created: false };
    const rel = this.storage.assetPath(hash, 'png');
    await this.storage.write(rel, png);
    const asset: Asset = {
      id: randomUUID(),
      kind,
      sha256: hash,
      path: rel,
      mime: 'image/png',
      width,
      height,
      bytes: png.length,
      createdAt: Date.now(),
    };
    try {
      return { asset: this.repo.insert(asset), created: true };
    } catch (err) {
      // A concurrent upload of the same content won the race.
      const winner = this.repo.findBySha(kind, hash);
      if (winner) return { asset: winner, created: false };
      throw err;
    }
  }

  async read(asset: Asset): Promise<Buffer> {
    const data = await this.storage.tryRead(asset.path);
    if (!data)
      throw new AppError(410, 'ASSET_FILE_MISSING', 'The stored image file is missing. Upload it again.');
    return data;
  }

  async thumbnail(asset: Asset): Promise<Buffer> {
    const rel = this.storage.assetPath(asset.sha256, 'webp', 'thumbs');
    const cached = await this.storage.tryRead(rel);
    if (cached) return cached;
    const data = await thumbnail(await this.read(asset));
    await this.storage.write(rel, data);
    return data;
  }

  /** Deletes the record, then the file once no other record shares its content. */
  remove(asset: Asset): Promise<void> {
    return this.locks.run(asset.sha256, async () => {
      this.repo.delete(asset.id);
      if (this.repo.countByPath(asset.path) === 0) {
        await this.storage.remove(asset.path);
        await this.storage.remove(this.storage.assetPath(asset.sha256, 'webp', 'thumbs'));
      }
    });
  }

  /**
   * Deletes files under assets/ and thumbs/ that no record refers to (left by a
   * crash between writing a file and recording it). Only files older than the
   * cutoff are touched, so in-flight writes are safe.
   */
  async sweepOrphanFiles(olderThan: number): Promise<number> {
    const known = this.repo.allHashes();
    let removed = 0;
    for (const area of ['assets', 'thumbs'] as const) {
      for (const file of await this.storage.list(area)) {
        const hash = /([0-9a-f]{64})\.(png|webp)$/.exec(file.rel)?.[1];
        if (!hash || known.has(hash) || file.mtimeMs >= olderThan) continue;
        await this.locks.run(hash, async () => {
          if (this.repo.allHashes().has(hash)) return;
          await this.storage.remove(file.rel);
          removed++;
        });
      }
    }
    return removed;
  }

  /** Bytes recorded in the database (unique files). */
  storedBytes(): number {
    return this.repo.totalBytes();
  }
}
