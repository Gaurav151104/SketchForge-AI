import { randomUUID } from 'node:crypto';
import type { Asset, AssetKind, AssetRepository } from '../db/repositories/assets.ts';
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
  constructor(repo: AssetRepository, storage: Storage) {
    this.repo = repo;
    this.storage = storage;
  }

  /** Validates and normalizes an upload. Identical content returns the existing asset. */
  async ingest(kind: 'sketch' | 'mask', input: Buffer): Promise<{ asset: Asset; created: boolean; coverage?: number }> {
    const normalized = kind === 'mask' ? await normalizeMask(input) : await normalizeSketch(input);
    const coverage: number | undefined = 'coverage' in normalized ? normalized.coverage : undefined;
    const { asset, created } = await this.store(kind, normalized.png, normalized.width, normalized.height);
    return { asset, created, ...(coverage !== undefined && { coverage }) };
  }

  async store(kind: AssetKind, png: Buffer, width: number, height: number): Promise<{ asset: Asset; created: boolean }> {
    const hash = sha256(png);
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

  read(asset: Asset): Promise<Buffer> {
    return this.storage.read(asset.path);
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
  async remove(asset: Asset): Promise<void> {
    this.repo.delete(asset.id);
    if (this.repo.countByPath(asset.path) === 0) {
      await this.storage.remove(asset.path);
      await this.storage.remove(this.storage.assetPath(asset.sha256, 'webp', 'thumbs'));
    }
  }
}
