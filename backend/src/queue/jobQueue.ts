import { randomInt, randomUUID } from 'node:crypto';
import type { Config } from '../config.ts';
import type { AssetRepository } from '../db/repositories/assets.ts';
import { TERMINAL, type Job, type JobError, type JobParams, type JobRepository, type JobType } from '../db/repositories/jobs.ts';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.ts';
import type { Logger } from '../lib/logger.ts';
import { publicMessage } from '../lib/redact.ts';
import { ProviderError, sleep, type ImageProvider } from '../providers/types.ts';
import type { EventBroker } from './eventBroker.ts';
import type { JobRunner } from './runner.ts';

/** Why a running job was aborted by the server. */
export class JobAbort extends Error {
  readonly kind: 'cancel' | 'shutdown';
  constructor(kind: 'cancel' | 'shutdown') {
    super(kind === 'cancel' ? 'Canceled by user' : 'Server shutting down');
    this.name = 'JobAbort';
    this.kind = kind;
  }
}

export interface CreateJobInput {
  type: JobType;
  inputAssetId: string;
  maskAssetId?: string | undefined;
  prompt: string;
  negativePrompt?: string | undefined;
  params?: Partial<JobParams> | undefined;
  clientRef?: string | undefined;
  requestId?: string | undefined;
}

export const randomSeed = () => randomInt(0, 2 ** 32);

/**
 * Default share of the original fine texture restored inside an edit (see services/detailTransfer.ts).
 * Off by default: on real renders the gain was small, and it can ghost the old structure when the
 * material changes. Jobs can opt in with params.detail.
 */
export const DEFAULT_EDIT_DETAIL = 0;

export const resultUrl = (job: Job) => (job.resultAssetId ? `/api/assets/${job.resultAssetId}` : null);

/**
 * Durable FIFO queue with one worker: a 4 GB GPU runs one diffusion job at a time.
 * State lives in SQLite, so queued jobs survive restarts.
 */
export class JobQueue {
  private readonly jobs: JobRepository;
  private readonly assets: AssetRepository;
  private readonly broker: EventBroker;
  private readonly runner: JobRunner;
  private readonly provider: ImageProvider;
  private readonly config: Config;
  private readonly logger: Logger;
  private current: { id: string; controller: AbortController } | null = null;
  private loop: Promise<void> | null = null;
  private stopped = true;
  private stopSignal = new AbortController();
  /** After a transient failure the worker pauses before the next attempt. */
  private backoffUntil = 0;
  /** Set after an outage-type failure: wait for the provider to answer before the next attempt. */
  private awaitProvider = false;
  private waiting = false;

  constructor(deps: {
    jobs: JobRepository;
    assets: AssetRepository;
    broker: EventBroker;
    runner: JobRunner;
    provider: ImageProvider;
    config: Config;
    logger: Logger;
  }) {
    this.jobs = deps.jobs;
    this.assets = deps.assets;
    this.broker = deps.broker;
    this.runner = deps.runner;
    this.provider = deps.provider;
    this.config = deps.config;
    this.logger = deps.logger;
  }

  get runningJobId(): string | null {
    return this.current?.id ?? null;
  }

  /** True while the worker is holding jobs until the provider comes back. */
  get waitingForProvider(): boolean {
    return this.waiting;
  }

  /** Polls provider health until it answers or the recovery window closes. */
  private async waitForProvider(): Promise<void> {
    const deadline = Date.now() + this.config.PROVIDER_RECOVERY_WAIT_MS;
    this.waiting = true;
    try {
      while (!this.stopped && Date.now() < deadline) {
        const health = await this.provider.health(AbortSignal.timeout(5000)).catch(() => null);
        if (health?.reachable ?? health?.ok) return;
        this.logger.warn('Waiting for provider', { provider: this.provider.name, detail: health?.detail });
        await sleep(Math.min(2000, Math.max(0, deadline - Date.now())), this.stopSignal.signal);
      }
    } catch {
      /* stopping */
    } finally {
      this.waiting = false;
    }
  }

