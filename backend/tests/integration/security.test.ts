import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ProviderError, type ImageProvider } from '../../src/providers/types.ts';
import { MockProvider } from '../../src/providers/mock/mockProvider.ts';
import { maskPng, postJson, sketchPng, upload, uploadSketch } from '../fixtures.ts';
import { json, rawRequest, startTestServer, waitForStatus } from '../helpers.ts';

const STUDIO = 'http://127.0.0.1:4173';

describe('headers and origin policy', () => {
  test('every response carries the hardened header set', async () => {
    const srv = await startTestServer();
    try {
      for (const path of ['/api/health', '/api/nope']) {
        const res = await srv.fetch(path);
        assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'.*frame-ancestors 'none'.*sandbox/);
        assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
        assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
        assert.equal(res.headers.get('x-frame-options'), 'DENY');
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
        assert.match(res.headers.get('permissions-policy') ?? '', /camera=\(\)/);
        assert.equal(res.headers.get('x-powered-by'), null);
      }
    } finally {
      await srv.close();
    }
  });

  test('origins must match exactly; "null" and look-alikes are refused', async () => {
    const srv = await startTestServer();
    try {
      for (const origin of ['null', 'http://127.0.0.1:4174', 'http://127.0.0.1:4173.evil.example', 'https://127.0.0.1:4173', 'http://localhost:4173/'])
        assert.equal((await srv.fetch('/api/health', { headers: { Origin: origin } })).status, 403, origin);
      const ok = await srv.fetch('/api/status', { headers: { Origin: STUDIO } });
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get('access-control-allow-origin'), STUDIO);
    } finally {
      await srv.close();
    }
  });

  test('cross-site no-cors requests (e.g. <img src> on another site) are refused via Fetch Metadata', async () => {
    const srv = await startTestServer();
    try {
      const id = await uploadSketch(srv);
      for (const site of ['cross-site', 'same-site']) {
        const res = await rawRequest(`${srv.url}/api/assets/${id}`, { headers: { 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': 'no-cors' } });
        assert.equal(res.status, 403, site);
        assert.equal(JSON.parse(res.body).error.code, 'ORIGIN_NOT_ALLOWED');
      }
      // Typing the URL (none) and same-origin requests still work, as do tools that send no metadata.
      for (const site of ['none', 'same-origin'])
        assert.equal((await rawRequest(`${srv.url}/api/assets/${id}`, { headers: { 'Sec-Fetch-Site': site } })).status, 200, site);
      // The studio's CORS fetch is same-site but sends its Origin.
      const studio = await rawRequest(`${srv.url}/api/assets/${id}`, { headers: { 'Sec-Fetch-Site': 'same-site', Origin: STUDIO } });
      assert.equal(studio.status, 200);
    } finally {
      await srv.close();
    }
  });
});

describe('request limits', () => {
  test('bodies must be JSON (or multipart for uploads)', async () => {
    const srv = await startTestServer();
    try {
      const form = await srv.fetch('/api/jobs', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"type":"generate"}' });
      assert.equal(form.status, 415);
      assert.equal((await json(form)).error.code, 'UNSUPPORTED_MEDIA_TYPE');
      const urlencoded = await srv.fetch('/api/jobs', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'type=generate' });
      assert.equal(urlencoded.status, 415);
      const jsonUpload = await postJson(srv, '/api/assets', { kind: 'sketch' });
      assert.equal(jsonUpload.status, 415);
      // Body-less POSTs (cancel, accept, ...) need no content type.
      const cancel = await srv.fetch(`/api/jobs/${crypto.randomUUID()}/cancel`, { method: 'POST' });
      assert.equal(cancel.status, 404);
    } finally {
      await srv.close();
    }
  });

  test('oversized JSON and uploads are refused with 413', async () => {
    const srv = await startTestServer({ MAX_UPLOAD_MB: '0.01' });
    try {
      const big = await postJson(srv, '/api/jobs', { type: 'generate', prompt: 'x'.repeat(40_000) });
      assert.equal(big.status, 413);
      assert.equal((await json(big)).error.code, 'BODY_TOO_LARGE');
      const file = await upload(srv, 'sketch', Buffer.alloc(20_000, 1));
      assert.equal(file.status, 413);
      assert.equal((await json(file)).error.code, 'FILE_TOO_LARGE');
    } finally {
      await srv.close();
    }
  });

  test('job creation is rate limited per client, with Retry-After', async () => {
    const srv = await startTestServer();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 31; i++) statuses.push((await postJson(srv, '/api/jobs', {})).status);
      assert.deepEqual([...new Set(statuses.slice(0, 30))], [400]);
      assert.equal(statuses[30], 429);
      const limited = await postJson(srv, '/api/jobs', {});
      assert.ok(Number(limited.headers.get('retry-after')) > 0);
      assert.equal((await json(limited)).error.code, 'RATE_LIMITED');
    } finally {
      await srv.close();
    }
  });

  test('the global limiter caps all requests from one address', async () => {
    const srv = await startTestServer({ RATE_LIMIT_PER_MIN: '10' });
    try {
      for (let i = 0; i < 10; i++) assert.equal((await srv.fetch('/api/health')).status, 200);
      const res = await srv.fetch('/api/health');
      assert.equal(res.status, 429);
      assert.equal(res.headers.get('ratelimit-limit'), '10');
    } finally {
      await srv.close();
    }
  });

  test('a handler that hangs is answered with 503 after REQUEST_TIMEOUT_MS', async () => {
    const hanging = new MockProvider({ stepMs: 1, failRate: 0 });
    hanging.health = () => new Promise(() => undefined);
    const srv = await startTestServer({ REQUEST_TIMEOUT_MS: '200' }, undefined, { provider: hanging });
    try {
      const start = Date.now();
      const res = await srv.fetch('/api/status');
      assert.equal(res.status, 503);
      assert.equal((await json(res)).error.code, 'REQUEST_TIMEOUT');
      assert.ok(Date.now() - start < 2500);
    } finally {
      await srv.close();
    }
  });

  test('progress streams are capped per job', async () => {
    const srv = await startTestServer({ MOCK_STEP_MS: '400', MAX_SSE_STREAMS_PER_JOB: '1' });
    const controller = new AbortController();
    try {
      const job = await json(await postJson(srv, '/api/jobs', { type: 'generate', prompt: 'lamp', inputAssetId: await uploadSketch(srv) }));
      const first = await fetch(`${srv.url}/api/jobs/${job.id}/events`, { signal: controller.signal });
      assert.equal(first.status, 200);
      const second = await srv.fetch(`/api/jobs/${job.id}/events`);
      assert.equal(second.status, 429);
      assert.equal((await json(second)).error.code, 'TOO_MANY_STREAMS');
      controller.abort();
      await postJson(srv, `/api/jobs/${job.id}/cancel`);
    } finally {
      controller.abort();
      await srv.close();
    }
  });
});

