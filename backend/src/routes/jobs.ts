import { Router, type Request } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { TERMINAL, type Job } from '../db/repositories/jobs.ts';
import { conflict, notFound } from '../lib/errors.ts';
import { rateLimit } from '../middleware/security.ts';
import { resultUrl } from '../queue/jobQueue.ts';
import { idParam } from './assets.ts';

const seed = z.int().min(0).max(2 ** 32 - 1);
const params = z
  .object({
    seed: seed.optional(),
    steps: z.int().min(1).max(50).optional(),
    strength: z.number().min(0).max(1).optional(),
    cleanup: z.boolean().optional(),
    background: z.enum(['studio', 'scene']).optional(),
    detail: z.number().min(0).max(1).optional(),
    editMode: z.enum(['restyle', 'inpaint']).optional(),
    colorGuide: z.boolean().optional(),
  })
  .strict();

const requestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/, 'Use 8-100 letters, digits, "-" or "_".');
const requestParam = z.object({ requestId: requestIdSchema }).strict();

const createJob = z
  .object({
    type: z.enum(['generate', 'edit']),
    inputAssetId: z.uuid(),
    maskAssetId: z.uuid().optional(),
    prompt: z.string().trim().min(1).max(1000),
    negativePrompt: z.string().trim().max(1000).optional(),
    params: params.optional(),
    clientRef: z.string().min(1).max(200).optional(),
    requestId: requestIdSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.type === 'edit' && !v.maskAssetId)
      ctx.addIssue({ code: 'custom', path: ['maskAssetId'], message: 'Edit jobs need a mask.' });
    if (v.type === 'generate' && v.maskAssetId)
      ctx.addIssue({ code: 'custom', path: ['maskAssetId'], message: 'Generate jobs do not take a mask.' });
    for (const key of ['cleanup', 'background'] as const)
      if (v.type === 'edit' && v.params?.[key] !== undefined)
        ctx.addIssue({ code: 'custom', path: ['params', key], message: `${key} applies to generate jobs only.` });
    for (const key of ['detail', 'editMode', 'colorGuide'] as const)
      if (v.type === 'generate' && v.params?.[key] !== undefined)
        ctx.addIssue({ code: 'custom', path: ['params', key], message: `${key} applies to edit jobs only.` });
  });

const listQuery = z
  .object({
    clientRef: z.string().min(1).max(200).optional(),
    status: z.enum(['queued', 'running', 'succeeded', 'failed', 'canceled']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    before: z.uuid().optional(),
  })
  .strict();

const retryBody = z.object({ seed: seed.optional() }).strict();

export function jobView(job: Job, position: number | null) {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    provider: job.provider,
    prompt: job.prompt,
    negativePrompt: job.negativePrompt,
    params: job.params,
    inputAssetId: job.inputAssetId,
    maskAssetId: job.maskAssetId,
    resultAssetId: job.resultAssetId,
    resultUrl: resultUrl(job),
    clientRef: job.clientRef,
    decision: job.decision,
    progress: job.progress,
    position,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    cancelRequested: job.cancelRequested,
    retryOf: job.retryOf,
    error: job.error,
    eventsUrl: `/api/jobs/${job.id}/events`,
    createdAt: new Date(job.createdAt).toISOString(),
    startedAt: job.startedAt ? new Date(job.startedAt).toISOString() : null,
    finishedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : null,
  };
}

