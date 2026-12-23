import assert from 'node:assert/strict';
import path from 'node:path';
import { rmSync } from 'node:fs';
import test from 'node:test';
import { migrate, openDatabase } from '../../src/db/connection.ts';
import { tempDir } from '../helpers.ts';

test('migrations apply once and enable WAL and foreign keys', () => {
  const dir = tempDir('db');
  const db = openDatabase(path.join(dir, 'x.db'));
  try {
    assert.deepEqual(migrate(db), []);
    assert.equal((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'wal');
    assert.equal((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (r) => r.name,
    );
    for (const t of ['assets', 'jobs', 'job_events', 'schema_migrations']) assert.ok(tables.includes(t), t);
    assert.ok(!tables.includes('projects'), 'projects stay in the browser');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('schema rejects an edit job without a mask', () => {
  const db = openDatabase(':memory:');
  db.prepare(
    `INSERT INTO assets VALUES ('a', 'sketch', '${'0'.repeat(64)}', 'p', 'image/png', 1, 1, 1, 0)`,
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO jobs (id, type, status, provider, prompt, input_asset_id, created_at)
           VALUES ('j', 'edit', 'queued', 'mock', 'x', 'a', 0)`,
        )
        .run(),
    /CHECK constraint failed/,
  );
  db.close();
});