  /**
   * The job an earlier request with the same requestId created, so a client can resend
   * POST /jobs after losing the response. Reusing a requestId for different work is a conflict.
   */
  findRequest(input: CreateJobInput): Job | undefined {
    if (!input.requestId) return undefined;
    const job = this.jobs.findByRequestId(input.requestId);
    if (!job) {
      if (this.jobs.isRequestCanceled(input.requestId))
        throw conflict('REQUEST_CANCELED', 'This request was cancelled. Submit again to start a new job.');
      return undefined;
    }
    const same =
      job.type === input.type &&
      job.inputAssetId === input.inputAssetId &&
      job.maskAssetId === (input.maskAssetId ?? null) &&
      job.prompt === input.prompt &&
      job.clientRef === (input.clientRef ?? null);
    if (!same) throw conflict('REQUEST_ID_REUSED', 'This requestId was already used for a different job.');
    return job;
  }

  enqueue(input: CreateJobInput, retryOf: string | null = null): Job {
    const source = this.assets.get(input.inputAssetId);
    if (!source || (source.kind !== 'sketch' && source.kind !== 'result'))
      throw badRequest('INPUT_INVALID', 'inputAssetId must refer to an uploaded sketch or a previous result.');
    if (input.type === 'edit') {
      const mask = input.maskAssetId ? this.assets.get(input.maskAssetId) : undefined;
      if (!mask || mask.kind !== 'mask') throw badRequest('MASK_INVALID', 'maskAssetId must refer to an uploaded mask.');
    } else if (input.maskAssetId) {
      throw badRequest('MASK_NOT_ALLOWED', 'Generate jobs do not take a mask. Use type "edit".');
    }
    const caps = this.provider.capabilities();
    if (!caps[input.type])
      throw new AppError(422, 'UNSUPPORTED_JOB_TYPE', `The ${this.provider.name} provider cannot run ${input.type} jobs.`);
    if (this.jobs.countActive() >= this.config.MAX_QUEUE)
      throw new AppError(429, 'QUEUE_FULL', 'The queue is full. Wait for a job to finish or cancel one.');

    const job = this.jobs.insert({
      id: randomUUID(),
      type: input.type,
      provider: this.provider.name,
      prompt: input.prompt,
      negativePrompt: input.negativePrompt ?? null,
      params: {
        seed: input.params?.seed ?? randomSeed(),
        steps: input.params?.steps ?? 20,
        // Edits run on an inpainting model, which is trained for full denoise: below 1 the selection keeps
        // its old colours, so "make the sole orange" does little. The mask still holds the shape.
        strength: input.params?.strength ?? (input.type === 'edit' ? 1 : 0.75),
        ...(input.type === 'generate'
          ? { cleanup: input.params?.cleanup ?? true, background: input.params?.background ?? 'studio' }
          : {
              detail: input.params?.detail ?? DEFAULT_EDIT_DETAIL,
              editMode: input.params?.editMode ?? 'restyle',
              colorGuide: input.params?.colorGuide ?? true,
            }),
      },
      inputAssetId: input.inputAssetId,
      maskAssetId: input.maskAssetId ?? null,
      clientRef: input.clientRef ?? null,
      maxAttempts: this.config.JOB_MAX_ATTEMPTS,
      retryOf,
      requestId: input.requestId ?? null,
    });
    this.broker.publish(job.id, 'queued', { position: this.jobs.position(job.id) });
    this.kick();
    return job;
  }