export function jobRoutes(ctx: AppContext): Router {
  const router = Router();
  const view = (job: Job) => jobView(job, ctx.jobs.position(job.id));
  const find = (req: Request) => {
    const { id } = idParam.parse(req.params);
    const job = ctx.jobs.get(id);
    if (!job) throw notFound('Job');
    return job;
  };

  router.post('/jobs', rateLimit({ windowMs: 60_000, max: 30 }), async (req, res) => {
    const input = createJob.parse(req.body ?? {});
    // A resent request returns its job (200) before any check that could refuse new work.
    const replay = () => {
      const existing = ctx.queue.findRequest(input);
      if (existing) res.status(200).location(`/api/jobs/${existing.id}`).json(view(existing));
      return existing;
    };
    if (replay()) return;
    await ctx.disk.check();
    if (replay()) return; // an identical request may have finished during the await
    const job = ctx.queue.enqueue(input);
    res.status(202).location(`/api/jobs/${job.id}`).json(view(job));
  });

  router.get('/jobs', (req, res) => {
    const q = listQuery.parse(req.query);
    const before = q.before ? ctx.jobs.get(q.before) : undefined;
    if (q.before && !before) throw notFound('Cursor job');
    const jobs = ctx.jobs.list({ clientRef: q.clientRef, status: q.status, limit: q.limit + 1, before });
    const page = jobs.slice(0, q.limit);
    res.json({ jobs: page.map(view), nextCursor: jobs.length > q.limit ? page.at(-1)!.id : null });
  });

  router.get('/jobs/:id', (req, res) => {
    res.json(view(find(req)));
  });

  router.get('/jobs/:id/events', (req, res) => {
    const job = find(req);
    const header = req.headers['last-event-id'];
    const raw = typeof header === 'string' ? header : typeof req.query.lastEventId === 'string' ? req.query.lastEventId : '0';
    const afterSeq = /^\d{1,15}$/.test(raw) ? Number(raw) : 0;
    const finished = TERMINAL.has(job.status);
    // HTTP 204 tells EventSource to stop reconnecting once nothing is left to deliver.
    if (finished && !ctx.broker.hasEventsAfter(job.id, afterSeq)) {
      res.status(204).end();
      return;
    }
    const position = ctx.jobs.position(job.id);
    ctx.broker.open(job.id, res, afterSeq, finished, position ? [{ type: 'position', data: { jobId: job.id, position } }] : []);
  });

  router.post('/jobs/:id/cancel', (req, res) => {
    const job = ctx.queue.cancel(find(req).id);
    res.status(job.status === 'canceled' ? 200 : 202).json(view(job));
  });

  // For a client that sent POST /jobs but never saw the reply.
  router.post('/jobs/requests/:requestId/cancel', rateLimit({ windowMs: 60_000, max: 120 }), (req, res) => {
    const { requestId } = requestParam.parse(req.params);
    const job = ctx.queue.cancelRequest(requestId);
    res.json({ requestId, job: job && view(job) });
  });

  router.post('/jobs/:id/retry', rateLimit({ windowMs: 60_000, max: 30 }), async (req, res) => {
    const { seed } = retryBody.parse(req.body ?? {});
    await ctx.disk.check();
    const job = ctx.queue.retry(find(req).id, seed);
    res.status(202).location(`/api/jobs/${job.id}`).json(view(job));
  });

  for (const decision of ['accepted', 'discarded'] as const) {
    router.post(`/jobs/:id/${decision === 'accepted' ? 'accept' : 'discard'}`, (req, res) => {
      const job = find(req);
      if (job.status !== 'succeeded') throw conflict('JOB_NOT_SUCCEEDED', 'Only a finished candidate can be accepted or discarded.');
      if (job.decision && job.decision !== decision) throw conflict('DECISION_FINAL', `The candidate was already ${job.decision}.`);
      ctx.jobs.decide(job.id, decision);
      res.json(view(ctx.jobs.get(job.id)!));
    });
  }

  router.delete('/jobs/:id', async (req, res) => {
    const job = find(req);
    if (!TERMINAL.has(job.status)) throw conflict('JOB_ACTIVE', 'Cancel the job before deleting it.');
    ctx.jobs.delete(job.id);
    if (job.resultAssetId) {
      const result = ctx.assets.repo.get(job.resultAssetId);
      if (result && !ctx.assets.repo.isReferenced(result.id)) await ctx.assets.remove(result);
    }
    res.status(204).end();
  });

  return router;
}