describe('uploads', () => {
  test('only real PNG, JPEG and WebP reach the decoder', async () => {
    const srv = await startTestServer();
    try {
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800"/></svg>');
      const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0xb0, 0x04, 0x20, 0x03, 0, 0, 0]), Buffer.alloc(64)]);
      const html = Buffer.from('<!DOCTYPE html><script>alert(1)</script>');
      const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
      for (const [name, data, type] of [
        ['svg', svg, 'image/svg+xml'],
        ['svg sent as png', svg, 'image/png'],
        ['gif', gif, 'image/gif'],
        ['html', html, 'image/png'],
        ['png signature, garbage body', fakePng, 'image/png'],
      ] as const) {
        const res = await upload(srv, 'sketch', data, type);
        assert.equal(res.status, 415, name);
        assert.equal((await json(res)).error.code, 'UNSUPPORTED_IMAGE', name);
      }
    } finally {
      await srv.close();
    }
  });

  test('a PNG carrying a trailing payload is re-encoded, so the payload is never served', async () => {
    const srv = await startTestServer();
    try {
      const polyglot = Buffer.concat([await sketchPng(), Buffer.from('<script>alert(document.cookie)</script>')]);
      const res = await upload(srv, 'sketch', polyglot);
      assert.equal(res.status, 201);
      const served = await srv.fetch((await json(res)).url);
      assert.equal(served.headers.get('content-type'), 'image/png');
      assert.equal(Buffer.from(await served.arrayBuffer()).includes('<script>'), false);
    } finally {
      await srv.close();
    }
  });

  test('extra multipart fields are rejected', async () => {
    const srv = await startTestServer();
    try {
      const form = new FormData();
      form.append('kind', 'sketch');
      form.append('path', '../../data/sketchforge.db');
      form.append('file', new Blob([new Uint8Array(await sketchPng())], { type: 'image/png' }), '../../evil.png');
      const res = await srv.fetch('/api/assets', { method: 'POST', body: form });
      assert.equal(res.status, 400);
      assert.equal((await json(res)).error.code, 'VALIDATION_FAILED');
    } finally {
      await srv.close();
    }
  });
});

