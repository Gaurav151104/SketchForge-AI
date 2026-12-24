import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Content-addressed file store under STORAGE_DIR. Callers pass hashes and fixed
 * suffixes only, so client input never becomes part of a file path.
 */
export class Storage {
  readonly root: string;
  private readonly tmp: string;
  constructor(root: string) {
    this.root = path.resolve(root);
    this.tmp = path.join(this.root, 'tmp');
  }

  async init(): Promise<void> {
    await rm(this.tmp, { recursive: true, force: true });
    await mkdir(this.tmp, { recursive: true });
  }

  assetPath(sha256: string, ext: 'png' | 'webp', area: 'assets' | 'thumbs' = 'assets'): string {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Invalid content hash.');
    return `${area}/${sha256.slice(0, 2)}/${sha256}.${ext}`;
  }

  private abs(rel: string): string {
    // Reject both separator styles even when a database moves between platforms.
    if (path.win32.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split(/[\\/]/).includes('..')) {
      throw new Error('Path escapes storage root.');
    }
    const full = path.resolve(this.root, rel);
    if (!full.startsWith(this.root + path.sep)) throw new Error('Path escapes storage root.');
    return full;
  }

  /** Writes via a temp file and rename so readers never see partial images. */
  async write(rel: string, data: Buffer): Promise<void> {
    const full = this.abs(rel);
    await mkdir(path.dirname(full), { recursive: true });
    const tmp = path.join(this.tmp, randomUUID());
    await writeFile(tmp, data);
    await rename(tmp, full);
  }

  async read(rel: string): Promise<Buffer> {
    return readFile(this.abs(rel));
  }

  async tryRead(rel: string): Promise<Buffer | null> {
    try {
      return await readFile(this.abs(rel));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async remove(rel: string): Promise<void> {
    await rm(this.abs(rel), { force: true });
  }

  /** Files under one storage area, with modification times. */
  async list(area: 'assets' | 'thumbs'): Promise<{ rel: string; mtimeMs: number }[]> {
    const base = path.join(this.root, area);
    let entries: string[];
    try {
      entries = (await readdir(base, { recursive: true })) as string[];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const files: { rel: string; mtimeMs: number }[] = [];
    for (const entry of entries) {
      const full = path.join(base, entry);
      const info = await stat(full).catch(() => null);
      if (info?.isFile()) files.push({ rel: path.relative(this.root, full).split(path.sep).join('/'), mtimeMs: info.mtimeMs });
    }
    return files;
  }

  /** Free bytes on the drive holding the storage root, or null if the OS cannot tell. */
  async freeBytes(): Promise<number | null> {
    try {
      const s = await statfs(this.root);
      return s.bavail * s.bsize;
    } catch {
      return null;
    }
  }
}
