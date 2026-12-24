import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { configureServer } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { publicMessage, redactDeep, redactPaths, redactSecrets } from '../../src/lib/redact.ts';
import { concurrencyLimit } from '../../src/middleware/security.ts';
import { sniffImage } from '../../src/services/images.ts';
import { Storage } from '../../src/services/storage.ts';
import { tempDir } from '../helpers.ts';

test('paths are reduced to their last segment', () => {
  assert.equal(redactPaths("open 'D:\\Models\\ComfyUI\\sd15.safetensors' failed"), "open '…\\sd15.safetensors' failed");
  assert.equal(redactPaths('C:\\Users\\someone\\AppData\\Local\\Temp\\x.png'), '…\\x.png');
  assert.equal(redactPaths('share \\\\nas\\private\\a.txt'), 'share …\\a.txt');
  assert.equal(redactPaths('/home/someone/ComfyUI/models/x.ckpt missing'), '…/x.ckpt missing');
  assert.equal(redactPaths('see http://127.0.0.1:8188/view?x=1 and /api/jobs/1'), 'see http://127.0.0.1:8188/view?x=1 and /api/jobs/1');
});

test('credentials are redacted', () => {
  assert.equal(redactSecrets('Authorization: Bearer abcdefghijkl'), 'Authorization: Bearer [redacted]');
  assert.equal(redactSecrets('token=supersecret123&x=1'), 'token=[redacted]&x=1');
  assert.equal(redactSecrets('{"api_key": "k-123456789"}'), '{"api_key": "[redacted]"}');
  assert.equal(redactSecrets('use ghp_' + 'a'.repeat(36) + ' now'), 'use [redacted] now');
  assert.equal(redactSecrets('hf_' + 'B'.repeat(30)), '[redacted]');
});

test('public messages are bounded and free of control characters', () => {
  const msg = publicMessage('a\u0000b\u001b[31mc' + 'x'.repeat(600));
  assert.equal(msg.length, 500);
  assert.doesNotMatch(msg, /[\u0000\u001b]/);
  assert.deepEqual(redactDeep({ a: ['C:\\x\\y.txt', 3], b: { c: 'token=abcdefgh' } }), { a: ['…\\y.txt', 3], b: { c: 'token=[redacted]' } });
});

test('the logger drops prompts, image data and credentials', () => {
  const lines: string[] = [];
  const log = createLogger('debug', (line) => lines.push(line));
  log.info('Job \nfailed token=abcdef123', {
    prompt: 'a secret product',
    negativePrompt: 'also private',
    headers: { authorization: 'Bearer abcdefghijk', 'x-other': 'ok' },
    image: Buffer.alloc(10),
    err: 'request with api_key=abcd12345 failed',
    jobId: 'j1',
    progress: 0.5,
  });
  assert.equal(lines.length, 1);
  const line = lines[0]!;
  assert.equal(line.includes('\n'), false, 'one line per entry');
  const entry = JSON.parse(line);
  assert.equal(entry.prompt, '[redacted]');
  assert.equal(entry.negativePrompt, '[redacted]');
  assert.equal(entry.headers.authorization, '[redacted]');
  assert.equal(entry.headers['x-other'], 'ok');
  assert.equal(entry.image, '[redacted]');
  assert.doesNotMatch(line, /abcd12345|abcdef123|secret product/);
  assert.equal(entry.jobId, 'j1');
  assert.equal(entry.progress, 0.5);
});

test('concurrencyLimit refuses work past the cap and frees slots when responses end', () => {
  const mw = concurrencyLimit(1, 'BUSY', 'busy');
  const res = () => Object.assign(new EventEmitter(), { setHeader() {} }) as unknown as express.Response;
  const call = (r: express.Response) => {
    let out: unknown = 'not called';
    mw({} as express.Request, r, (err?: unknown) => (out = err));
    return out as { status?: number; code?: string } | undefined;
  };
  const first = res();
  assert.equal(call(first), undefined);
  const refused = call(res());
  assert.equal(refused?.status, 503);
  assert.equal(refused?.code, 'BUSY');
  (first as unknown as EventEmitter).emit('finish');
  (first as unknown as EventEmitter).emit('close'); // released once only
  assert.equal(call(res()), undefined);
  assert.equal(call(res())?.status, 503);
});

test('server socket limits are set', () => {
  const server = configureServer(http.createServer());
  assert.equal(server.headersTimeout, 20_000);
  assert.equal(server.requestTimeout, 120_000);
  assert.equal(server.keepAliveTimeout, 5_000);
  assert.equal(server.maxHeadersCount, 64);
  assert.ok((server.maxRequestsPerSocket ?? 0) > 0);
});

test('config keeps the API local and validates secrets', () => {
  assert.throws(() => loadConfig({ ALLOWED_ORIGINS: 'https://evil.example' }), /loopback/);
  assert.throws(() => loadConfig({ ALLOWED_ORIGINS: 'http://192.168.1.10:4173' }), /loopback/);
  assert.throws(() => loadConfig({ ALLOWED_ORIGINS: '*' }), /Invalid origin/);
  assert.throws(() => loadConfig({ ALLOWED_ORIGINS: 'null' }), /Invalid origin/);
  assert.throws(() => loadConfig({ HOST: '::' }), /HOST must be a loopback/);
  assert.throws(() => loadConfig({ API_TOKEN: 'short' }), /API_TOKEN/);
  const c = loadConfig({ ALLOWED_ORIGINS: 'http://[::1]:4173,http://127.0.0.2:5000' });
  assert.equal(c.ALLOWED_ORIGINS.length, 2);
  assert.equal(c.API_TOKEN, undefined);
  assert.ok(c.MAX_STORAGE_MB > 0 && c.MAX_SSE_STREAMS > 0 && c.REQUEST_TIMEOUT_MS > 0);
});

test('image signatures are recognised and everything else refused', () => {
  assert.equal(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'png');
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpeg');
  assert.equal(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')), 'webp');
  for (const s of ['GIF89a', '<svg', 'II*\0', 'RIFF\0\0\0\0WAVE', '%PDF-1.7', '', '\x89PNG'])
    assert.equal(sniffImage(Buffer.from(s, 'latin1')), null, JSON.stringify(s));
});

test('storage refuses paths outside its root and non-hash names', async () => {
  const dir = tempDir('storage');
  const storage = new Storage(path.join(dir, 'storage'));
  await storage.init();
  for (const rel of ['../outside.txt', '..\\outside.txt', 'assets/../../x', path.resolve(dir, 'abs.txt')])
    await assert.rejects(storage.read(rel), /escapes storage root/, rel);
  assert.throws(() => storage.assetPath('../../etc/passwd', 'png'), /Invalid content hash/);
});