describe('file and job access', () => {
  test('ids are strict UUIDs: traversal, injection and malformed escapes are 400s, never 500s', async () => {
    const srv = await startTestServer();
    try {
      for (const path of [
        '/api/assets/..%2F..%2Fdata%2Fsketchforge.db',
        '/api/assets/%2e%2e',
        "/api/jobs/1'%20OR%20'1'='1",
        '/api/assets/%E0%A4%A',
        '/api/jobs/%00',
      ]) {
        const res = await srv.fetch(path);
        assert.ok(res.status === 400 || res.status === 404, `${path} -> ${res.status}`);
        const body = await json(res);
        assert.doesNotMatch(JSON.stringify(body), /stack|at |\\|\/src\//, path);
      }
      assert.equal((await srv.fetch(`/api/assets/${crypto.randomUUID()}`)).status, 404);
      // Storage and database files are not served by any route.
      for (const path of ['/storage/assets', '/data/sketchforge.db', '/api/../data/sketchforge.db'])
        assert.equal((await srv.fetch(path)).status, 404, path);
    } finally {
      await srv.close();
    }
  });

  test('a mask cannot be used as a job input, nor a sketch as a mask', async () => {
    const srv = await startTestServer();
    try {
      const sketch = await uploadSketch(srv);
      const mask = (await json(await upload(srv, 'mask', await maskPng({ left: 10, top: 10, width: 50, height: 50 })))).id;
      const asInput = await postJson(srv, '/api/jobs', { type: 'generate', prompt: 'x', inputAssetId: mask });
      assert.equal((await json(asInput)).error.code, 'INPUT_INVALID');
      const asMask = await postJson(srv, '/api/jobs', { type: 'edit', prompt: 'x', inputAssetId: sketch, maskAssetId: sketch });
      assert.equal((await json(asMask)).error.code, 'MASK_INVALID');
    } finally {
      await srv.close();
    }
  });

  test('with API_TOKEN set, every route but health needs the bearer token', async () => {
    const token = 'k3'.repeat(16);
    const srv = await startTestServer({ API_TOKEN: token });
    try {
      assert.equal((await srv.fetch('/api/health')).status, 200);
      const none = await srv.fetch('/api/status');
      assert.equal(none.status, 401);
      assert.match(none.headers.get('www-authenticate') ?? '', /Bearer/);
      assert.equal((await json(none)).error.code, 'UNAUTHORIZED');
      for (const auth of [`Bearer ${token}x`, `Bearer ${token.slice(1)}`, token, `Basic ${token}`])
        assert.equal((await srv.fetch('/api/status', { headers: { Authorization: auth } })).status, 401, auth);
      assert.equal((await srv.fetch('/api/status', { headers: { Authorization: `Bearer ${token}` } })).status, 200);
      assert.equal((await upload(srv, 'sketch', await sketchPng())).status, 401);
      // Preflights carry no credentials and still succeed.
      const preflight = await srv.fetch('/api/jobs', { method: 'OPTIONS', headers: { Origin: STUDIO, 'Access-Control-Request-Method': 'POST' } });
      assert.equal(preflight.status, 204);
      assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Authorization/);
    } finally {
      await srv.close();
    }
  });
});

