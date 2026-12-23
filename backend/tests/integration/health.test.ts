import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { json, rawRequest, startTestServer, type TestServer } from '../helpers.ts';

let srv: TestServer;
before(async () => {
  srv = await startTestServer();
});
after(() => srv.close());

test('health responds with version and security headers', async () => {
  const res = await srv.fetch('/api/health');
  assert.equal(res.status, 200);
  assert.equal((await json(res)).ok, true);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('status reports provider health, queue and limits', async () => {
  const status = await json(await srv.fetch('/api/status'));
  assert.equal(status.provider.name, 'mock');
  assert.equal(status.provider.ok, true);
  assert.equal(status.provider.capabilities.edit, true);
  assert.deepEqual(status.canvas, { width: 1200, height: 800 });
  assert.equal(status.queue.queued, 0);
  assert.equal(status.limits.maxUploadMb, 15);
  assert.equal((await json(await srv.fetch('/api/providers'))).active, 'mock');
});

test('unknown routes return the standard error shape', async () => {
  const res = await srv.fetch('/api/nope');
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: { code: 'ROUTE_NOT_FOUND', message: 'No such endpoint.' } });
});

test('a foreign Host header is rejected (DNS rebinding)', async () => {
  const res = await rawRequest(srv.url + '/api/health', { headers: { Host: 'evil.example:8787' } });
  assert.equal(res.status, 403);
  assert.equal(JSON.parse(res.body).error.code, 'HOST_NOT_ALLOWED');
  const ok = await rawRequest(srv.url + '/api/health', { headers: { Host: 'localhost:8787' } });
  assert.equal(ok.status, 200);
});

test('only allowed origins get CORS access', async () => {
  const good = await srv.fetch('/api/health', { headers: { Origin: 'http://127.0.0.1:4173' } });
  assert.equal(good.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');
  const bad = await srv.fetch('/api/health', { headers: { Origin: 'https://evil.example' } });
  assert.equal(bad.status, 403);
  assert.equal((await json(bad)).error.code, 'ORIGIN_NOT_ALLOWED');
});

test('CORS preflight allows the job API methods and Last-Event-ID', async () => {
  const res = await srv.fetch('/api/jobs', {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:4173', 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(res.status, 204);
  assert.match(res.headers.get('access-control-allow-methods') ?? '', /POST/);
  assert.match(res.headers.get('access-control-allow-headers') ?? '', /Last-Event-ID/);
});

test('malformed JSON is a 400, not a 500', async () => {
  const res = await srv.fetch('/api/health', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad',
  });
  assert.equal(res.status, 400);
  assert.equal((await json(res)).error.code, 'INVALID_JSON');
});
