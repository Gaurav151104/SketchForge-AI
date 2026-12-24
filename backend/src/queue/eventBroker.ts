import type { Response } from 'express';
import type { JobEventRepository } from '../db/repositories/jobEvents.ts';
import { AppError } from '../lib/errors.ts';

/** Writes unless the client already went away. */
function send(res: Response, text: string): void {
  if (!res.writableEnded && !res.destroyed) res.write(text);
}

export const TERMINAL_EVENTS: ReadonlySet<string> = new Set(['succeeded', 'failed', 'canceled']);

const frame = (type: string, data: unknown, id?: number) =>
  (id !== undefined ? `id: ${id}\n` : '') + `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * Fans job events out to Server-Sent Event streams. Persisted events carry an
 * id so a reconnecting EventSource resumes from Last-Event-ID without gaps.
 * node:sqlite is synchronous, so replay-then-subscribe happens in one tick and
 * no event can slip between them.
 */
export class EventBroker {
  private readonly events: JobEventRepository;
  private readonly subscribers = new Map<string, Set<Response>>();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly maxStreams: number;
  private readonly maxPerJob: number;

  constructor(events: JobEventRepository, opts: { heartbeatMs?: number; maxStreams?: number; maxPerJob?: number } = {}) {
    const heartbeatMs = opts.heartbeatMs ?? 15_000;
    this.maxStreams = opts.maxStreams ?? 32;
    this.maxPerJob = opts.maxPerJob ?? 4;
    this.events = events;
    this.heartbeat = setInterval(() => {
      for (const set of this.subscribers.values()) for (const res of set) send(res, ': ping\n\n');
    }, heartbeatMs);
    this.heartbeat.unref();
  }

  /** Records (when persist) and delivers an event. Terminal events close the streams. */
  publish(jobId: string, type: string, data: Record<string, unknown>, persist = true): void {
    const payload = { jobId, ...data };
    const seq = persist ? this.events.insert(jobId, type, payload) : undefined;
    const set = this.subscribers.get(jobId);
    if (!set) return;
    const text = frame(type, payload, seq);
    for (const res of set) {
      send(res, text);
      if (TERMINAL_EVENTS.has(type) && !res.writableEnded) res.end();
    }
    if (TERMINAL_EVENTS.has(type)) this.subscribers.delete(jobId);
  }

  /**
   * Opens a stream: replays events after afterSeq, then stays subscribed unless
   * the job already finished. `extra` frames (e.g. queue position) follow the replay.
   */
  open(jobId: string, res: Response, afterSeq: number, finished: boolean, extra: { type: string; data: unknown }[] = []): void {
    // Each open stream holds a socket. Refuse before writing headers, so the client gets a normal error.
    if (!finished && (this.subscriberCount() >= this.maxStreams || this.subscriberCount(jobId) >= this.maxPerJob)) {
      res.setHeader('Retry-After', '5');
      throw new AppError(429, 'TOO_MANY_STREAMS', 'Too many progress streams are open. Close other tabs or try again shortly.');
    }
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    // A client that vanishes mid-write must not raise an unhandled 'error' event.
    res.on('error', () => undefined);
    res.flushHeaders();
    send(res, 'retry: 3000\n\n');
    for (const e of this.events.listAfter(jobId, afterSeq)) send(res, frame(e.type, e.data, e.seq));
    for (const e of extra) send(res, frame(e.type, e.data));
    if (finished) {
      res.end();
      return;
    }
    let set = this.subscribers.get(jobId);
    if (!set) this.subscribers.set(jobId, (set = new Set()));
    set.add(res);
    res.on('close', () => {
      const current = this.subscribers.get(jobId);
      current?.delete(res);
      if (current?.size === 0) this.subscribers.delete(jobId);
    });
  }

  hasEventsAfter(jobId: string, afterSeq: number): boolean {
    return this.events.listAfter(jobId, afterSeq).length > 0;
  }

  subscriberCount(jobId?: string): number {
    if (jobId) return this.subscribers.get(jobId)?.size ?? 0;
    let n = 0;
    for (const set of this.subscribers.values()) n += set.size;
    return n;
  }

  closeAll(): void {
    clearInterval(this.heartbeat);
    for (const set of this.subscribers.values()) for (const res of set) if (!res.writableEnded) res.end();
    this.subscribers.clear();
  }
}
