import { mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { configureServer, createApp } from '../src/app.ts';
import { BACKEND_ROOT, loadConfig } from '../src/config.ts';
import { createContext, type AppContext, type ContextOptions } from '../src/context.ts';

export interface SseEvent {
  id?: string;
  event: string;
  data: any;
}

const TERMINAL = new Set(['succeeded', 'failed', 'canceled']);

/**
 * Reads a Server-Sent Events stream until a terminal event, `until` matches,
 * the server closes it, or the timeout passes.
 */
export async function readSse(
  url: string,
  opts: { headers?: Record<string, string>; until?: (e: SseEvent) => boolean; timeoutMs?: number } = {},
): Promise<{ status: number; headers: Headers; events: SseEvent[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15_000);
  const events: SseEvent[] = [];
  try {
    const res = await fetch(url, { headers: opts.headers, signal: controller.signal });
    if (!res.body || res.status !== 200) return { status: res.status, headers: res.headers, events };
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const e: Partial<SseEvent> = {};
        for (const line of block.split('\n')) {
          if (line.startsWith('id: ')) e.id = line.slice(4);
          else if (line.startsWith('event: ')) e.event = line.slice(7);
          else if (line.startsWith('data: ')) e.data = JSON.parse(line.slice(6));
        }
        if (!e.event) continue;
        events.push(e as SseEvent);
        if (TERMINAL.has(e.event) || opts.until?.(e as SseEvent)) {
          controller.abort();
          return { status: res.status, headers: res.headers, events };
        }
      }
    }
    return { status: res.status, headers: res.headers, events };
  } catch (err) {
    if ((err as Error).name === 'AbortError') return { status: 200, headers: new Headers(), events };
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Polls a job until it reaches one of the statuses. */
export async function waitForStatus(srv: TestServer, id: string, statuses: string[], timeoutMs = 15_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const job = await json(await srv.fetch(`/api/jobs/${id}`));
    if (statuses.includes(job.status)) return job;
    if (Date.now() > end) throw new Error(`Job ${id} stuck in ${job.status}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export const json = (res: Response): Promise<any> => res.json();

/** Scratch folders live under backend/.test-tmp so test data stays on the project drive. */
export function tempDir(label: string): string {
  const dir = path.join(BACKEND_ROOT, '.test-tmp', `${label}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export interface TestServer {
  url: string;
  ctx: AppContext;
  dir: string;
  fetch(pathname: string, init?: RequestInit): Promise<Response>;
  close(opts?: { keepFiles?: boolean }): Promise<void>;
}

export async function startTestServer(
  env: Record<string, string> = {},
  reuseDir?: string,
  opts: ContextOptions = {},
): Promise<TestServer> {
  const dir = reuseDir ?? tempDir('srv');
  const config = loadConfig({
    PORT: '0',
    LOG_LEVEL: 'silent',
    DATA_DIR: path.join(dir, 'data'),
    STORAGE_DIR: path.join(dir, 'storage'),
    MOCK_STEP_MS: '5',
    RETRY_DELAY_MS: '0',
    PROVIDER_RECOVERY_WAIT_MS: '500',
    ...env,
  });
  const ctx = await createContext(config, opts);
  const server = configureServer(createApp(ctx).listen(0, '127.0.0.1'));
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    ctx,
    dir,
    fetch: (pathname, init) => fetch(url + pathname, init),
    async close(opts) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await ctx.close();
      if (!opts?.keepFiles) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Raw HTTP request with full header control (fetch does not let tests forge Host). */
export function rawRequest(
  url: string,
  opts: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}
