import type { Db } from '../connection.ts';

export type JobType = 'generate' | 'edit';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';
export type Decision = 'accepted' | 'discarded';
export const TERMINAL: ReadonlySet<JobStatus> = new Set(['succeeded', 'failed', 'canceled']);

export interface JobParams {
  seed: number;
  steps: number;
  strength: number;
  /** generate: remove faint construction lines before ControlNet. Absent on jobs created before it existed. */
  cleanup?: boolean;
  /** generate: 'studio' starts from a white page for a plain background; 'scene' lets the model choose. */
  background?: 'studio' | 'scene';
  /** edit: how much of the original fine texture returns inside the selection (0–1). */
  detail?: number;
  /** edit: 'restyle' (structure kept, colour/material changed) or 'inpaint' (free repaint). */
  editMode?: 'restyle' | 'inpaint';
  colorGuide?: boolean;
}

export interface JobError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface Job {
  id: string;
  type: JobType;
  status: JobStatus;
  provider: string;
  prompt: string;
  negativePrompt: string | null;
  params: JobParams;
  inputAssetId: string;
  maskAssetId: string | null;
  resultAssetId: string | null;
  clientRef: string | null;
  decision: Decision | null;
  progress: number;
  attempts: number;
  maxAttempts: number;
  cancelRequested: boolean;
  retryOf: string | null;
  /** Client key that makes POST /jobs safe to resend. */
  requestId: string | null;
  error: JobError | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

interface Row {
  id: string;
  type: JobType;
  status: JobStatus;
  provider: string;
  prompt: string;
  negative_prompt: string | null;
  params: string;
  input_asset_id: string;
  mask_asset_id: string | null;
  result_asset_id: string | null;
  client_ref: string | null;
  decision: Decision | null;
  progress: number;
  attempts: number;
  max_attempts: number;
  cancel_requested: number;
  retry_of: string | null;
  request_id: string | null;
  error_code: string | null;
  error_message: string | null;
  error_retryable: number | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

const toJob = (r: Row): Job => ({
  id: r.id,
  type: r.type,
  status: r.status,
  provider: r.provider,
  prompt: r.prompt,
  negativePrompt: r.negative_prompt,
  params: JSON.parse(r.params) as JobParams,
  inputAssetId: r.input_asset_id,
  maskAssetId: r.mask_asset_id,
  resultAssetId: r.result_asset_id,
  clientRef: r.client_ref,
  decision: r.decision,
  progress: r.progress,
  attempts: r.attempts,
  maxAttempts: r.max_attempts,
  cancelRequested: r.cancel_requested === 1,
  retryOf: r.retry_of,
  requestId: r.request_id,
  error: r.error_code ? { code: r.error_code, message: r.error_message ?? '', retryable: r.error_retryable === 1 } : null,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

export type NewJob = Pick<
  Job,
  'id' | 'type' | 'provider' | 'prompt' | 'negativePrompt' | 'params' | 'inputAssetId' | 'maskAssetId' | 'clientRef' | 'maxAttempts' | 'retryOf'
> & { requestId?: string | null };

export class JobRepository {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  insert(j: NewJob, now = Date.now()): Job {
    this.db
      .prepare(
        `INSERT INTO jobs (id, type, status, provider, prompt, negative_prompt, params, input_asset_id,
           mask_asset_id, client_ref, max_attempts, retry_of, request_id, created_at)
         VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        j.id,
        j.type,
        j.provider,
        j.prompt,
        j.negativePrompt,
        JSON.stringify(j.params),
        j.inputAssetId,
        j.maskAssetId,
        j.clientRef,
        j.maxAttempts,
        j.retryOf,
        j.requestId ?? null,
        now,
      );
    return this.get(j.id)!;
  }

  findByRequestId(requestId: string): Job | undefined {
    const row = this.db.prepare('SELECT * FROM jobs WHERE request_id = ?').get(requestId) as Row | undefined;
    return row && toJob(row);
  }

  /** Remembers a requestId that was cancelled before its job existed. */
  markRequestCanceled(requestId: string, now = Date.now()): void {
    this.db.prepare('INSERT OR IGNORE INTO canceled_requests (request_id, created_at) VALUES (?, ?)').run(requestId, now);
  }

  isRequestCanceled(requestId: string): boolean {
    return this.db.prepare('SELECT 1 FROM canceled_requests WHERE request_id = ?').get(requestId) !== undefined;
  }

  deleteCanceledRequestsBefore(cutoff: number): number {
    return Number(this.db.prepare('DELETE FROM canceled_requests WHERE created_at < ?').run(cutoff).changes);
  }

  get(id: string): Job | undefined {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Row | undefined;
    return row && toJob(row);
  }

  list(f: { clientRef?: string; status?: JobStatus; limit: number; before?: Job }): Job[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (f.clientRef !== undefined) {
      where.push('client_ref = ?');
      args.push(f.clientRef);
    }
    if (f.status) {
      where.push('status = ?');
      args.push(f.status);
    }
    if (f.before) {
      where.push('(created_at < ? OR (created_at = ? AND rowid < (SELECT rowid FROM jobs WHERE id = ?)))');
      args.push(f.before.createdAt, f.before.createdAt, f.before.id);
    }
    const sql = `SELECT * FROM jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY created_at DESC, rowid DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...args, f.limit) as unknown as Row[]).map(toJob);
  }

  /** Queued job ids, oldest first. */
  queuedIds(): string[] {
    return (
      this.db.prepare("SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid").all() as { id: string }[]
    ).map((r) => r.id);
  }

  countActive(): number {
    return (this.db.prepare("SELECT count(*) AS n FROM jobs WHERE status IN ('queued', 'running')").get() as { n: number })
      .n;
  }

  /** 1-based place in the queue, or null when not queued. */
  position(id: string): number | null {
    const row = this.db
      .prepare(
        `SELECT (SELECT count(*) FROM jobs q WHERE q.status = 'queued'
                   AND (q.created_at < j.created_at OR (q.created_at = j.created_at AND q.rowid < j.rowid))) + 1 AS pos
         FROM jobs j WHERE j.id = ? AND j.status = 'queued'`,
      )
      .get(id) as { pos: number } | undefined;
    return row?.pos ?? null;
  }

  /** Atomically moves a queued job to running. False if someone else changed it first. */
  claim(id: string, now = Date.now()): boolean {
    return (
      this.db
        .prepare(
          `UPDATE jobs SET status = 'running', attempts = attempts + 1, started_at = ?, progress = 0
           WHERE id = ? AND status = 'queued'`,
        )
        .run(now, id).changes === 1
    );
  }

  setProgress(id: string, progress: number): void {
    this.db.prepare("UPDATE jobs SET progress = ? WHERE id = ? AND status = 'running'").run(progress, id);
  }

  complete(id: string, resultAssetId: string, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE jobs SET status = 'succeeded', result_asset_id = ?, progress = 1, finished_at = ?,
           error_code = NULL, error_message = NULL, error_retryable = NULL
         WHERE id = ?`,
      )
      .run(resultAssetId, now, id);
  }

  fail(id: string, err: JobError, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE jobs SET status = 'failed', finished_at = ?, error_code = ?, error_message = ?, error_retryable = ?
         WHERE id = ?`,
      )
      .run(now, err.code, err.message, err.retryable ? 1 : 0, id);
  }

  /** Back to the queue. refundAttempt is used when the server, not the job, caused the stop. */
  requeue(id: string, opts: { refundAttempt: boolean; error?: JobError }): void {
    this.db
      .prepare(
        `UPDATE jobs SET status = 'queued', started_at = NULL, progress = 0,
           attempts = attempts - ?, error_code = ?, error_message = ?, error_retryable = ?
         WHERE id = ?`,
      )
      .run(
        opts.refundAttempt ? 1 : 0,
        opts.error?.code ?? null,
        opts.error?.message ?? null,
        opts.error ? (opts.error.retryable ? 1 : 0) : null,
        id,
      );
  }

  requestCancel(id: string): void {
    this.db.prepare('UPDATE jobs SET cancel_requested = 1 WHERE id = ?').run(id);
  }

  markCanceled(id: string, now = Date.now()): boolean {
    return (
      this.db
        .prepare(
          `UPDATE jobs SET status = 'canceled', cancel_requested = 1, finished_at = ?
           WHERE id = ? AND status IN ('queued', 'running')`,
        )
        .run(now, id).changes === 1
    );
  }

  decide(id: string, decision: Decision): void {
    this.db.prepare("UPDATE jobs SET decision = ? WHERE id = ? AND status = 'succeeded'").run(decision, id);
  }

  /** Jobs that were running when the process stopped. */
  listRunning(): Job[] {
    return (this.db.prepare("SELECT * FROM jobs WHERE status = 'running'").all() as unknown as Row[]).map(toJob);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  }

  deleteFinishedBefore(cutoff: number): number {
    return Number(
      this.db.prepare("DELETE FROM jobs WHERE status IN ('succeeded', 'failed', 'canceled') AND finished_at < ?").run(cutoff)
        .changes,
    );
  }

  /** Detach results the designer discarded so the file can be removed. */
  releaseDiscardedResults(): number {
    return Number(
      this.db
        .prepare("UPDATE jobs SET result_asset_id = NULL WHERE decision = 'discarded' AND result_asset_id IS NOT NULL")
        .run().changes,
    );
  }
}
