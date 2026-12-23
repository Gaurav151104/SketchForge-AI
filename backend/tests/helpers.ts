import { mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { BACKEND_ROOT, loadConfig } from '../src/config.ts';
import { createContext, type AppContext } from '../src/context.ts';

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

export async function startTestServer(env: Record<string, string> = {}, reuseDir?: string): Promise<TestServer> {
  const dir = reuseDir ?? tempDir('srv');
  const config = loadConfig({
    PORT: '0',
    LOG_LEVEL: 'silent',
    DATA_DIR: path.join(dir, 'data'),
    STORAGE_DIR: path.join(dir, 'storage'),
    MOCK_STEP_MS: '5',
    ...env,
  });
  const ctx = await createContext(config);
  const server = createApp(ctx).listen(0, '127.0.0.1');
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