describe('storage and queue limits', () => {
  test('uploads and jobs stop at the storage quota', async () => {
    const srv = await startTestServer({ MAX_STORAGE_MB: '0.0001' });
    try {
      const first = await upload(srv, 'sketch', await sketchPng());
      assert.equal(first.status, 201);
      const second = await upload(srv, 'mask', await maskPng({ left: 0, top: 0, width: 10, height: 10 }));
      assert.equal(second.status, 507);
      const body = await json(second);
      assert.equal(body.error.code, 'STORAGE_QUOTA_EXCEEDED');
      assert.equal(typeof body.error.details.storedMb, 'number');
      const job = await postJson(srv, '/api/jobs', { type: 'generate', prompt: 'x', inputAssetId: (await json(first)).id });
      assert.equal(job.status, 507);
    } finally {
      await srv.close();
    }
  });

  test('the queue refuses work beyond MAX_QUEUE', async () => {
    const srv = await startTestServer({ MAX_QUEUE: '2', MOCK_STEP_MS: '300' });
    try {
      const inputAssetId = await uploadSketch(srv);
      const make = () => postJson(srv, '/api/jobs', { type: 'generate', prompt: 'lamp', inputAssetId });
      const ids = [];
      for (let i = 0; i < 2; i++) ids.push((await json(await make())).id);
      const third = await make();
      assert.equal(third.status, 429);
      assert.equal((await json(third)).error.code, 'QUEUE_FULL');
      for (const id of ids) await postJson(srv, `/api/jobs/${id}/cancel`);
    } finally {
      await srv.close();
    }
  });
});

describe('error and log hygiene', () => {
  test('provider errors reach clients without local paths or secrets', async () => {
    const leaky = new MockProvider({ stepMs: 1, failRate: 0 });
    leaky.generate = async () => {
      throw new ProviderError(
        'PROVIDER_EXECUTION_FAILED',
        "ComfyUI failed: [Errno 2] No such file or directory: 'C:\\Users\\someone\\ComfyUI\\models\\checkpoints\\x.safetensors' api_key=sk-abcdefghijklmnop1234",
      );
    };
    (leaky as ImageProvider).diagnostics = async () => ({
      reachable: true,
      ready: true,
      summary: 'ok',
      details: { comfyui: { argv: ['main.py', '--output-directory', 'D:\\Private\\Projects\\out', '/home/someone/models'] } },
      recommendations: ['Check /Users/someone/ComfyUI/extra_model_paths.yaml'],
    });
    const srv = await startTestServer({}, undefined, { provider: leaky as ImageProvider });
    try {
      const job = await json(await postJson(srv, '/api/jobs', { type: 'generate', prompt: 'lamp', inputAssetId: await uploadSketch(srv) }));
      const done = await waitForStatus(srv, job.id, ['failed']);
      assert.equal(done.error.code, 'PROVIDER_EXECUTION_FAILED');
      assert.match(done.error.message, /x\.safetensors/);
      assert.doesNotMatch(done.error.message, /Users|someone|sk-abc/);
      const diag = JSON.stringify(await json(await srv.fetch('/api/diagnostics')));
      assert.doesNotMatch(diag, /Private|Projects|someone/);
      assert.match(diag, /extra_model_paths\.yaml/);
    } finally {
      await srv.close();
    }
  });

  test('an unexpected failure returns a fixed message and no internals', async () => {
    const broken = new MockProvider({ stepMs: 1, failRate: 0 });
    broken.diagnostics = () => {
      throw new TypeError('Cannot read properties of undefined (reading "x") at D:\\code\\secret.ts:12');
    };
    const srv = await startTestServer({}, undefined, { provider: broken as ImageProvider });
    try {
      const res = await srv.fetch('/api/diagnostics');
      assert.equal(res.status, 500);
      assert.deepEqual(await json(res), { error: { code: 'INTERNAL', message: 'Something went wrong on the server.' } });
    } finally {
      await srv.close();
    }
  });
});