  /** Queued jobs stop at once; a running job is aborted and reports `canceled` when it has stopped. */
  cancel(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw notFound('Job');
    if (job.status === 'canceled') return job;
    if (TERMINAL.has(job.status)) throw conflict('JOB_FINISHED', `The job already ${job.status}.`);
    if (job.status === 'queued') {
      if (this.jobs.markCanceled(id)) {
        this.broker.publish(id, 'canceled', { reason: 'user' });
        this.broadcastPositions();
      }
    } else {
      this.jobs.requestCancel(id);
      if (this.current?.id === id) this.current.controller.abort(new JobAbort('cancel'));
    }
    return this.jobs.get(id)!;
  }

  /**
   * Cancels whatever a POST /jobs with this requestId did or will do, for a client that
   * lost the reply. An active job is cancelled, an undecided result is discarded, and a
   * requestId with no job yet is blocked so a late POST creates nothing. Repeating it is harmless.
   */
  cancelRequest(requestId: string): Job | null {
    const job = this.jobs.findByRequestId(requestId);
    if (!job) {
      this.jobs.markRequestCanceled(requestId);
      return null;
    }
    if (!TERMINAL.has(job.status)) return this.cancel(job.id);
    if (job.status === 'succeeded' && !job.decision) this.jobs.decide(job.id, 'discarded');
    return this.jobs.get(job.id)!;
  }

  /** Creates a new job from a finished one. Failed or canceled jobs keep their seed unless given one. */
  retry(id: string, seed?: number): Job {
    const job = this.jobs.get(id);
    if (!job) throw notFound('Job');
    if (!TERMINAL.has(job.status)) throw conflict('JOB_ACTIVE', 'The job is still queued or running.');
    const nextSeed = seed ?? (job.status === 'succeeded' ? randomSeed() : job.params.seed);
    return this.enqueue(
      {
        type: job.type,
        inputAssetId: job.inputAssetId,
        maskAssetId: job.maskAssetId ?? undefined,
        prompt: job.prompt,
        negativePrompt: job.negativePrompt ?? undefined,
        params: { ...job.params, seed: nextSeed },
        clientRef: job.clientRef ?? undefined,
      },
      job.id,
    );
  }

  /** After a crash, resume jobs that still have attempts left. */
  recover(): { requeued: number; failed: number } {
    let requeued = 0,
      failed = 0;
    for (const job of this.jobs.listRunning()) {
      if (job.cancelRequested) {
        this.jobs.markCanceled(job.id);
        this.broker.publish(job.id, 'canceled', { reason: 'user' });
      } else if (job.attempts < job.maxAttempts) {
        this.jobs.requeue(job.id, { refundAttempt: false });
        this.broker.publish(job.id, 'requeued', { reason: 'interrupted', position: this.jobs.position(job.id) });
        requeued++;
      } else {
        const error = { code: 'INTERRUPTED', message: 'The server stopped while this job was running.', retryable: false };
        this.jobs.fail(job.id, error);
        this.broker.publish(job.id, 'failed', { error });
        failed++;
      }
    }
    if (requeued || failed) this.logger.warn('Recovered interrupted jobs', { requeued, failed });
    return { requeued, failed };
  }

  start(): void {
    this.stopped = false;
    this.stopSignal = new AbortController();
    this.kick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopSignal.abort();
    this.current?.controller.abort(new JobAbort('shutdown'));
    await this.loop;
  }

  /** Resolves when the worker is idle (tests). */
  async idle(): Promise<void> {
    while (this.loop) await this.loop;
  }

  private kick(): void {
    if (this.loop || this.stopped) return;
    this.loop = this.drain().finally(() => {
      this.loop = null;
      if (!this.stopped && this.jobs.queuedIds().length) this.kick();
    });
  }

  private async drain(): Promise<void> {
    while (!this.stopped) {
      const wait = this.backoffUntil - Date.now();
      if (wait > 0) {
        try {
          await sleep(wait, this.stopSignal.signal);
        } catch {
          return;
        }
      }
      if (this.awaitProvider) {
        this.awaitProvider = false;
        if (this.jobs.queuedIds().length) await this.waitForProvider();
        if (this.stopped) return;
      }
      const [id] = this.jobs.queuedIds();
      if (!id) return;
      if (!this.jobs.claim(id)) continue;
      try {
        await this.execute(id);
      } catch (err) {
        this.logger.error('Queue bookkeeping failed', { jobId: id, err: String((err as Error)?.stack ?? err) });
      }
    }
  }

