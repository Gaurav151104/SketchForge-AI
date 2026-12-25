// Zero-dependency loopback server for local development.
import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkConfig } from '../dist/auth-rules.mjs';

const dir = await realpath(fileURLToPath(new URL('../dist/', import.meta.url)));
const port = Number(process.env.PORT || 4173);
const types = {
  '.html': 'text/html;charset=utf-8',
  '.mjs': 'text/javascript;charset=utf-8',
  '.css': 'text/css;charset=utf-8',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.js': 'text/javascript;charset=utf-8',
  '.woff': 'font/woff',
  '.txt': 'text/plain;charset=utf-8',
};
createServer(async (req, res) => {
  try {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405).end();
      return;
    }
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    // Optional local Supabase Auth: SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY from the environment.
    if (path === '/api/auth/config') {
      const auth = checkConfig({ url: process.env.SUPABASE_URL, publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY });
      const body = auth.enabled ? { url: auth.url, publishableKey: auth.publishableKey }
        : { enabled: false, reason: auth.reason === 'missing' ? 'missing' : 'misconfigured' };
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
      return;
    }
    const file = await realpath(resolve(dir, '.' + (path === '/' ? '/index.html' : path)));
    if (!file.startsWith(dir + sep) || !Object.hasOwn(types, extname(file))) throw Error('Unknown asset');
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': types[extname(file)],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404).end('File unavailable');
  }
}).listen(port, '127.0.0.1', () => console.log('SketchForge running at http://127.0.0.1:' + port + '/'));
