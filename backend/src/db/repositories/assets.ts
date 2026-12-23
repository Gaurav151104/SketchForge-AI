import type { Db } from '../connection.ts';

export type AssetKind = 'sketch' | 'mask' | 'result';

export interface Asset {
  id: string;
  kind: AssetKind;
  sha256: string;
  path: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  createdAt: number;
}

interface Row {
  id: string;
  kind: AssetKind;
  sha256: string;
  path: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  created_at: number;
}

const toAsset = (r: Row): Asset => ({
  id: r.id,
  kind: r.kind,
  sha256: r.sha256,
  path: r.path,
  mime: r.mime,
  width: r.width,
  height: r.height,
  bytes: r.bytes,
  createdAt: r.created_at,
});

export class AssetRepository {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  insert(a: Asset): Asset {
    this.db
      .prepare(
        `INSERT INTO assets (id, kind, sha256, path, mime, width, height, bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(a.id, a.kind, a.sha256, a.path, a.mime, a.width, a.height, a.bytes, a.createdAt);
    return a;
  }

  get(id: string): Asset | undefined {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as Row | undefined;
    return row && toAsset(row);
  }

  findBySha(kind: AssetKind, sha256: string): Asset | undefined {
    const row = this.db.prepare('SELECT * FROM assets WHERE kind = ? AND sha256 = ?').get(kind, sha256) as
      | Row
      | undefined;
    return row && toAsset(row);
  }

  /** Assets no job refers to: uploads created before uploadCutoff, results before resultCutoff. */
  listUnreferenced(uploadCutoff: number, resultCutoff: number): Asset[] {
    const rows = this.db
      .prepare(
        `SELECT a.* FROM assets a
         WHERE a.created_at < CASE a.kind WHEN 'result' THEN ? ELSE ? END
           AND NOT EXISTS (SELECT 1 FROM jobs j
             WHERE j.input_asset_id = a.id OR j.mask_asset_id = a.id OR j.result_asset_id = a.id)`,
      )
      .all(resultCutoff, uploadCutoff) as unknown as Row[];
    return rows.map(toAsset);
  }

  isReferenced(id: string): boolean {
    return (
      this.db
        .prepare('SELECT 1 FROM jobs WHERE input_asset_id = ?1 OR mask_asset_id = ?1 OR result_asset_id = ?1 LIMIT 1')
        .get(id) !== undefined
    );
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM assets WHERE id = ?').run(id);
  }

  allHashes(): Set<string> {
    return new Set((this.db.prepare('SELECT DISTINCT sha256 FROM assets').all() as { sha256: string }[]).map((r) => r.sha256));
  }

  /** Bytes of unique stored files (rows sharing a path count once). */
  totalBytes(): number {
    const row = this.db.prepare('SELECT coalesce(sum(bytes), 0) AS n FROM (SELECT max(bytes) AS bytes FROM assets GROUP BY path)').get() as {
      n: number;
    };
    return row.n;
  }

  countByPath(path: string): number {
    return (this.db.prepare('SELECT count(*) AS n FROM assets WHERE path = ?').get(path) as { n: number }).n;
  }
}