  private broadcastPositions(): void {
    this.jobs.queuedIds().forEach((id, i) => {
      if (this.broker.subscriberCount(id)) this.broker.publish(id, 'position', { position: i + 1 }, false);
    });
  }

  private async execute(id: string): Promise<void> {
    const job = this.jobs.get(id)!;
    const controller = new AbortController();
    this.current = { id, controller };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.config.JOB_TIMEOUT_MS)]);
    this.broker.publish(id, 'started', { attempt: job.attempts, provider: job.provider });
    this.broadcastPositions();
    let lastStep = -1;
    try {
      const resultAssetId = await this.runner.run(job, {
        signal,
        onProgress: ({ step, total, phase }) => {
          if (step === lastStep || signal.aborted) return;
          lastStep = step;
          const progress = Math.min(1, Math.max(0, total > 0 ? step / total : 0));
          this.jobs.setProgress(id, progress);
          this.broker.publish(id, 'progress', { step, total, phase, progress });
        },
      });
      if (controller.signal.reason instanceof JobAbort && controller.signal.reason.kind === 'cancel') {
        this.jobs.markCanceled(id);
        this.broker.publish(id, 'canceled', { reason: 'user' });
        return;
      }
      this.jobs.complete(id, resultAssetId);
      this.broker.publish(id, 'succeeded', { resultAssetId, resultUrl: `/api/assets/${resultAssetId}` });
    } catch (err) {
      this.handleFailure(job, err, controller.signal, signal);
    } finally {
      this.current = null;
    }
  }

  private handleFailure(job: Job, err: unknown, own: AbortSignal, combined: AbortSignal): void {
    const id = job.id;
    const reason = own.reason;
    if (reason instanceof JobAbort) {
      if (reason.kind === 'cancel') {
        this.jobs.markCanceled(id);
        this.broker.publish(id, 'canceled', { reason: 'user' });
      } else {
        this.jobs.requeue(id, { refundAttempt: true });
        this.broker.publish(id, 'requeued', { reason: 'shutdown', position: this.jobs.position(id) });
      }
      return;
    }
    let error: JobError;
    if (combined.aborted) {
      error = { code: 'JOB_TIMEOUT', message: 'The job took too long and was stopped.', retryable: false };
    } else if (err instanceof ProviderError) {
      // Provider text (ComfyUI exceptions) is stored and shown to clients: strip local paths and secrets.
      error = { code: err.code, message: publicMessage(err.message), retryable: err.retryable };
    } else if (err instanceof AppError) {
      error = { code: err.code, message: publicMessage(err.message), retryable: false };
    } else {
      this.logger.error('Job failed unexpectedly', { jobId: id, err: String((err as Error)?.stack ?? err) });
      error = { code: 'INTERNAL', message: 'The job failed unexpectedly.', retryable: false };
    }
    if (error.retryable && job.attempts < job.maxAttempts) {
      const delayMs = this.config.RETRY_DELAY_MS * job.attempts;
      this.backoffUntil = Date.now() + delayMs;
      if (error.code === 'PROVIDER_UNAVAILABLE' || error.code === 'PROVIDER_LOST_JOB') this.awaitProvider = true;
      this.jobs.requeue(id, { refundAttempt: false, error });
      this.broker.publish(id, 'retrying', { attempt: job.attempts, maxAttempts: job.maxAttempts, delayMs, error });
      this.broker.publish(id, 'queued', { position: this.jobs.position(id) });
      return;
    }
    this.jobs.fail(id, error);
    this.broker.publish(id, 'failed', { error });
    this.logger.info('Job failed', { jobId: id, code: error.code });
  }
}
