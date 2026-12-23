import type { Db } from '../connection.ts';

export interface JobEvent {
  seq: number;
  jobId: string;
  type: string;
  data: unknown;
  createdAt: number;
}

interface Row {
  seq: number;
  job_id: string;
  type: string;
  data: string;
  created_at: number;
}

export class JobEventRepository {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  insert(jobId: string, type: string, data: unknown, now = Date.now()): number {
    const r = this.db
      .prepare('INSERT INTO job_events (job_id, type, data, created_at) VALUES (?, ?, ?, ?)')
      .run(jobId, type, JSON.stringify(data), now);
    return Number(r.lastInsertRowid);
  }

  listAfter(jobId: string, afterSeq: number): JobEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM job_events WHERE job_id = ? AND seq > ? ORDER BY seq')
      .all(jobId, afterSeq) as unknown as Row[];
    return rows.map((r) => ({ seq: r.seq, jobId: r.job_id, type: r.type, data: JSON.parse(r.data), createdAt: r.created_at }));
  }
}
